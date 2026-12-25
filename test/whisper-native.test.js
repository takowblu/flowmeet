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
  assert.match(source, /原生 CLI 為選用設定；目前可用本機 Web Whisper/);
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
    fs.writeFileSync(cli, '#!/bin/sh\nout=""\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = "-of" ]; then out="$2"; shift 2; else shift; fi\ndone\nprintf \'{"transcription":[{"timestamps":{"from":"00:00:01.200","to":"00:00:02.300"},"text":" 測試文字 "}]}\' > "$out.json"\n');
    fs.chmodSync(cli, 0o755);
    const input = path.join(dir, 'meeting audio.wav');
    fs.writeFileSync(input, 'audio');
    const adapter = createWhisperNativeAdapter({ cliPath: cli, modelPath: model });
    assert.deepEqual(adapter.capabilities(), { available: true, offline: true, reason: null });
    const result = await adapter.transcribeFile(input, { language: 'zh' });
    assert.deepEqual(result, [{ timestampMs: 1200, endMs: 2300, text: '測試文字' }]);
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
