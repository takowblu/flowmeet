const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createLiveWhisperSessionManager } = require('../lib/live-whisper-session-manager');
const { encodeFrame, decodeFrames } = require('../lib/live-whisper-protocol');

function eventFrame(type, value = {}) {
  const names = { ready:128, partial:129, final:130, complete:131, error:132, cancelled:133 };
  const payload = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(5); header[0] = names[type]; header.writeUInt32LE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function fakeChild({ holdWrites = false, suppressReady = false, ignoreStop = false, hangOnKill = false, suppressSpawn = false, earlyError = null } = {}) {
  const child = new EventEmitter();
  child.exitCode = null; child.killed = false;
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.stdin = new EventEmitter(); child.stdin.destroyed = false; child.frames = [];
  if (!suppressSpawn) queueMicrotask(() => {
    child.emit('spawn');
    if (earlyError) { child.stdout.emit('data', eventFrame('error', earlyError)); child.exitCode=1; child.emit('exit',1,null); child.emit('close',1,null); }
  });
  child.stdin.write = (frame, callback) => {
    child.frames.push(Buffer.from(frame));
    const parsed = decodeFrames(frame).frames[0];
    if (parsed?.type === 'start' && !suppressReady) queueMicrotask(() => child.stdout.emit('data', eventFrame('ready', { engine: 'fake' })));
    if (parsed?.type === 'stop' && !ignoreStop) queueMicrotask(() => child.stdout.emit('data', Buffer.concat([eventFrame('final', { timestampMs: 0, endMs: 500, text: 'final' }), eventFrame('complete')])));
    if (!holdWrites) queueMicrotask(() => callback?.());
    return true;
  };
  child.kill = (signal) => { child.killed = true; child.lastSignal = signal; if (!hangOnKill) { child.exitCode = signal === 'SIGKILL' ? 137 : 143; queueMicrotask(() => { child.emit('exit', child.exitCode, signal); child.emit('close', child.exitCode, signal); }); } return true; };
  return child;
}

function configured(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-live-test-'));
  const helperPath = path.join(dir, 'helper'), modelPath = path.join(dir, 'model');
  fs.writeFileSync(helperPath, 'helper'); fs.chmodSync(helperPath, 0o755); fs.writeFileSync(modelPath, 'model');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const children = [];
  const manager = createLiveWhisperSessionManager({ helperPath, modelPath, probeHelper:() => true, spawnProcess: () => { const child = fakeChild(options); children.push(child); return child; }, readyTimeoutMs: 500, stopTimeoutMs: 500, cancelGraceMs: 5, ...options });
  return { manager, children, helperPath, modelPath };
}

test('native manager rebases meeting elapsed time to helper session time and awaits final stop', async (t) => {
  const { manager, children } = configured(t);
  assert.equal(manager.capability().available, true);
  await manager.start({ sessionId: 's1', baseOffsetMs: 8700 });
  manager.pushAudio('s1', { samples: new Float32Array(160), elapsedMs: 9700 });
  const audio = children[0].frames.map((frame) => decodeFrames(frame).frames[0]).find((frame) => frame?.type === 'audio');
  assert.equal(audio.elapsedMs, 1000);
  assert.equal(await manager.stop('s1'), true);
  assert.ok(manager.getSession('s1').history.some((event) => event.type === 'complete'));
  manager.close();
});

test('native manager reports bounded queue overflow and cancels helper while caller can keep recording', async (t) => {
  const { manager, children } = configured(t, { holdWrites: true, maxQueueBytes: 24 });
  await manager.start({ sessionId: 's2' });
  assert.throws(() => manager.pushAudio('s2', { samples: new Float32Array(8), elapsedMs: 0 }), { code: 'live_queue_overflow' });
  assert.equal(children[0].killed, true);
  assert.equal(manager.getSession('s2').history.at(-1).type, 'error');
  manager.close();
});

test('cancel during synchronous inference makes late helper output terminally irrelevant', async (t) => {
  const { manager, children } = configured(t);
  await manager.start({ sessionId: 's3' });
  assert.equal(manager.cancel('s3'), true);
  assert.equal(children[0].lastSignal, 'SIGTERM');
  children[0].stdout.emit('data', eventFrame('final', { timestampMs: 0, endMs: 10, text: 'late' }));
  assert.equal(manager.getSession('s3').history.at(-1).type, 'cancelled');
  manager.close();
});

test('manager waits for the killed helper to exit before allowing a replacement', async (t) => {
  const { manager, children } = configured(t, { hangOnKill:true, cancelGraceMs:5 });
  await manager.start({ sessionId:'restart-one' });
  manager.cancel('restart-one');
  await assert.rejects(manager.start({ sessionId:'restart-two' }), { code:'helper_restart_pending' });
  assert.equal(children.length, 1);
  manager.close();
});

test('manager times out a helper that never becomes ready and terminates it', async (t) => {
  const { manager, children } = configured(t, { suppressReady:true, readyTimeoutMs:15 });
  await assert.rejects(manager.start({ sessionId:'timeout' }), { code:'helper_start_timeout' });
  assert.equal(children[0].lastSignal, 'SIGTERM');
  assert.equal(manager.getSession('timeout').events.listenerCount('event'), 0);
});

test('manager bounds stop wait when synchronous inference never returns', async (t) => {
  const { manager, children } = configured(t, { ignoreStop:true, stopTimeoutMs:15 });
  await manager.start({ sessionId:'stalled-stop' });
  await assert.rejects(manager.stop('stalled-stop'), { code:'helper_stop_timeout' });
  assert.equal(children[0].lastSignal, 'SIGTERM');
  manager.close();
});

test('capability stays unavailable when an executable does not pass the helper protocol probe', async (t) => {
  const { helperPath, modelPath } = configured(t);
  const manager = createLiveWhisperSessionManager({ helperPath, modelPath, probeHelper:() => false });
  assert.deepEqual(manager.capability(), { available:false, reason:'native_live_helper_protocol_unverified', protocol:'flowmeet-whisper-framed-v1' });
});

test('late write callback from a cancelled generation cannot stall the replacement session', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-live-generation-'));
  const helperPath = path.join(dir, 'helper'), modelPath = path.join(dir, 'model');
  fs.writeFileSync(helperPath, 'x'); fs.chmodSync(helperPath, 0o755); fs.writeFileSync(modelPath, 'x');
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const children = [];
  const manager = createLiveWhisperSessionManager({ helperPath, modelPath, probeHelper:()=>true, spawnProcess:()=>{const child=fakeChild();children.push(child);return child;} });
  await manager.start({ sessionId:'old-generation' });
  const old = children[0]; let lateCallback;
  const oldWrite = old.stdin.write;
  old.stdin.write = (frame, callback) => {
    const type = decodeFrames(frame).frames[0]?.type;
    if (type === 'audio') { lateCallback=callback; old.frames.push(Buffer.from(frame)); return true; }
    return oldWrite(frame, callback);
  };
  manager.pushAudio('old-generation', { samples:new Float32Array([0.2]), elapsedMs:0 });
  assert.equal(typeof lateCallback, 'function');
  manager.cancel('old-generation');
  await manager.start({ sessionId:'new-generation' });
  manager.pushAudio('new-generation', { samples:new Float32Array([0.4]), elapsedMs:0 });
  lateCallback();
  await new Promise((resolve)=>setImmediate(resolve));
  assert.ok(children[1].frames.map((frame)=>decodeFrames(frame).frames[0]).some((frame)=>frame?.type==='audio'));
  manager.close();
});

test('manager close terminates the persistent helper for server shutdown', async (t) => {
  const { manager, children } = configured(t);
  await manager.start({ sessionId:'shutdown' });
  manager.close();
  assert.equal(children[0].lastSignal, 'SIGTERM');
});

test('a helper spawn error followed by close does not poison the next start', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-live-spawn-error-'));
  const helperPath = path.join(dir, 'helper'), modelPath = path.join(dir, 'model');
  fs.writeFileSync(helperPath, 'x'); fs.chmodSync(helperPath, 0o755); fs.writeFileSync(modelPath, 'x');
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const children = [];
  const manager = createLiveWhisperSessionManager({ helperPath, modelPath, probeHelper:()=>true, readyTimeoutMs:100, spawnProcess:()=>{
    const child=fakeChild({suppressSpawn:children.length===0}); children.push(child);
    if(children.length===1) queueMicrotask(()=>{child.emit('error', new Error('ENOENT')); child.emit('close', -2, null);});
    return child;
  } });
  await assert.rejects(manager.start({ sessionId:'spawn-fails' }), { code:'helper_spawn_failed' });
  await manager.start({ sessionId:'spawn-retry' });
  assert.equal(children.length, 2);
  manager.close();
});

test('buffered stdout from a retired child cannot enter the replacement session', async (t) => {
  const { manager, children } = configured(t);
  await manager.start({ sessionId:'stdout-old' });
  const old = children[0];
  manager.cancel('stdout-old');
  await manager.start({ sessionId:'stdout-new' });
  old.stdout.emit('data', eventFrame('final', { timestampMs:3, endMs:4, text:'late old output' }));
  old.stdout.emit('data', eventFrame('error', { code:'late_old_error', message:'stale error' }));
  children[1].stdout.emit('data', eventFrame('partial', { timestampMs:5, endMs:6, text:'new output' }));
  const history = manager.getSession('stdout-new').history;
  assert.equal(history.some((event)=>event.text==='late old output'), false);
  assert.equal(history.some((event)=>event.code==='late_old_error'), false);
  assert.equal(history.some((event)=>event.text==='new output'), true);
  manager.close();
});

test('helper model error emitted immediately after spawn rejects without an active-session crash', async (t) => {
  const { manager, children } = configured(t, { earlyError:{ code:'model_load_failed', message:'Model could not load.' } });
  await assert.rejects(manager.start({ sessionId:'early-model-error' }), { code:'model_load_failed' });
  assert.equal(manager.getSession('early-model-error'), null);
  assert.equal(children[0].frames.length, 0);
  manager.close();
});
