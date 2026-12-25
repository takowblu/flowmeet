const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { encodeFrame, decodeFrames } = require('./live-whisper-protocol');

const MAX_QUEUE_BYTES = 256 * 1024;
const READY_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 60_000;
const CANCEL_GRACE_MS = 750;

function existingFile(file, executable = false) {
  try {
    if (!file || !fs.statSync(file).isFile()) return false;
    if (executable) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

function createLiveWhisperSessionManager({
  helperPath = process.env.FLOWMEET_WHISPER_LIVE_HELPER || path.join(__dirname, '..', 'build', 'live-whisper', 'flowmeet-whisper-live'),
  modelPath = process.env.FLOWMEET_WHISPER_MODEL || '',
  backend = process.env.FLOWMEET_WHISPER_BACKEND || 'auto',
  spawnProcess = spawn,
  maxQueueBytes = MAX_QUEUE_BYTES,
  readyTimeoutMs = READY_TIMEOUT_MS,
  stopTimeoutMs = STOP_TIMEOUT_MS,
  cancelGraceMs = CANCEL_GRACE_MS,
} = {}) {
  let child = null;
  let decoderRemainder = Buffer.alloc(0);
  let active = null;
  let queueBytes = 0;
  let pendingFrames = [];
  let writing = false;
  let starting = false;

  const capability = () => {
    const available = existingFile(helperPath, true) && existingFile(modelPath);
    return { available, reason: available ? null : 'native_live_helper_or_model_missing', protocol: 'flowmeet-whisper-framed-v1' };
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

  function onChildData(chunk) {
    if (!active || active.terminal) return;
    try {
      const decoded = decodeFrames(chunk, decoderRemainder);
      decoderRemainder = decoded.remainder;
      for (const event of decoded.frames) publish(event);
    } catch (error) {
      failActive('invalid_helper_output', error.message);
      child?.kill('SIGTERM');
    }
  }

  async function ensureChild() {
    if (child && child.exitCode === null && !child.killed) return;
    if (child && child.exitCode === null && child.killed) {
      const oldChild = child;
      await new Promise((resolve) => {
        const timer = setTimeout(() => { oldChild.kill('SIGKILL'); resolve(); }, cancelGraceMs * 2);
        oldChild.once('exit', () => { clearTimeout(timer); resolve(); });
      });
      if (oldChild.exitCode === null) throw Object.assign(new Error('Previous native helper process has not exited yet.'), { code: 'helper_restart_pending' });
      if (child === oldChild) child = null;
    }
    if (!capability().available) {
      const error = new Error('Native live helper or model is unavailable.'); error.code = 'engine_unavailable'; throw error;
    }
    decoderRemainder = Buffer.alloc(0);
    const processHandle = spawnProcess(helperPath, [modelPath, ['auto', 'cpu', 'metal'].includes(backend) ? backend : 'auto'], {
      shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    child = processHandle;
    processHandle.stdout.on('data', onChildData);
    processHandle.stderr.on('data', () => {});
    processHandle.on('error', (error) => failActive('helper_spawn_failed', error.message));
    processHandle.on('exit', (code, signal) => {
      if (active && !active.terminal) failActive('helper_exited', `Native helper exited (${code ?? signal ?? 'unknown'}).`);
      if (child === processHandle) child = null;
    });
  }

  function pump() {
    if (writing || !child || child.stdin.destroyed || pendingFrames.length === 0) return;
    writing = true;
    const owner = active;
    const item = pendingFrames.shift();
    child.stdin.write(item.frame, (error) => {
      if (active !== owner || owner.terminal) return;
      queueBytes = Math.max(0, queueBytes - item.frame.length);
      writing = false;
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
    try { await ensureChild(); }
    catch (error) { starting = false; throw error; }
    queueBytes = 0; pendingFrames = []; writing = false;
    active = { id: sessionId, baseOffsetMs, history: [], events: new EventEmitter(), terminal: false, stopTimer: null };
    const session = active;
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Object.assign(new Error('Native helper did not become ready.'), { code: 'helper_start_timeout' })), readyTimeoutMs);
      const onEvent = (event) => {
        if (event.type === 'ready') { clearTimeout(timer); session.events.off('event', onEvent); resolve(); }
        else if (event.type === 'error') { clearTimeout(timer); session.events.off('event', onEvent); reject(Object.assign(new Error(event.message || 'Native helper failed to start.'), { code: event.code || 'helper_start_failed' })); }
      };
      session.events.on('event', onEvent);
    });
    try { enqueue(encodeFrame('start', { language, prompt })); await ready; }
    catch (error) { if (active === session) { active.terminal = true; terminate('SIGTERM'); } starting = false; throw error; }
    starting = false;
    return { sessionId, baseOffsetMs };
  }

  function pushAudio(sessionId, { samples, elapsedMs }) {
    if (!active || active.id !== sessionId || active.terminal) return false;
    const relativeElapsedMs = Math.max(0, Math.round(elapsedMs - active.baseOffsetMs));
    enqueue(encodeFrame('audio', { samples, elapsedMs: relativeElapsedMs }));
    return true;
  }

  async function stop(sessionId) {
    if (!active || active.id !== sessionId || active.terminal) return false;
    const session = active;
    const complete = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { terminate('SIGTERM'); reject(Object.assign(new Error('Native helper stop timed out.'), { code: 'helper_stop_timeout' })); }, stopTimeoutMs);
      session.stopTimer = timer;
      session.events.on('terminal', (event) => { clearTimeout(timer); event.type === 'complete' ? resolve(true) : reject(Object.assign(new Error(event.message || 'Native helper did not complete.'), { code: event.code || event.type })); });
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
