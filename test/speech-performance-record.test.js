const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRecord, parseArgs } = require('../scripts/speech-performance-record.js');

test('performance record includes host and benchmark results without inventing optional CPU/GPU metrics', () => {
  const record = createRecord({
    host: { platform: 'darwin', arch: 'x64', release: '22.6.0' },
    engine: 'whisper-native', model: 'small-q5',
    results: [{ rtf: 0.8, latencyMs: 210, cer: 0.14 }],
  });
  assert.deepEqual(record.device, { platform: 'darwin', arch: 'x64', release: '22.6.0' });
  assert.equal(record.engine, 'whisper-native');
  assert.equal(record.summary.rtf.median, 0.8);
  assert.equal(record.summary.latencyMs.median, 210);
  assert.equal(record.schemaVersion, 2);
  assert.equal(record.metrics.cpuTimeMs, null);
  assert.equal(record.metrics.cpuCapacitySharePercent, null);
  assert.equal(record.metrics.gpuCommandBufferTimeMs, null);
  assert.equal(record.metrics.gpuHelperBusyTimePercent, null);
});

test('summarizes CPU/GPU time and utilization proxies over available repetitions', () => {
  const record = createRecord({
    host: { platform: 'darwin', arch: 'arm64', release: '25.0.0' },
    engine: 'apple-speech', model: 'system',
    results: [
      { rtf: 0.5, latencyMs: 100, cer: 0.12, cpuTimeMs: 70, cpuCapacitySharePercent: 18, gpuCommandBufferTimeMs: 33, gpuHelperBusyTimePercent: 34 },
      { rtf: 0.7, latencyMs: 120, cer: 0.1, cpuTimeMs: 90, cpuCapacitySharePercent: 22, gpuCommandBufferTimeMs: null, gpuHelperBusyTimePercent: null },
      { rtf: 0.6, latencyMs: 110, cer: 0.11, cpuTimeMs: 80, cpuCapacitySharePercent: 20, gpuCommandBufferTimeMs: 37, gpuHelperBusyTimePercent: 36 },
    ],
  });
  assert.equal(record.summary.rtf.median, 0.6);
  assert.ok(Math.abs(record.summary.rtf.iqr - 0.1) < 1e-12);
  assert.equal(record.metrics.cpuTimeMs.median, 80);
  assert.equal(record.metrics.cpuCapacitySharePercent.median, 20);
  assert.equal(record.metrics.gpuCommandBufferTimeMs.count, 2);
  assert.equal(record.metrics.gpuCommandBufferTimeMs.median, 35);
  assert.equal(record.metrics.gpuHelperBusyTimePercent.median, 35);
});

test('rejects legacy battery, power, and thermal measurements', () => {
  assert.throws(() => createRecord({
    engine: 'whisper-native', model: 'small-q5',
    results: [{ rtf: 0.8, latencyMs: 210, cer: 0.14 }],
    metrics: { batteryPercent: 91 },
  }), /legacy power or battery metrics are not supported/);
  assert.throws(() => createRecord({
    engine: 'whisper-native', model: 'small-q5',
    results: [{ rtf: 0.8, latencyMs: 210, cer: 0.14, powerSource: 'ac' }],
  }), /power and battery fields are not supported/);
});

test('CLI parser requires benchmark input and engine/model metadata', () => {
  assert.throws(() => parseArgs([]), /--input/);
  assert.throws(() => parseArgs(['--input', 'result.json']), /--engine/);
  assert.deepEqual(parseArgs(['--input', 'result.json', '--engine', 'whisper-native', '--model', 'small-q5']), {
    input: 'result.json', engine: 'whisper-native', model: 'small-q5',
  });
});
