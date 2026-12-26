const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { DatabaseSync } = require('node:sqlite');

let serverProcess;
let baseUrl;
let dataDir;

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

before(async () => {
  const port = await freePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-ci-'));
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(port), MEETROOM_DATA_DIR: dataDir },
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  let stderr = '';
  serverProcess.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (serverProcess.exitCode !== null) throw new Error(`Server exited before startup: ${stderr}`);
    try {
      const response = await fetch(`${baseUrl}/api/bootstrap`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  serverProcess.kill();
  throw new Error(`Server did not start in time: ${stderr}`);
});

after(async () => {
  if (serverProcess && serverProcess.exitCode === null) {
    serverProcess.kill();
    await new Promise((resolve) => serverProcess.once('exit', resolve));
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('serves the app shell', async () => {
  const response = await fetch(baseUrl);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/html/);
  const html = await response.text();
  assert.match(html, /會流/);
  assert.match(html, /transcription-rerun-window\.js/);
  assert.ok(html.indexOf('transcription-rerun-window.js') < html.indexOf('app.js'));
});

test('reports macOS speech capabilities without claiming an unavailable native bridge', async () => {
  const response = await fetch(`${baseUrl}/api/speech/capabilities`);
  assert.equal(response.status, 200);
  const { speech } = await response.json();
  assert.ok(['macOS', 'unsupported'].includes(speech.platform));
  assert.equal(typeof speech.architecture, 'string');
  assert.equal(speech.offlineRecognition, false);
  assert.deepEqual(speech.supportedLocales, []);
  assert.equal(speech.engines.speechAnalyzer.available, false);
  assert.equal(speech.engines.whisperNative.available, false);
  assert.equal(speech.engines.whisperNative.liveStreaming.available, false);
  assert.equal(speech.engines.whisperNative.liveStreaming.reason, 'native_live_helper_or_model_missing');
});

test('native live session endpoints bind local Host, Origin and startup token', async () => {
  const tokenResponse = await fetch(`${baseUrl}/api/live/token`);
  assert.equal(tokenResponse.status, 200);
  const { token } = await tokenResponse.json();
  assert.equal(typeof token, 'string');
  const bootstrapResponse = await fetch(`${baseUrl}/api/bootstrap`);
  const { projects } = await bootstrapResponse.json();
  const meetingResponse = await fetch(`${baseUrl}/api/meetings`, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ projectId:projects[0].id, title:'Live bridge security test' }) });
  const { meeting } = await meetingResponse.json();
  await fetch(`${baseUrl}/api/meetings/${meeting.id}`, { method:'PATCH', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ status:'live' }) });
  const payload = JSON.stringify({ sessionId:'unauthorized-live', meetingId:meeting.id, recordingId:'recording-live' });
  const crossOriginToken = await fetch(`${baseUrl}/api/live/token`, { headers:{ origin:'http://example.test' } });
  assert.equal(crossOriginToken.status, 403);
  const missingOrigin = await fetch(`${baseUrl}/api/live/sessions`, { method:'POST', headers:{ 'content-type':'application/json', 'x-flowmeet-live-token':token }, body:payload });
  assert.equal(missingOrigin.status, 403);
  const wrongToken = await fetch(`${baseUrl}/api/live/sessions`, { method:'POST', headers:{ origin:baseUrl, 'content-type':'application/json', 'x-flowmeet-live-token':'wrong' }, body:payload });
  assert.equal(wrongToken.status, 403);
  const missingModel = await fetch(`${baseUrl}/api/live/sessions`, { method:'POST', headers:{ origin:baseUrl, 'content-type':'application/json', 'x-flowmeet-live-token':token }, body:payload });
  assert.equal(missingModel.status, 503);
  assert.equal((await missingModel.json()).error.code, 'engine_unavailable');
});

test('local app rejects unexpected Host and cross-origin mutation requests', async () => {
  const target = new URL(baseUrl);
  const wrongHost = await new Promise((resolve, reject) => {
    const request = http.get({ hostname: target.hostname, port: Number(target.port), path: '/api/bootstrap', headers: { host: 'example.test' } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    request.on('error', reject);
  });
  assert.equal(wrongHost.status, 403);
  assert.equal(wrongHost.body.error.code, 'invalid_local_host');

  const wrongOrigin = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { origin: 'http://example.test', 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Cross origin project' }),
  });
  assert.equal(wrongOrigin.status, 403);
  assert.equal((await wrongOrigin.json()).error.code, 'invalid_local_origin');
});

test('legacy meeting audio URL serves its stored audio file', async () => {
  const audioDir = path.join(dataDir, 'audio');
  fs.mkdirSync(audioDir, { recursive: true });
  fs.writeFileSync(path.join(audioDir, 'legacy-meeting.webm'), Buffer.from('legacy meeting recording'));
  const db = new DatabaseSync(path.join(dataDir, 'app.sqlite'));
  db.prepare('UPDATE meetings SET audio_path=?,audio_type=?,audio_bytes=? WHERE id=?')
    .run(path.join('audio', 'legacy-meeting.webm'), 'audio/webm', 24, 'meet_weekly');
  db.close();

  const response = await fetch(`${baseUrl}/api/meetings/meet_weekly/audio`);
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from('legacy meeting recording'));
});

test('completed meetings cannot be reopened, finished again, or have transcripts edited', async () => {
  const { projects } = await (await fetch(`${baseUrl}/api/bootstrap`)).json();
  const created = await fetch(`${baseUrl}/api/meetings`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: projects[0].id, title: 'Completed meeting guard test' }),
  });
  const { meeting } = await created.json();
  const createdSegment = await fetch(`${baseUrl}/api/meetings/${meeting.id}/segments`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Transcript before completion' }),
  });
  const { segment } = await createdSegment.json();
  const complete = await fetch(`${baseUrl}/api/meetings/${meeting.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'completed' }),
  });
  assert.equal(complete.status, 200);

  const reopen = await fetch(`${baseUrl}/api/meetings/${meeting.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'review' }),
  });
  assert.equal(reopen.status, 409);
  const finish = await fetch(`${baseUrl}/api/meetings/${meeting.id}/finish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(finish.status, 409);
  const edit = await fetch(`${baseUrl}/api/segments/${segment.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'unexpected edit' }),
  });
  assert.equal(edit.status, 409);
});

test('preserves transcript text revisions when a segment is corrected', async () => {
  const create = await fetch(`${baseUrl}/api/meetings/meet_weekly/segments`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ timestampMs: 12345, speaker: '發言者甲', text: '原始辨識文字', transcriptionSource: 'local-whisper', recordingId: 'revision-recording' }),
  });
  assert.equal(create.status, 201);
  const { segment } = await create.json();

  const update = await fetch(`${baseUrl}/api/segments/${segment.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '校訂後文字', speaker: '發言者乙' }),
  });
  assert.equal(update.status, 200);
  const { segment: corrected } = await update.json();
  assert.equal(corrected.text, '校訂後文字');
  assert.equal(corrected.speaker, '發言者乙');
  assert.deepEqual(corrected.revisions.map(({ text, speaker }) => ({ text, speaker })), [{ text: '原始辨識文字', speaker: '發言者甲' }]);
  assert.equal(corrected.timestampMs, 12345);
  assert.equal(corrected.recordingId, 'revision-recording');
  assert.equal(corrected.transcriptionSource, 'local-whisper');
});

test('stores a transcript rerun as a review candidate without changing saved transcript or recording', async () => {
  const recordingId = 'candidate-source-recording';
  const audioResponse = await fetch(`${baseUrl}/api/meetings/meet_weekly/audio`, {
    method: 'POST', headers: { 'content-type': 'audio/webm', 'x-recording-id': recordingId, 'x-recording-duration-ms': '4000' },
    body: Buffer.from('original-audio'),
  });
  assert.equal(audioResponse.status, 201);
  const originalResponse = await fetch(`${baseUrl}/api/meetings/meet_weekly/segments`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ timestampMs: 1250, speaker: '發言者甲', text: '目前保留的逐字稿', transcriptionSource: 'local-whisper', recordingId }),
  });
  assert.equal(originalResponse.status, 201);
  const { segment: original } = await originalResponse.json();

  const response = await fetch(`${baseUrl}/api/meetings/meet_weekly/transcription-candidates`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recordingId, sourceSegmentId: original.id, segments: [{ timestampMs: 1300, speaker: '未標記', text: '重新辨識候選文字' }] }),
  });
  assert.equal(response.status, 201);
  const { candidate } = await response.json();
  assert.equal(candidate.recordingId, recordingId);
  assert.equal(candidate.sourceSegmentId, original.id);
  assert.equal(candidate.segments[0].text, '重新辨識候選文字');

  const unrelatedRecordingId = 'candidate-unrelated-recording';
  const unrelatedAudioResponse = await fetch(`${baseUrl}/api/meetings/meet_weekly/audio`, {
    method: 'POST', headers: { 'content-type': 'audio/webm', 'x-recording-id': unrelatedRecordingId, 'x-recording-duration-ms': '4000' },
    body: Buffer.from('different-audio'),
  });
  assert.equal(unrelatedAudioResponse.status, 201);
  const unrelatedSegmentResponse = await fetch(`${baseUrl}/api/meetings/meet_weekly/segments`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ timestampMs: 2000, speaker: '未標記', text: '另一段錄音的逐字稿', transcriptionSource: 'local-whisper', recordingId: unrelatedRecordingId }),
  });
  assert.equal(unrelatedSegmentResponse.status, 201);
  const { segment: unrelatedSegment } = await unrelatedSegmentResponse.json();
  const invalidSource = await fetch(`${baseUrl}/api/meetings/meet_weekly/transcription-candidates`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recordingId, sourceSegmentId: unrelatedSegment.id, segments: [{ timestampMs: 1300, text: '不可關聯的候選' }] }),
  });
  assert.equal(invalidSource.status, 400);
  assert.equal((await invalidSource.json()).error.code, 'invalid_candidate_source');

  const adopt = () => fetch(`${baseUrl}/api/meetings/meet_weekly/transcription-candidates/${candidate.id}/adopt`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ segmentIndex: 0 }),
  });
  const adoptedResponse = await adopt();
  assert.equal(adoptedResponse.status, 201);
  const { segment: adopted } = await adoptedResponse.json();
  assert.equal(adopted.text, '重新辨識候選文字');
  assert.equal(adopted.transcriptionSource, 'manual-candidate');
  assert.equal(adopted.recordingId, recordingId);
  const repeatedAdoption = await adopt();
  assert.equal(repeatedAdoption.status, 200);
  assert.equal((await repeatedAdoption.json()).segment.id, adopted.id);

  const details = await (await fetch(`${baseUrl}/api/meetings/meet_weekly`)).json();
  assert.equal(details.meeting.segments.find((item) => item.id === original.id).text, '目前保留的逐字稿');
  assert.equal(details.meeting.transcriptionCandidates.find((item) => item.id === candidate.id).sourceSegmentId, original.id);
  assert.equal(details.meeting.transcriptionCandidates.at(-1).segments[0].adoptedSegmentId, adopted.id);
  assert.equal(details.meeting.segments.filter((item) => item.recordingId === recordingId && item.text === '重新辨識候選文字').length, 1);
  const unchangedAudio = await fetch(`${baseUrl}${details.meeting.recordings.find((item) => item.id === recordingId).url}`);
  assert.deepEqual(Buffer.from(await unchangedAudio.arrayBuffer()), Buffer.from('original-audio'));
});

test('accepts candidates with more than 500 lines while bounding candidate payload and segment count', async () => {
  const recordingId = 'long-candidate-source-recording';
  const audioResponse = await fetch(`${baseUrl}/api/meetings/meet_weekly/audio`, {
    method: 'POST', headers: { 'content-type': 'audio/webm', 'x-recording-id': recordingId, 'x-recording-duration-ms': '4000000' },
    body: Buffer.from('original-audio'),
  });
  assert.equal(audioResponse.status, 201);
  const segments = Array.from({ length: 501 }, (_, index) => ({ timestampMs: index * 1000, speaker: '未標記', text: `候選片段 ${index + 1}` }));
  const response = await fetch(`${baseUrl}/api/meetings/meet_weekly/transcription-candidates`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recordingId, segments }),
  });
  assert.equal(response.status, 201);
  const { candidate } = await response.json();
  assert.equal(candidate.segments.length, 501);
  assert.equal(candidate.sourceSegmentId, null);
  const tooMany = await fetch(`${baseUrl}/api/meetings/meet_weekly/transcription-candidates`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recordingId, segments: Array.from({ length: 10001 }, (_, index) => ({ timestampMs: index, text: '受限候選' })) }),
  });
  assert.equal(tooMany.status, 400);
  assert.equal((await tooMany.json()).error.code, 'invalid_candidate');
});

test('exposes per-line candidate adoption and labels adopted text without replacement', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(app, /data-action="adopt-transcript-candidate"/);
  assert.match(app, /data-action="rerun-transcript-segment"/);
  assert.match(app, /sourceSegmentId:selectedSegment\?\.id/);
  assert.match(app, /候選文字・人工採用/);
  assert.match(app, /採用會新增一行並保留原片段/);
  assert.match(app, /不代表模型信心判定/);
  assert.match(app, /transcriptionSource:'manual-candidate'/);
});

test('adds candidate and revision schema to an older database without changing existing transcript text', async () => {
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-legacy-transcript-'));
  const port = await freePort();
  let legacyServer;
  try {
    const legacyDb = new DatabaseSync(path.join(legacyDir, 'app.sqlite'));
    legacyDb.exec(`CREATE TABLE transcript_segments (
      id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, timestamp_ms INTEGER NOT NULL DEFAULT 0,
      speaker TEXT NOT NULL DEFAULT '未標記', text TEXT NOT NULL, created_at TEXT NOT NULL
    )`);
    legacyDb.prepare('INSERT INTO transcript_segments (id,meeting_id,timestamp_ms,speaker,text,created_at) VALUES (?,?,?,?,?,?)')
      .run('legacy-segment', 'legacy-meeting', 2500, '舊發言者', '既有逐字稿不可遺失', new Date().toISOString());
    legacyDb.close();

    legacyServer = spawn(process.execPath, ['server.js'], {
      cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: String(port), MEETROOM_DATA_DIR: legacyDir },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    legacyServer.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const url = `http://127.0.0.1:${port}/api/bootstrap`;
    let started = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (legacyServer.exitCode !== null) throw new Error(`Legacy database server failed to start: ${stderr}`);
      try { if ((await fetch(url)).ok) { started = true; break; } } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(started, true, `Legacy database server did not start: ${stderr}`);
    const migrated = new DatabaseSync(path.join(legacyDir, 'app.sqlite'));
    assert.equal(migrated.prepare('SELECT text FROM transcript_segments WHERE id=?').get('legacy-segment').text, '既有逐字稿不可遺失');
    assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='transcript_segment_revisions'").get());
    assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='transcript_candidates'").get());
    assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='transcript_candidate_adoptions'").get());
    migrated.close();
  } finally {
    if (legacyServer && legacyServer.exitCode === null) {
      legacyServer.kill();
      await new Promise((resolve) => legacyServer.once('exit', resolve));
    }
    fs.rmSync(legacyDir, { recursive: true, force: true });
  }
});

test('starts with a usable workspace payload', async () => {
  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(typeof payload.workspace?.id, 'string');
  assert.ok(Array.isArray(payload.projects));
  assert.ok(Array.isArray(payload.meetings));
  assert.ok(Array.isArray(payload.tasks));
});

test('commits uploaded recording chunks into one playable and retry-safe recording', async () => {
  const meetingId = 'meet_weekly';
  const recordingId = 'issue-one-recording';
  const chunks = [Buffer.from('first-audio-chunk'), Buffer.from('second-audio-chunk')];

  for (const [index, chunk] of chunks.entries()) {
    const response = await fetch(`${baseUrl}/api/meetings/${meetingId}/audio-chunks`, {
      method: 'POST',
      headers: {
        'content-type': 'audio/webm',
        'x-audio-chunk-index': String(index),
        'x-recording-offset-ms': '0',
        'x-recording-timestamp-ms': String((index + 1) * 1000),
      },
      body: chunk,
    });
    assert.equal(response.status, 201);
  }

  const commit = () => fetch(`${baseUrl}/api/meetings/${meetingId}/audio-chunks/commit`, {
    method: 'POST',
    headers: {
      'x-recording-id': recordingId,
      'x-recording-offset-ms': '0',
      'x-recording-duration-ms': '2000',
    },
  });
  const firstResponse = await commit();
  assert.equal(firstResponse.status, 201);
  const first = await firstResponse.json();
  assert.equal(first.recording.id, recordingId);

  const audioResponse = await fetch(`${baseUrl}${first.recording.url}`);
  assert.equal(audioResponse.status, 200);
  assert.deepEqual(Buffer.from(await audioResponse.arrayBuffer()), Buffer.concat(chunks));

  const retryResponse = await commit();
  assert.equal(retryResponse.status, 201);
  const retry = await retryResponse.json();
  assert.equal(retry.recording.id, recordingId);
  assert.equal(retry.recording.bytes, Buffer.concat(chunks).length);

  const detailResponse = await fetch(`${baseUrl}/api/meetings/${meetingId}`);
  const detail = await detailResponse.json();
  assert.equal(detail.meeting.recordings.filter((item) => item.id === recordingId).length, 1);
  assert.equal(detail.meeting.audioRecovery.chunks, 0);
});

test('native live sessions reject a recording id owned by a different meeting', async () => {
  const token = (await (await fetch(`${baseUrl}/api/live/token`)).json()).token;
  const bootstrap = await (await fetch(`${baseUrl}/api/bootstrap`)).json();
  const response = await fetch(`${baseUrl}/api/meetings`, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ projectId:bootstrap.projects[0].id, title:'Live recording ownership test' }) });
  const { meeting } = await response.json();
  await fetch(`${baseUrl}/api/meetings/${meeting.id}`, { method:'PATCH', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ status:'live' }) });
  const attempt = await fetch(`${baseUrl}/api/live/sessions`, { method:'POST', headers:{ origin:baseUrl, 'content-type':'application/json', 'x-flowmeet-live-token':token }, body:JSON.stringify({ sessionId:'cross-meeting-live', meetingId:meeting.id, recordingId:'issue-one-recording' }) });
  assert.equal(attempt.status, 409);
  assert.equal((await attempt.json()).error.code, 'recording_meeting_mismatch');
});

test('handles concurrent retries of the same chunk commit idempotently', async () => {
  const meetingId = 'meet_weekly';
  const recordingId = 'issue-one-concurrent-recording';
  const chunkResponse = await fetch(`${baseUrl}/api/meetings/${meetingId}/audio-chunks`, {
    method: 'POST',
    headers: { 'content-type': 'audio/webm', 'x-audio-chunk-index': '0' },
    body: Buffer.from('concurrent-audio-chunk'),
  });
  assert.equal(chunkResponse.status, 201);
  const commit = () => fetch(`${baseUrl}/api/meetings/${meetingId}/audio-chunks/commit`, {
    method: 'POST',
    headers: { 'x-recording-id': recordingId, 'x-recording-duration-ms': '1000' },
  });

  const responses = await Promise.all([commit(), commit()]);
  assert.deepEqual(responses.map((response) => response.status), [201, 201]);
  const details = await (await fetch(`${baseUrl}/api/meetings/${meetingId}`)).json();
  assert.equal(details.meeting.recordings.filter((item) => item.id === recordingId).length, 1);
  assert.equal(details.meeting.audioRecovery.chunks, 0);
});

test('returns a 413 response for an oversized audio request', async () => {
  const status = await new Promise((resolve, reject) => {
    const request = http.request(`${baseUrl}/api/meetings/meet_weekly/audio`, {
      method: 'POST',
      headers: { 'content-type': 'audio/webm', 'content-length': String(100 * 1024 * 1024 + 1) },
    }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    request.once('error', reject);
    request.end();
  });
  assert.equal(status, 413);
});

test('preserves partial chunk records when a source chunk is missing', async () => {
  const meetingId = 'meet_weekly';
  const recordingId = 'issue-one-missing-chunk';
  const uploadResponse = await fetch(`${baseUrl}/api/meetings/${meetingId}/audio-chunks`, {
    method: 'POST',
    headers: {
      'content-type': 'audio/webm',
      'x-audio-chunk-index': '0',
      'x-recording-offset-ms': '0',
      'x-recording-timestamp-ms': '1000',
    },
    body: Buffer.from('recover-me-later'),
  });
  assert.equal(uploadResponse.status, 201);

  const database = new DatabaseSync(path.join(dataDir, 'app.sqlite'));
  const chunk = database.prepare('SELECT file_path FROM recording_chunks WHERE meeting_id=? AND chunk_index=0').get(meetingId);
  database.close();
  fs.unlinkSync(path.join(dataDir, chunk.file_path));

  const commitResponse = await fetch(`${baseUrl}/api/meetings/${meetingId}/audio-chunks/commit`, {
    method: 'POST',
    headers: { 'x-recording-id': recordingId },
  });
  assert.equal(commitResponse.status, 409);
  assert.equal((await commitResponse.json()).error.code, 'recording_chunk_missing');

  const checkDatabase = new DatabaseSync(path.join(dataDir, 'app.sqlite'));
  assert.equal(checkDatabase.prepare('SELECT COUNT(*) AS n FROM recording_chunks WHERE meeting_id=?').get(meetingId).n, 1);
  assert.equal(checkDatabase.prepare('SELECT COUNT(*) AS n FROM pending_recordings').get().n, 0);
  checkDatabase.close();
});

test('reconciles an orphaned pending recording after a service restart', async () => {
  const relativePath = path.join('audio', 'issue-one-orphan.webm');
  const orphanPath = path.join(dataDir, relativePath);
  fs.writeFileSync(orphanPath, 'incomplete-audio');
  const database = new DatabaseSync(path.join(dataDir, 'app.sqlite'));
  database.exec(`CREATE TABLE IF NOT EXISTS pending_recordings (
    file_path TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  )`);
  database.prepare('INSERT OR REPLACE INTO pending_recordings (file_path,created_at) VALUES (?,?)').run(relativePath, new Date().toISOString());
  database.close();

  await new Promise((resolve) => {
    if (serverProcess.exitCode !== null) return resolve();
    serverProcess.once('exit', resolve);
    serverProcess.kill('SIGTERM');
  });
  const port = Number(new URL(baseUrl).port);
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(port), MEETROOM_DATA_DIR: dataDir },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  serverProcess.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  let ready = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (serverProcess.exitCode !== null) throw new Error(`Server failed to restart: ${stderr}`);
    try {
      const response = await fetch(`${baseUrl}/api/bootstrap`);
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, `Server did not restart in time: ${stderr}`);
  assert.equal(fs.existsSync(orphanPath), false);
  const checkDatabase = new DatabaseSync(path.join(dataDir, 'app.sqlite'));
  assert.equal(checkDatabase.prepare('SELECT COUNT(*) AS n FROM pending_recordings WHERE file_path=?').get(relativePath).n, 0);
  checkDatabase.close();
});

test('native transcription only accepts a recording owned by the requested meeting', async () => {
  const response = await fetch(`${baseUrl}/api/meetings/meet_weekly/recordings/missing-recording/transcribe`, { method: 'POST' });
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.error.code, 'not_found');
});

test('native transcription requires an owned recording and reports unavailable engine', async () => {
  const owned = await fetch(`${baseUrl}/api/meetings/meet_weekly/recordings/issue-one-recording/transcribe`, { method: 'POST' });
  assert.equal(owned.status, 503);
  assert.equal((await owned.json()).error.code, 'engine_unavailable');

  const bootstrap = await (await fetch(`${baseUrl}/api/bootstrap`)).json();
  const otherMeeting = bootstrap.meetings.find(item => item.id !== 'meet_weekly');
  assert.ok(otherMeeting);
  const crossMeeting = await fetch(`${baseUrl}/api/meetings/${otherMeeting.id}/recordings/issue-one-recording/transcribe`, { method: 'POST' });
  assert.equal(crossMeeting.status, 404);
  assert.equal((await crossMeeting.json()).error.code, 'not_found');
});
