'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { parseArgs, loadFixtures, runClip, summarize } = require('../scripts/run-live-whisper-benchmark.js');

test('live benchmark options require explicit executable and output paths', () => {
  assert.throws(() => parseArgs([]), /--manifest is required/);
  assert.throws(() => parseArgs([
    '--manifest', 'manifest.json', '--audio-dir', 'audio', '--helper', 'helper',
    '--model', 'model.bin', '--pcm-decoder', 'decoder', '--whisper-revision', 'abc123', '--output', 'out.json',
    '--repetitions', '0',
  ]), /from 1 to 20/);
  assert.equal(parseArgs([
    '--manifest', 'manifest.json', '--audio-dir', 'audio', '--helper', 'helper',
    '--model', 'model.bin', '--pcm-decoder', 'decoder', '--whisper-revision', 'abc123', '--output', 'out.json',
  ]).repetitions, 5);
});

test('live benchmark fixture loader checks bytes and digest before PCM conversion', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-benchmark-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const audioDir = path.join(dir, 'audio');
  fs.mkdirSync(audioDir);
  const audio = Buffer.from('CC0 fixture test');
  fs.writeFileSync(path.join(audioDir, 'sample.mp3'), audio);
  const digest = crypto.createHash('sha256').update(audio).digest('hex');
  const manifest = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({ source: 'test', records: [{
    file: 'sample.mp3', reference: '測試', bytes: audio.length, sha256: digest,
  }] }));
  const decoder = path.join(dir, 'decoder.js');
  fs.writeFileSync(decoder, '#!/usr/bin/env node\nprocess.stdout.write(Buffer.alloc(16000 * 4));\n');
  fs.chmodSync(decoder, 0o755);
  const loaded = loadFixtures(manifest, audioDir, decoder);
  assert.equal(loaded.fixtures.length, 1);
  assert.equal(loaded.fixtures[0].sampleCount, 16000);
  assert.equal(loaded.fixtures[0].durationMs, 1000);
  fs.rmSync(loaded.tempDir, { recursive: true, force: true });

  fs.writeFileSync(path.join(audioDir, 'sample.mp3'), Buffer.from('changed fixture'));
  assert.throws(() => loadFixtures(manifest, audioDir, decoder), /does not match/);
});

test('summary excludes failed metal attempts from complete repetition metrics', () => {
  const rows = [
    { backend: 'cpu', rep: 1, success: true, cer: 0, exactMatch: true, durationMs: 1000, coldEndToEndMs: 500, rtf: 0.5, reference: '測試' },
    { backend: 'metal', rep: 1, success: false, durationMs: 1000, error: 'Metal init unavailable', reference: '測試' },
    { backend: 'metal', rep: 2, success: true, durationMs: 1000, coldEndToEndMs: 200, rtf: 0.2, cer: 0, exactMatch: true, reference: '測試' },
  ];
  const result = summarize(rows, 2, 1);
  assert.equal(result.cpu.completeRepetitions, 1);
  assert.equal(result.cpu.weightedCerByRepetition.median, 0);
  assert.equal(result.metal.successful, 1);
  assert.equal(result.metal.failed, 1);
  assert.equal(result.metal.completeRepetitions, 0);
  assert.equal(result.metal.confirmedRuntime, 0);
  assert.equal(result.metal.successfulButUnconfirmed, 1);
  assert.equal(result.metal.corpusWallMsByRepetition, null);
});

test('summary aggregates per-process CPU time and Metal command-buffer time separately', () => {
  const common = {
    rep: 1, success: true, cer: 0, exactMatch: true, durationMs: 1000, coldEndToEndMs: 500,
    reference: '測試', cpuMetricsAvailable: true, cpuUserMs: 80, cpuSystemMs: 20,
    cpuTimeMs: 100, inferenceWallMs: 400, logicalCpuCount: 8,
  };
  const result = summarize([
    { ...common, backend: 'cpu', gpuTelemetryAvailable: true, metalGpuCommandBufferTimeMs: 0 },
    { ...common, backend: 'metal', metalRuntimeConfirmed: true, gpuTelemetryAvailable: true, metalGpuCommandBufferTimeMs: 120 },
  ], 1, 1);
  assert.equal(result.cpu.resourceCompleteRepetitions, 1);
  assert.equal(result.cpu.cpuTimeMsByRepetition.median, 100);
  assert.equal(result.cpu.cpuCoreEquivalentUtilizationPercentByRepetition.median, 25);
  assert.equal(result.cpu.cpuCapacitySharePercentByRepetition.median, 3.125);
  assert.equal(result.cpu.gpuCommandBufferTimeMsByRepetition.median, 0);
  assert.equal(result.metal.resourceCompleteRepetitions, 1);
  assert.equal(result.metal.gpuCommandBufferTimeMsByRepetition.median, 120);
  assert.equal(result.metal.gpuBusyWallSharePercentByRepetition.median, 30);
});

test('live benchmark sends protocol frames to a fresh helper and records timings and transcript', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-live-helper-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const helper = path.join(dir, 'fake-helper.js');
  fs.writeFileSync(helper, `#!/usr/bin/env node
let pending = Buffer.alloc(0);
function event(type, payload = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  const frame = Buffer.alloc(5 + body.length);
  frame[0] = type;
  frame.writeUInt32LE(body.length, 1);
  body.copy(frame, 5);
  process.stdout.write(frame);
}
process.stdin.on('data', chunk => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 5) {
    const type = pending[0];
    const size = pending.readUInt32LE(1);
    if (pending.length < 5 + size) return;
    pending = pending.subarray(5 + size);
    if (type === 1) event(128, { backendRequested: process.argv[3] });
    if (type === 3) {
      event(130, { timestampMs: 0, endMs: 1000, text: '測試' });
      event(131, {
        cpuMetricsAvailable: true,
        cpuUserMs: 8,
        cpuSystemMs: 2,
        cpuTimeMs: 10,
        inferenceWallMs: 20,
        logicalCpuCount: 8,
        cpuCoreEquivalentUtilizationPercent: 50,
        cpuCapacitySharePercent: 6.25,
      });
      if (process.argv[3] === 'metal') process.stderr.write('ggml_metal_init: picking default device: Apple M1\\nFLOWMEET_METAL_GPU_COMMAND_BUFFER_NS=5000000\\n' + 'diagnostic line\\n'.repeat(1000));
    }
  }
});
`);
  fs.chmodSync(helper, 0o755);
  const pcmPath = path.join(dir, 'fixture.f32');
  fs.writeFileSync(pcmPath, Buffer.alloc(16000 * 4));
  const result = await runClip({
    helper,
    model: path.join(dir, 'unused-model.bin'),
    whisperRevision: 'test-revision',
    backend: 'metal',
    fixture: { file: 'fixture.mp3', reference: '測試', pcmPath, sampleCount: 16000, durationMs: 1000 },
  });
  assert.equal(result.success, true);
  assert.equal(result.text, '測試');
  assert.equal(result.exactMatch, true);
  assert.ok(result.processStartToReadyMs >= 0);
  assert.ok(result.readyToCompleteMs >= 0);
  assert.match(result.metalDevicePickedLine, /picking default device/);
  assert.equal(result.metalRuntimeConfirmed, true);
  assert.equal(result.cpuTimeMs, 10);
  assert.equal(result.cpuCapacitySharePercent, 6.25);
  assert.equal(result.metalGpuCommandBufferTimeMs, 5);
  assert.equal(result.gpuTelemetryAvailable, true);
});

test('unlaunchable helper is recorded as a failed row instead of crashing the runner', async () => {
  const result = await runClip({
    helper: '/path/that/does/not/exist/flowmeet-whisper-live',
    model: '/unused-model.bin',
    whisperRevision: 'test-revision',
    backend: 'cpu',
    fixture: { file: 'fixture.mp3', reference: '測試', pcmPath: '/unused.f32', sampleCount: 16000, durationMs: 1000 },
  });
  assert.equal(result.success, false);
  assert.match(result.error, /spawn/);
});
