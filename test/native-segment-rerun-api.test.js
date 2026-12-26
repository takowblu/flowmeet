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

function wavBase64(durationMs) {
  const sampleCount = Math.round(durationMs * 16);
  const wav = Buffer.alloc(44 + sampleCount * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(sampleCount * 2, 40);
  return wav.toString('base64');
}

test('native selected-segment rerun validates bounded crop, forwards terms, and stores an independent candidate', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-native-segment-rerun-'));
  const model = path.join(dir, 'model.bin'), cli = path.join(dir, 'whisper-cli.js'), argsLog = path.join(dir, 'args.json');
  const dataDir = path.join(dir, 'data'), port = await freePort(), baseUrl = `http://127.0.0.1:${port}`;
  fs.writeFileSync(model, 'fixture model');
  const script = `#!/usr/bin/env node
const fs=require('node:fs');const args=process.argv.slice(2);fs.writeFileSync(${JSON.stringify(argsLog)},JSON.stringify(args));const prefix=args[args.indexOf('-of')+1];fs.writeFileSync(prefix+'.json',JSON.stringify({transcription:[{timestamps:{from:'00:00:02.000',to:'00:00:03.000'},text:'原生候選文字'}]}));
`;
  fs.writeFileSync(cli, script);
  fs.chmodSync(cli, 0o755);
  const serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(port), MEETROOM_DATA_DIR: dataDir, FLOWMEET_WHISPER_CLI: cli, FLOWMEET_WHISPER_MODEL: model },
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

  const recordingId = 'native-rerun-recording';
  const audioResponse = await fetch(`${baseUrl}/api/meetings/meet_weekly/audio`, {
    method: 'POST', headers: { 'content-type': 'audio/webm', 'x-recording-id': recordingId, 'x-recording-offset-ms': '2000', 'x-recording-duration-ms': '60000' }, body: Buffer.from('unchanged saved audio'),
  });
  assert.equal(audioResponse.status, 201);
  const originalResponse = await fetch(`${baseUrl}/api/meetings/meet_weekly/segments`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ timestampMs: 12000, speaker: '主持人', text: '保留原始片段', transcriptionSource: 'local-whisper', recordingId }),
  });
  const { segment: original } = await originalResponse.json();
  const unrelatedRecordingId = 'native-rerun-other-recording';
  await fetch(`${baseUrl}/api/meetings/meet_weekly/audio`, {
    method: 'POST', headers: { 'content-type': 'audio/webm', 'x-recording-id': unrelatedRecordingId, 'x-recording-duration-ms': '60000' }, body: Buffer.from('other audio'),
  });
  const unrelatedSegmentResponse = await fetch(`${baseUrl}/api/meetings/meet_weekly/segments`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ timestampMs: 12000, text: '其他錄音片段', transcriptionSource: 'local-whisper', recordingId: unrelatedRecordingId }),
  });
  const { segment: unrelatedSegment } = await unrelatedSegmentResponse.json();
  const rerunUrl = `${baseUrl}/api/meetings/meet_weekly/recordings/${recordingId}/segments/${original.id}/rerun-native`;
  const request = (cropStartMs, durationMs) => fetch(rerunUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cropStartMs, audioWavBase64: wavBase64(durationMs), language: 'zh', terms: ['Flowmeet', '專案代號'] }),
  });

  const tooLong = await request(0, 30050);
  assert.equal(tooLong.status, 400);
  assert.equal((await tooLong.json()).error.code, 'invalid_rerun_window');
  const missesSegment = await request(0, 9000);
  assert.equal(missesSegment.status, 400);
  assert.equal((await missesSegment.json()).error.code, 'invalid_rerun_window');
  const wrongSource = await fetch(`${baseUrl}/api/meetings/meet_weekly/recordings/${recordingId}/segments/${unrelatedSegment.id}/rerun-native`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cropStartMs: 5000, audioWavBase64: wavBase64(13000), terms: [] }),
  });
  assert.equal(wrongSource.status, 400);
  assert.equal((await wrongSource.json()).error.code, 'invalid_candidate_source');

  const response = await request(5000, 13000);
  assert.equal(response.status, 201, stderr);
  const { candidate, backend } = await response.json();
  assert.equal(backend, 'default');
  assert.equal(candidate.recordingId, recordingId);
  assert.equal(candidate.sourceSegmentId, original.id);
  assert.equal(candidate.segments[0].timestampMs, 9000);
  assert.equal(candidate.segments[0].text, '原生候選文字');
  const args = JSON.parse(fs.readFileSync(argsLog, 'utf8'));
  assert.equal(args[args.indexOf('--prompt') + 1], 'Flowmeet, 專案代號');
  assert.ok(args.includes('-f'));

  const details = await (await fetch(`${baseUrl}/api/meetings/meet_weekly`)).json();
  assert.equal(details.meeting.segments.find(item => item.id === original.id).text, '保留原始片段');
  assert.equal(details.meeting.transcriptionCandidates.find(item => item.id === candidate.id).sourceSegmentId, original.id);
  const savedAudio = await fetch(`${baseUrl}${details.meeting.recordings.find(item => item.id === recordingId).url}`);
  assert.deepEqual(Buffer.from(await savedAudio.arrayBuffer()), Buffer.from('unchanged saved audio'));
});

test('selected segment rerun prefers native candidate route and retains browser worker fallback', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(app, /selectedSegment&&state\.nativeWhisperAvailable&&!pagesMode/);
  assert.match(app, /rerunSelectedSegmentNative\(meetingId,recordings\[0\],selectedSegment\)/);
  assert.match(app, /\/rerun-native/);
  assert.match(app, /new Worker\('\.\/transcription-worker\.js/);
  assert.match(app, /catch\(error\)\{nativeRerunError=error\.message/);
});
