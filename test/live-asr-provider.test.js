const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkerProvider, contract, nativeLiveCapability } = require('../public/live-asr-provider');

function fakeWorker() {
  const calls = [];
  return { calls, postMessage(message, transfer = []) { calls.push({ message, transfer }); } };
}

test('browser Worker adapter exposes the transport-neutral lifecycle and truthful native capability', () => {
  assert.deepEqual(contract, ['start', 'pushAudio', 'acknowledgeWindow', 'stop', 'cancel', 'resumePending', 'close']);
  assert.deepEqual(nativeLiveCapability, { available: false, reason: 'native_live_helper_unavailable' });
});

test('Worker adapter starts, transfers PCM, acknowledges, stops and resumes a session', () => {
  const worker = fakeWorker();
  const provider = createWorkerProvider(worker);
  provider.start({ sessionId: 's1', meetingId: 'm1', recordingId: 'r1', baseOffsetMs: 500 });
  const samples = new Float32Array([0.1, 0.2]);
  provider.pushAudio({ sessionId: 's1', samples, elapsedMs: 700 });
  provider.acknowledgeWindow({ sessionId: 's1', windowId: 'w1', success: true });
  provider.stop('s1');
  provider.resumePending();
  assert.deepEqual(worker.calls.map(({ message }) => message.type), [
    'stream-start', 'stream-audio', 'stream-window-ack', 'stream-stop', 'stream-resume',
  ]);
  assert.equal(worker.calls[1].message.samples, samples);
  assert.deepEqual(worker.calls[1].transfer, [samples.buffer]);
  assert.equal(provider.pushAudio({ sessionId: 's1', samples: new Float32Array([0]), elapsedMs: 800 }), false);
  provider.close();
  assert.throws(() => provider.resumePending(), /closed/);
});

test('Worker adapter rejects duplicate sessions and malformed audio', () => {
  const provider = createWorkerProvider(fakeWorker());
  provider.start({ sessionId: 's1', meetingId: 'm1', recordingId: 'r1' });
  assert.throws(() => provider.start({ sessionId: 's1', meetingId: 'm1', recordingId: 'r1' }), /already started/);
  assert.throws(() => provider.pushAudio({ sessionId: 's1', samples: new ArrayBuffer(8) }), /Float32 PCM/);
});

test('cancelling a session stops new PCM while the worker preserves durable windows', () => {
  const worker = fakeWorker();
  const provider = createWorkerProvider(worker);
  provider.start({ sessionId: 's1', meetingId: 'm1', recordingId: 'r1' });
  assert.equal(provider.cancel('s1'), true);
  assert.equal(provider.cancel('s1'), false);
  assert.equal(provider.pushAudio({ sessionId: 's1', samples: new Float32Array([0]), elapsedMs: 1 }), false);
  assert.deepEqual(worker.calls.map(({ message }) => message.type), ['stream-start', 'stream-cancel']);
});
