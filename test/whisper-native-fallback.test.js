const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWhisperNativeAdapter } = require('../lib/whisper-native');

function fixture(failureMode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-whisper-fallback-test-'));
  const cli = path.join(dir, 'whisper-cli.js'), model = path.join(dir, 'model.bin'), input = path.join(dir, 'meeting.wav');
  const calls = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(model, 'fixture'); fs.writeFileSync(input, 'audio');
  fs.writeFileSync(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FLOWMEET_CALLS, JSON.stringify(args) + '\\n');
const isCpu = args.includes('-ng');
const failureMode = process.env.FLOWMEET_FAILURE_MODE;
if (failureMode.startsWith('gpu-then-cpu') && !isCpu) { process.stderr.write('GGML_ASSERT(buffer) failed\\n0 ggml_backend_buffer_is_host\\n1 whisper_model_load'); process.exit(134); }
if (failureMode === 'gpu-then-cpu-failure' && isCpu) { process.stderr.write('CPU retry failed'); process.exit(1); }
if (failureMode === 'unrelated') { process.stderr.write('invalid model header'); process.exit(1); }
if (failureMode === 'gpu-init-always') { process.stderr.write('GGML_ASSERT(buffer) failed\\n0 ggml_backend_buffer_is_host\\n1 whisper_model_load'); process.exit(134); }
const prefix = args[args.indexOf('-of') + 1];
fs.writeFileSync(prefix + '.json', JSON.stringify({transcription:[{timestamps:{from:'00:00:00.000',to:'00:00:01.000'},text:'fixture transcript'}]}));
`);
  fs.chmodSync(cli, 0o755);
  return { dir, cli, model, input, calls, env: { ...process.env, FLOWMEET_CALLS: calls, FLOWMEET_FAILURE_MODE: failureMode } };
}

function readCalls(pathname) {
  return fs.readFileSync(pathname, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

test('auto mode retries the same request on CPU after a known GPU initialization abort', async () => {
  const f = fixture('gpu-then-cpu-success');
  try {
    const adapter = createWhisperNativeAdapter({ cliPath: f.cli, modelPath: f.model, backend: 'auto', env: f.env });
    const result = await adapter.transcribeFile(f.input, { language: 'zh', prompt: ['Flowmeet', '客戶詞彙'] });
    assert.equal(result.backend, 'cpu-fallback');
    assert.deepEqual(result.segments, [{ timestampMs: 0, endMs: 1000, text: 'fixture transcript' }]);
    const calls = readCalls(f.calls);
    assert.equal(calls.length, 2);
    for (const args of calls) {
      assert.ok(args.includes(f.model));
      assert.ok(args.includes(f.input));
      assert.ok(args.includes('zh'));
      assert.deepEqual(args.slice(args.indexOf('--prompt'), args.indexOf('--prompt') + 2), ['--prompt', 'Flowmeet, 客戶詞彙']);
    }
    assert.equal(calls[0].includes('-ng'), false);
    assert.equal(calls[1].includes('-ng'), true);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('failed CPU fallback retains both the CPU and GPU initialization errors', async () => {
  const f = fixture('gpu-then-cpu-failure');
  try {
    const adapter = createWhisperNativeAdapter({ cliPath: f.cli, modelPath: f.model, backend: 'auto', env: f.env });
    await assert.rejects(adapter.transcribeFile(f.input), error => {
      assert.equal(error.code, 'engine_failed');
      assert.match(error.detail, /CPU retry failed/);
      assert.match(error.gpuInitializationError?.detail || '', /GGML_ASSERT\(buffer\) failed/);
      return true;
    });
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('auto mode does not retry unrelated failures and explicit Metal does not change backend', async () => {
  const unrelated = fixture('unrelated');
  const explicitCpu = fixture('gpu-init-always');
  const explicitMetal = fixture('gpu-init-always');
  try {
    const auto = createWhisperNativeAdapter({ cliPath: unrelated.cli, modelPath: unrelated.model, backend: 'auto', env: unrelated.env });
    await assert.rejects(auto.transcribeFile(unrelated.input), { code: 'engine_failed' });
    assert.equal(readCalls(unrelated.calls).length, 1);

    const cpu = createWhisperNativeAdapter({ cliPath: explicitCpu.cli, modelPath: explicitCpu.model, backend: 'cpu', env: explicitCpu.env });
    await assert.rejects(cpu.transcribeFile(explicitCpu.input), { code: 'engine_failed' });
    const cpuCalls = readCalls(explicitCpu.calls);
    assert.equal(cpuCalls.length, 1);
    assert.equal(cpuCalls[0].includes('-ng'), true);

    const metal = createWhisperNativeAdapter({ cliPath: explicitMetal.cli, modelPath: explicitMetal.model, backend: 'metal', env: explicitMetal.env });
    await assert.rejects(metal.transcribeFile(explicitMetal.input), { code: 'engine_failed' });
    const calls = readCalls(explicitMetal.calls);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].includes('-ng'), false);
  } finally {
    fs.rmSync(unrelated.dir, { recursive: true, force: true });
    fs.rmSync(explicitCpu.dir, { recursive: true, force: true });
    fs.rmSync(explicitMetal.dir, { recursive: true, force: true });
  }
});
