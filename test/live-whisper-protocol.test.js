const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  encodeFrame,
  decodeFrames,
  MAX_AUDIO_SAMPLES,
} = require('../lib/live-whisper-protocol');

test('live helper protocol uses bounded little-endian typed frames', () => {
  const frame = encodeFrame('audio', { elapsedMs: 1200, samples: new Float32Array([0.25, -0.5]) });
  const decoded = decodeFrames(frame);
  assert.equal(decoded.frames.length, 1);
  assert.equal(decoded.frames[0].type, 'audio');
  assert.equal(decoded.frames[0].elapsedMs, 1200);
  assert.deepEqual(Array.from(decoded.frames[0].samples), [0.25, -0.5]);
  assert.ok(decoded.frames[0].samples instanceof Float32Array);
  assert.ok(MAX_AUDIO_SAMPLES <= 16000);
});

test('live helper start frame validates locale and prompt and decodes helper events', () => {
  const start = decodeFrames(encodeFrame('start', { language: 'zh', prompt: 'Flowmeet, 專案詞彙' }));
  assert.deepEqual(start.frames, [{ type: 'start', language: 'zh', prompt: 'Flowmeet, 專案詞彙' }]);
  assert.throws(() => encodeFrame('start', { language: 'zh-TW' }), /language/);
  assert.throws(() => encodeFrame('start', { language: 'zh', prompt: 'x'.repeat(1001) }), /prompt/);
  assert.throws(() => encodeFrame('start', { language: 'zh', prompt: 'safe\0unsafe' }), /prompt/);

  const eventPayload = Buffer.from('{"text":"測試","timestampMs":1200,"type":"forged"}');
  const eventFrame = Buffer.alloc(5 + eventPayload.length);
  eventFrame[0] = 129;
  eventFrame.writeUInt32LE(eventPayload.length, 1);
  eventPayload.copy(eventFrame, 5);
  assert.deepEqual(decodeFrames(eventFrame).frames, [{ type: 'partial', text: '測試', timestampMs: 1200 }]);
});

test('live helper decoder tolerates partial headers and payloads', () => {
  const frame = encodeFrame('stop');
  const first = decodeFrames(frame.subarray(0, 2));
  const second = decodeFrames(frame.subarray(2), first.remainder);
  assert.equal(first.frames.length, 0);
  assert.deepEqual(second.frames.map(({ type }) => type), ['stop']);
  assert.equal(second.remainder.length, 0);
});

test('live helper protocol rejects unknown types, invalid rates and overlong PCM frames', () => {
  assert.throws(() => encodeFrame('unknown'), /frame type/);
  assert.throws(() => encodeFrame('audio', { elapsedMs: -1, samples: new Float32Array([0]) }), /elapsed/);
  assert.throws(() => encodeFrame('audio', { elapsedMs: 0, samples: new Float32Array(MAX_AUDIO_SAMPLES + 1) }), /one second/);
});
