const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calculateRerunWindow, sliceRerunAudio } = require('../public/transcription-rerun-window.js');

test('rerun window uses source recording offsets and includes nearby context', () => {
  const recording = { id: 'recording-a', offsetMs: 30000, durationMs: 60000 };
  const segment = { id: 'segment-a', recordingId: 'recording-a', timestampMs: 31200 };
  const window = calculateRerunWindow({ recording, segment, segments: [segment, { recordingId: 'recording-a', timestampMs: 36000 }], sampleRate: 16000 });

  assert.deepEqual(window, { startMs: 0, endMs: 9200, durationMs: 9200, startSample: 0, endSample: 147200, sampleRate: 16000 });
});

test('rerun window is bounded and clamped to the decoded audio near its end', () => {
  const recording = { id: 'recording-a', offsetMs: 10000, durationMs: 60000 };
  const segment = { id: 'segment-a', recordingId: 'recording-a', timestampMs: 70000 };
  const window = calculateRerunWindow({ recording, segment, segments: [segment], sampleRate: 16000 });

  assert.deepEqual({ startMs: window.startMs, endMs: window.endMs, durationMs: window.durationMs }, { startMs: 55000, endMs: 60000, durationMs: 5000 });
  assert.equal(window.startSample, 880000);
  assert.equal(window.endSample, 960000);
  const audio = Float32Array.from({ length: 960001 }, (_, index) => index);
  const sliced = sliceRerunAudio(audio, window);
  assert.equal(sliced.length, 80000);
  assert.equal(sliced[0], 880000);
  assert.equal(sliced.at(-1), 959999);
});

test('rerun window stops at the 30-second maximum when adjacent rows are far apart', () => {
  const recording = { id: 'recording-a', offsetMs: 0, durationMs: 120000 };
  const segment = { id: 'segment-a', recordingId: 'recording-a', timestampMs: 40000 };
  const window = calculateRerunWindow({ recording, segment, segments: [segment, { recordingId: 'recording-a', timestampMs: 110000 }] });
  assert.deepEqual({ startMs: window.startMs, endMs: window.endMs, durationMs: window.durationMs }, { startMs: 35000, endMs: 65000, durationMs: 30000 });
});

test('rerun window rejects a segment from another recording or outside the source', () => {
  const recording = { id: 'recording-a', offsetMs: 10000, durationMs: 60000 };
  assert.throws(() => calculateRerunWindow({ recording, segment: { recordingId: 'recording-b', timestampMs: 20000 } }), /another recording/);
  assert.throws(() => calculateRerunWindow({ recording, segment: { recordingId: 'recording-a', timestampMs: 9000 } }), /outside the source recording/);
});

test('sliceRerunAudio clamps sample bounds and rejects an empty window', () => {
  const audio = Float32Array.from([0, 1, 2, 3]);
  assert.deepEqual([...sliceRerunAudio(audio, { startSample: -2, endSample: 2 })], [0, 1]);
  assert.throws(() => sliceRerunAudio(audio, { startSample: 4, endSample: 8 }), /empty/);
  assert.throws(() => sliceRerunAudio([0, 1], { startSample: 0, endSample: 1 }), /Float32Array/);
});
