const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRecord, parseArgs } = require('../scripts/speech-performance-record.js');

test('performance record includes host and benchmark results without inventing optional metrics', () => {
  const record = createRecord({
    host: { platform: 'darwin', arch: 'x64', release: '22.6.0' },
    engine: 'whisper-native', model: 'small-q5',
    results: [{ rtf: 0.8, latencyMs: 210, cer: 0.14 }],
  });
  assert.deepEqual(record.device, { platform: 'darwin', arch: 'x64', release: '22.6.0' });
  assert.equal(record.engine, 'whisper-native');
  assert.equal(record.summary.rtf.median, 0.8);
  assert.equal(record.summary.latencyMs.median, 210);
  assert.equal(record.metrics.cpuPercent, null);
  assert.equal(record.metrics.gpuPercent, null);
  assert.equal(record.metrics.batteryPercent, null);
  assert.equal(record.metrics.thermalState, null);
});

test('summarizes benchmark repetitions and preserves available power readings', () => {
  const record = createRecord({
    host: { platform: 'darwin', arch: 'arm64', release: '25.0.0' },
    engine: 'apple-speech', model: 'system',
    results: [
      { rtf: 0.5, latencyMs: 100, cer: 0.12 },
      { rtf: 0.7, latencyMs: 120, cer: 0.1 },
      { rtf: 0.6, latencyMs: 110, cer: 0.11 },
    ],
    metrics: { cpuPercent: 22, gpuPercent: null, batteryPercent: 91, thermalState: 'nominal' },
  });
  assert.equal(record.summary.rtf.median, 0.6);
  assert.ok(Math.abs(record.summary.rtf.iqr - 0.1) < 1e-12);
  assert.equal(record.metrics.batteryPercent, 91);
  assert.equal(record.metrics.gpuPercent, null);
});

test('CLI parser requires benchmark input and engine/model metadata', () => {
  assert.throws(() => parseArgs([]), /--input/);
  assert.throws(() => parseArgs(['--input', 'result.json']), /--engine/);
  assert.deepEqual(parseArgs(['--input', 'result.json', '--engine', 'whisper-native', '--model', 'small-q5']), {
    input: 'result.json', engine: 'whisper-native', model: 'small-q5',
  });
});
