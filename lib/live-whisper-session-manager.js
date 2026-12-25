const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { encodeFrame, decodeFrames } = require('./live-whisper-protocol');

const MAX_QUEUE_BYTES = 256 * 1024;
const READY_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 60_000;
const CANCEL_GRACE_MS = 750;

function existingFile(file, accessMode = null) {
  try {
    if (!file || !fs.statSync(file).isFile()) return false;
    if (accessMode !== null) fs.accessSync(file, accessMode);
    return true;
  } catch { return false; }
}

function createLiveWhisperSessionManager({
  helperPath = process.env.FLOWMEET_WHISPER_LIVE_HELPER || path.join(__dirname, '..', 'build', 'live-whisper', 'flowmeet-whisper-live'),
  modelPath = process.env.FLOWMEET_WHISPER_MODEL || '',
  backend = process.env.FLOWMEET_WHISPER_BACKEND || 'auto',
  spawnProcess = spawn,
  probeHelper = (file) => {
    const result = spawnSync(file, ['--protocol-version'], { encoding:'utf8', timeout:2000, windowsHide:true, stdio:['ignore','pipe','ignore'] });
    return result.status === 0 && result.stdout.trim() === 'flowmeet-whisper-framed-v1';
  },
  maxQueueBytes = MAX_QUEUE_BYTES,
  readyTimeoutMs = READY_TIMEOUT_MS,
  stopTimeoutMs = STOP_TIMEOUT_MS,
  cancelGraceMs = CANCEL_GRACE_MS,
} = {}) {
  let child = null;
  const processGenerations = new WeakMap();
  const processStates = new WeakMap();
  let active = null;
  let queueBytes = 0;
  let pendingFrames = [];
  let writing = false;
  let writingGeneration = 0;
  let sessionGeneration = 0;
  let starting = false;
  let capabilityCache = null;

  const capability = () => {
    let helperStat, modelStat;
    try { helperStat = fs.statSync(helperPath); modelStat = fs.statSync(modelPath); } catch {}
    const cacheKey = helperStat && modelStat ? `${helperPath}:${helperStat.mtimeMs}:${helperStat.size}:${modelPath}:${modelStat.mtimeMs}:${modelStat.size}` : 'missing';
    if (capabilityCache?.key === cacheKey) return capabilityCache.value;
    const filesAvailable = existingFile(helperPath, fs.constants.X_OK) && existingFile(modelPath, fs.constants.R_OK);
    let available = filesAvailable;
    if (available) { try { available = probeHelper(helperPath) === true; } catch { available = false; } }
    const value = { available, reason: available ? null : filesAvailable ? 'native_live_helper_protocol_unverified' : 'native_live_helper_or_model_missing', protocol: 'flowmeet-whisper-framed-v1' };
    capabilityCache = { key: cacheKey, value };
    return value;
  };

  function publish(event) {
    if (!active || active.terminal) return;
    const item = { ...event, sessionId: active.id };
    active.history.push(item);
    if (active.history.length > 128) active.history.shift();
    active.events.emit('event', item);
    if (event.type === 'complete' || event.type === 'cancelled' || event.type === 'error') {
      active.terminal = true;
      clearTimeout(active.stopTimer);
      active.events.emit('terminal', item);
    }
  }

  function failActive(code, message) {
    if (!active || active.terminal) return;
    publish({ type: 'error', code, message });
  }

  function waitForClose(processHandle, state, timeoutMs) {
    if (state.closed) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { state.closeWaiter = null; resolve(false); }, timeoutMs);
      state.closeWaiter = () => { clearTimeout(timer); state.closeWaiter = null; resolve(true); };
    });
  }

  async function ensureChild() {
    if (child) {
      const oldChild = child;
      const oldState = processStates.get(oldChild);
      if (!oldState.failed && !oldState.closed && oldChild.exitCode === null && !oldChild.killed) return { handle:oldChild, state:oldState };
      let closed = await waitForClose(oldChild, oldState, cancelGraceMs * 2);
      if (!closed) { oldChild.kill('SIGKILL'); closed = await waitForClose(oldChild, oldState, cancelGraceMs * 4); }
      if (!closed) throw Object.assign(new Error('Previous native helper process has not closed yet.'), { code: 'helper_restart_pending' });
      if (child === oldChild) child = null;
    }
    if (!capability().available) {
      const error = new Error('Native live helper or model is unavailable.'); error.code = 'engine_unavailable'; throw error;
    }
    const processHandle = spawnProcess(helperPath, [modelPath, ['auto', 'cpu', 'metal'].includes(backend) ? backend : 'auto'], {
      shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    const state = { generation:0, remainder:Buffer.alloc(0), failed:false, closed:false, closeWaiter:null, earlyError:null, startupPending:true };
    processStates.set(processHandle, state);
    processGenerations.set(processHandle, 0);
    child = processHandle;
    processHandle.stdout.on('data', (chunk) => {
      if (child !== processHandle) return;
      try {
        const decoded = decodeFrames(chunk, state.remainder);
        state.remainder = decoded.remainder;
        for (const event of decoded.frames) {
          if (!active || active.generation !== processGenerations.get(processHandle) || active.terminal) {
            if (state.startupPending && event.type === 'error' && !state.earlyError) state.earlyError = event;
            continue;
          }
          publish(event);
        }
      } catch (error) {
        failActive('invalid_helper_output', error.message);
        processHandle.kill('SIGTERM');
      }
    });
    processHandle.stderr.on('data', () => {});
    processHandle.on('error', (error) => {
      state.failed = true;
      if (active?.generation === processGenerations.get(processHandle)) failActive('helper_spawn_failed', error.message);
    });
    processHandle.on('exit', (code, signal) => {
      state.failed = true;
      if (active?.generation === processGenerations.get(processHandle) && !active.terminal) failActive('helper_exited', `Native helper exited (${code ?? signal ?? 'unknown'}).`);
    });
    processHandle.on('close', () => { state.closed = true; state.closeWaiter?.(); if (child === processHandle) child = null; });
    await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => { processHandle.off('spawn', onSpawn); processHandle.off('error', onError); processHandle.off('close', onClose); };
      const finish = (error) => { if (settled) return; settled = true; cleanup(); error ? reject(error) : resolve(); };
      const onSpawn = () => finish();
      const onError = (error) => finish(Object.assign(new Error(error.message || 'Native helper could not spawn.'), { code:'helper_spawn_failed' }));
      const onClose = (code, signal) => finish(Object.assign(new Error(`Native helper closed before spawn (${code ?? signal ?? 'unknown'}).`), { code:'helper_spawn_failed' }));
      processHandle.once('spawn', onSpawn); processHandle.once('error', onError); processHandle.once('close', onClose);
    });
    return { handle:processHandle, state };
  }

  function pump() {
    if (writing || !child || child.stdin.destroyed || pendingFrames.length === 0) return;
    writing = true;
    const owner = active;
    const generation = owner.generation;
    const processOwner = child;
    writingGeneration = generation;
    const item = pendingFrames.shift();
    processOwner.stdin.write(item.frame, (error) => {
      if (writingGeneration === generation) { writing = false; writingGeneration = 0; }
      if (active !== owner || owner.generation !== generation || owner.terminal) return;
      queueBytes = Math.max(0, queueBytes - item.frame.length);
      if (error) failActive('helper_write_failed', 'Could not send audio to the native helper.');
      pump();
    });
  }

  function enqueue(frame) {
    if (!child || !active || active.terminal) throw Object.assign(new Error('Live helper session is closed.'), { code: 'session_closed' });
    if (queueBytes + frame.length > maxQueueBytes) {
      const error = Object.assign(new Error('Native recognition input queue is full; recording continues.'), { code: 'live_queue_overflow' });
      failActive(error.code, error.message);
      terminate('SIGTERM');
      throw error;
    }
    queueBytes += frame.length;
    pendingFrames.push({ frame });
    pump();
  }

  function terminate(signal) {
    const target = child;
    if (!target) return;
    target.kill(signal);
    if (signal === 'SIGTERM') {
      const timer = setTimeout(() => { if (child === target) target.kill('SIGKILL'); }, cancelGraceMs);
      timer.unref?.();
    }
  }

  async function start({ sessionId, language = 'auto', prompt = '', baseOffsetMs = 0 }) {
    if (!sessionId || typeof sessionId !== 'string' || sessionId.length > 120) throw new TypeError('Live session id is invalid.');
    if ((active && !active.terminal) || starting) throw Object.assign(new Error('A native live session is already active.'), { code: 'session_busy' });
    starting = true;
    let processRef;
    try { processRef = await ensureChild(); }
    catch (error) { starting = false; throw error; }
    if (processRef.state.earlyError) { starting = false; throw Object.assign(new Error(processRef.state.earlyError.message || 'Native helper failed before the session started.'), { code:processRef.state.earlyError.code || 'helper_start_failed' }); }
    if (processRef.state.failed || processRef.state.closed) { starting = false; throw Object.assign(new Error('Native helper exited before the session started.'), { code:'helper_exited' }); }
    queueBytes = 0; pendingFrames = []; writing = false; writingGeneration = 0;
    active = { id: sessionId, baseOffsetMs, generation:++sessionGeneration, history: [], events: new EventEmitter(), terminal: false, stopTimer: null };
    processGenerations.set(processRef.handle, active.generation);
    processRef.state.generation = active.generation;
    processRef.state.remainder = Buffer.alloc(0);
    processRef.state.startupPending = false;
    const session = active;
    let settleReady;
    const readyOutcome = new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => finish(Object.assign(new Error('Native helper did not become ready.'), { code: 'helper_start_timeout' })), readyTimeoutMs);
      const finish = (error) => {
        if (settled) return;
        settled = true; clearTimeout(timer); session.events.off('event', onEvent);
        resolve({ error: error || null });
      };
      settleReady = finish;
      const onEvent = (event) => {
        if (event.type === 'ready') finish();
        else if (event.type === 'error') finish(Object.assign(new Error(event.message || 'Native helper failed to start.'), { code: event.code || 'helper_start_failed' }));
      };
      session.events.on('event', onEvent);
    });
    try {
      if (processRef.state.earlyError) publish(processRef.state.earlyError);
      if (!session.terminal) enqueue(encodeFrame('start', { language, prompt }));
      const outcome = await readyOutcome;
      if (outcome.error) throw outcome.error;
    } catch (error) {
      settleReady?.(error);
      if (active === session) { active.terminal = true; terminate('SIGTERM'); }
      starting = false; throw error;
    }
    starting = false;
    return { sessionId, baseOffsetMs };
  }

  function pushAudio(sessionId, { samples, elapsedMs }) {
    if (!active || active.id !== sessionId || active.terminal) return false;
    // The provider already rebases meeting time to this helper session's zero-based
    // timeline. Keep the manager boundary in helper-relative time so the offset is
    // applied exactly once (the provider adds it back to final timestamps).
    const sessionElapsedMs = Math.max(0, Math.round(elapsedMs));
    enqueue(encodeFrame('audio', { samples, elapsedMs: sessionElapsedMs }));
    return true;
  }

  async function stop(sessionId) {
    if (!active || active.id !== sessionId || active.terminal) return false;
    const session = active;
    const complete = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, event) => {
        if (settled) return;
        settled = true; clearTimeout(timer); session.events.off('terminal', onTerminal); session.stopTimer = null;
        if (error) reject(error); else resolve(event);
      };
      const timer = setTimeout(() => { terminate('SIGTERM'); finish(Object.assign(new Error('Native helper stop timed out.'), { code: 'helper_stop_timeout' })); }, stopTimeoutMs);
      const onTerminal = (event) => event.type === 'complete'
        ? finish(null, true)
        : finish(Object.assign(new Error(event.message || 'Native helper did not complete.'), { code: event.code || event.type }));
      session.stopTimer = timer;
      session.events.on('terminal', onTerminal);
    });
    enqueue(encodeFrame('stop'));
    return complete;
  }

  function cancel(sessionId) {
    if (!active || active.id !== sessionId || active.terminal) return false;
    const session = active;
    session.terminal = true;
    session.history.push({ type: 'cancelled', sessionId, code: 'cancelled', message: 'Recognition cancelled; recording remains available.' });
    session.events.emit('terminal', session.history.at(-1));
    pendingFrames = []; queueBytes = 0;
    terminate('SIGTERM');
    return true;
  }

  function getSession(sessionId) { return active?.id === sessionId ? active : null; }
  function close() { pendingFrames = []; queueBytes = 0; terminate('SIGTERM'); active = null; }

  return { capability, start, pushAudio, stop, cancel, getSession, close, limits: { maxQueueBytes } };
}

module.exports = { createLiveWhisperSessionManager, MAX_QUEUE_BYTES };
