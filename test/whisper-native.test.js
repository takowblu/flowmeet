const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWhisperNativeAdapter } = require('../lib/whisper-native');

test('native Whisper is an optional local UI path and Web Whisper remains available', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.match(source, /state\.nativeWhisperAvailable\?button\('transcribe-native'/);
  assert.match(source, /speech\?\.engines\?\.whisperNative\?\.available/);
  assert.match(source, /transcribe-recordings/);
  assert.match(source, /terms:window\.FlowmeetTranscriptionTerms\?\.readTerms/);
  assert.match(source, /原生 CLI 為選用設定；目前可用本機 Web Whisper/);
});

test('native whisper prompt removes duplicates and stays within bounds', () => {
  const adapter = createWhisperNativeAdapter({ cliPath: '/missing', modelPath: '/missing' });
  assert.equal(adapter.buildPrompt([' Flowmeet ', 'flowmeet', '客戶專案']), 'Flowmeet, 客戶專案');
  assert.equal(adapter.buildPrompt(Array.from({ length: 100 }, (_, i) => 't' + i)).split(', ').length, 40);
  assert.ok(adapter.buildPrompt(['x'.repeat(121), 'y'.repeat(121)]).length <= 1000);
  assert.equal(adapter.buildPrompt(['ok', 42, '', null]), 'ok');
});

test('native whisper adapter reports unavailable until CLI and model exist', () => {
  const adapter = createWhisperNativeAdapter({ cliPath: '/missing/whisper-cli', modelPath: '/missing/model.bin' });
  assert.deepEqual(adapter.capabilities(), { available: false, offline: false, reason: 'engine_or_model_missing' });
});

test('native whisper adapter invokes CLI with an argument array and parses timed segments', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-whisper-'));
  try {
    const cli = path.join(dir, 'whisper-cli');
    const model = path.join(dir, 'model.bin');
    fs.writeFileSync(model, 'fixture');
    fs.writeFileSync(cli, '#!/bin/sh\nout=""\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = "-of" ]; then out="$2"; shift 2; else shift; fi\ndone\nprintf \'{"transcription":[{"timestamps":{"from":"00:00:01,200","to":"00:00:02,300"},"text":" 測試文字 "}]}\' > "$out.json"\n');
    fs.chmodSync(cli, 0o755);
    const input = path.join(dir, 'meeting audio.wav');
    fs.writeFileSync(input, 'audio');
    const adapter = createWhisperNativeAdapter({ cliPath: cli, modelPath: model });
    assert.deepEqual(adapter.capabilities(), { available: true, offline: true, reason: null });
    const result = await adapter.transcribeFile(input, { language: 'zh' });
    assert.deepEqual(result, { backend: 'default', segments: [{ timestampMs: 1200, endMs: 2300, text: '測試文字' }] });
    fs.writeFileSync(cli, fs.readFileSync(cli, 'utf8').replace('00:00:01,200', '00:00:01.200').replace('00:00:02,300', '00:00:02.300'));
    const dotResult = await adapter.transcribeFile(input, { language: 'zh' });
    assert.deepEqual(dotResult, result);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('native whisper passes bounded glossary prompt as one CLI argument', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-whisper-prompt-'));
  try {
    const cli = path.join(dir, 'whisper-cli');
    const model = path.join(dir, 'model.bin');
    const input = path.join(dir, 'meeting.wav');
    const expected = 'Flowmeet 客戶專案';
    fs.writeFileSync(model, 'fixture');
    fs.writeFileSync(input, 'audio');
    fs.writeFileSync(cli, `#!/bin/sh
out=""
found=0
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--prompt" ]; then
    [ "$2" = "${expected}" ] || exit 18
    found=1
    shift 2
  elif [ "$1" = "-of" ]; then out="$2"; shift 2
  else shift
  fi
done
[ "$found" -eq 1 ] || exit 19
printf '{"transcription":[{"timestamps":{"from":"00:00:00.000","to":"00:00:01.000"},"text":"ok"}]}' > "$out.json"
`);
    fs.chmodSync(cli, 0o755);
    const adapter = createWhisperNativeAdapter({ cliPath: cli, modelPath: model });
    const result = await adapter.transcribeFile(input, { language: 'zh', prompt: [expected] });
    assert.equal(result.segments[0].text, 'ok');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('native Whisper backend override preserves auto defaults and configures Intel Metal buffers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-whisper-backend-'));
  try {
    const cli = path.join(dir, 'whisper-cli');
    const model = path.join(dir, 'model.bin');
    const input = path.join(dir, 'meeting.wav');
    const argsFile = path.join(dir, 'args.txt');
    const metalFile = path.join(dir, 'metal.txt');
    fs.writeFileSync(model, 'fixture'); fs.writeFileSync(input, 'audio');
    fs.writeFileSync(cli, `#!/bin/sh
out=""
printf '%s\\n' "$@" > "$FLOWMEET_WHISPER_ARGS_FILE"
printf '%s\\n' "\${GGML_METAL_SHARED_BUFFERS_ENABLE-}" > "$FLOWMEET_WHISPER_METAL_FILE"
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-of" ]; then out="$2"; shift 2
  else shift
  fi
done
printf '{"transcription":[{"timestamps":{"from":"00:00:00.000","to":"00:00:01.000"},"text":"ok"}]}' > "$out.json"
`);
    fs.chmodSync(cli, 0o755);
    const baseEnv = { ...process.env, FLOWMEET_WHISPER_ARGS_FILE: argsFile, FLOWMEET_WHISPER_METAL_FILE: metalFile };
    delete baseEnv.GGML_METAL_SHARED_BUFFERS_ENABLE;
    async function run(backend, platform = 'darwin', arch = 'x64') {
      const adapter = createWhisperNativeAdapter({ cliPath: cli, modelPath: model, backend, platform, arch, env: baseEnv });
      await adapter.transcribeFile(input, { language: 'zh' });
      return {
        args: fs.readFileSync(argsFile, 'utf8').trim().split('\n'),
        metal: fs.readFileSync(metalFile, 'utf8').trim(),
      };
    }

    const autoIntel = await run('auto');
    assert.equal(autoIntel.args.includes('-ng'), false);
    assert.equal(autoIntel.metal, '1');

    const cpu = await run('cpu', 'darwin', 'arm64');
    assert.equal(cpu.args.includes('-ng'), true);
    assert.equal(cpu.metal, '');

    const metalIntel = await run('metal');
    assert.equal(metalIntel.args.includes('-ng'), false);
    assert.equal(metalIntel.metal, '1');

    const autoAppleSilicon = await run('auto', 'darwin', 'arm64');
    assert.equal(autoAppleSilicon.args.includes('-ng'), false);
    assert.equal(autoAppleSilicon.metal, '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('invalid native CLI output is rejected with a stable error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-whisper-'));
  try {
    const cli = path.join(dir, 'bad-cli');
    const model = path.join(dir, 'model.bin');
    const input = path.join(dir, 'meeting.wav');
    fs.writeFileSync(model, 'fixture'); fs.writeFileSync(input, 'audio');
    fs.writeFileSync(cli, '#!/bin/sh\nexit 0\n'); fs.chmodSync(cli, 0o755);
    const adapter = createWhisperNativeAdapter({ cliPath: cli, modelPath: model });
    await assert.rejects(adapter.transcribeFile(input), { code: 'invalid_engine_output' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
