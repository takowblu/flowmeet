const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

test('native transcription API reports local CPU fallback after GPU initialization abort', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-native-api-fallback-'));
  const model = path.join(dir, 'model.bin'), cli = path.join(dir, 'whisper-cli.js');
  const dataDir = path.join(dir, 'data'), port = await freePort(), baseUrl = `http://127.0.0.1:${port}`;
  fs.writeFileSync(model, 'fixture model');
  fs.writeFileSync(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (!args.includes('-ng')) { process.stderr.write('GGML_ASSERT(buffer) failed\\n0 ggml_backend_buffer_is_host\\n1 whisper_model_load'); process.exit(134); }
const prefix = args[args.indexOf('-of') + 1];
fs.writeFileSync(prefix + '.json', JSON.stringify({transcription:[{timestamps:{from:'00:00:00.000',to:'00:00:01.200'},text:'本機 CPU 候選文字'}]}));
`);
  fs.chmodSync(cli, 0o755);
  const serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(port), MEETROOM_DATA_DIR: dataDir, FLOWMEET_WHISPER_CLI: cli, FLOWMEET_WHISPER_MODEL: model, FLOWMEET_WHISPER_BACKEND: 'auto' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  serverProcess.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (serverProcess.exitCode === null) { serverProcess.kill(); await new Promise(resolve => serverProcess.once('exit', resolve)); }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (serverProcess.exitCode !== null) throw new Error(`Server exited before startup: ${stderr}`);
    try { if ((await fetch(`${baseUrl}/api/bootstrap`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, `Server did not start: ${stderr}`);

  const recordingId = 'issue-39-fallback-recording';
  const savedAudio = await fetch(`${baseUrl}/api/meetings/meet_weekly/audio`, {
    method: 'POST', headers: { 'content-type': 'audio/webm', 'x-recording-id': recordingId, 'x-recording-duration-ms': '1200' }, body: Buffer.from('local fixture audio'),
  });
  assert.equal(savedAudio.status, 201);
  const response = await fetch(`${baseUrl}/api/meetings/meet_weekly/recordings/${recordingId}/transcribe`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ language: 'zh', terms: ['Flowmeet'] }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.backend, 'cpu-fallback');
  assert.equal(result.segments[0].text, '本機 CPU 候選文字');
  assert.equal(result.segments[0].timestampMs, 0);
});
