const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { finished } = require('node:stream/promises');
const { createWriteStream } = require('node:fs');
const { randomUUID, randomBytes, timingSafeEqual } = require('node:crypto');
const { db, dataDir, now } = require('./db');
const { macSpeechCapabilities } = require('./lib/macos-speech-capabilities');
const { createWhisperNativeAdapter } = require('./lib/whisper-native');
const { createLiveWhisperSessionManager } = require('./lib/live-whisper-session-manager');
const { createLiveEventSubscriber } = require('./lib/live-whisper-event-stream');
const { buildLivePrompt } = require('./lib/live-whisper-prompt');
const { isLoopbackHost, sameOriginRequest, hasSessionToken } = require('./lib/live-whisper-security');
const { ensureWhisperModel, MODEL_FILE } = require('./lib/whisper-model-installer');
const whisperNative = createWhisperNativeAdapter();
const liveWhisper = createLiveWhisperSessionManager();
const liveSessionToken = randomBytes(32).toString('hex');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);
const COMPANION_LOCAL_TOKEN = process.env.FLOWMEET_LOCAL_TOKEN || '';
if (COMPANION_LOCAL_TOKEN && !/^[a-f0-9]{64}$/.test(COMPANION_LOCAL_TOKEN)) {
  throw new Error('FLOWMEET_LOCAL_TOKEN must be 32 random bytes encoded as lowercase hex.');
}
const JSON_LIMIT = 1024 * 1024;
const CANDIDATE_JSON_LIMIT = 10 * 1024 * 1024;
const TRANSCRIPT_CANDIDATE_SEGMENT_LIMIT = 10_000;
const AUDIO_LIMIT = 100 * 1024 * 1024;
const AUDIO_CHUNK_LIMIT = 8 * 1024 * 1024;
const LIVE_EVENT_QUEUE_LIMIT = 512 * 1024;
let companionBootstrapUsed = false;
let companionBootstrapExchangePending = false;
let companionSessionToken = '';

class HttpError extends Error {
  constructor(status, message, code = 'request_error') { super(message); this.status = status; this.code = code; }
}
const fail = (status, message, code) => { throw new HttpError(status, message, code); };
const id = () => randomUUID();
const trim = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const optionalText = (value, max = 160) => trim(value, max) || null;
const parseJSON = (value, fallback = []) => { try { return JSON.parse(value); } catch { return fallback; } };
const boolString = (value) => value;

function secretMatches(candidate, expected) {
  if (typeof candidate !== 'string' || !expected) return false;
  const actual = Buffer.from(candidate);
  const secret = Buffer.from(expected);
  return actual.length === secret.length && timingSafeEqual(actual, secret);
}

function companionBootstrapPage(res) {
  const page = `<!doctype html><meta charset="utf-8"><title>Opening Flowmeet</title><p>Opening Flowmeet…</p><script>
    (async () => {
      const token = location.hash.slice(1);
      history.replaceState(null, '', location.pathname);
      if (!/^[a-f0-9]{64}$/.test(token)) { document.body.textContent = 'Flowmeet launch token is missing.'; return; }
      try {
        const response = await fetch('/__local/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
        if (!response.ok) throw new Error('session exchange failed');
        const session = await response.json();
        sessionStorage.setItem('flowmeet.localSessionToken', session.sessionToken);
        location.replace('/');
      } catch { document.body.textContent = 'Could not open the local Flowmeet session. Please relaunch Flowmeet.'; }
    })();
  </script>`;
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(page),
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  });
  res.end(page);
}

function boundPort() {
  const address = server.address();
  return address && typeof address === 'object' ? address.port : PORT;
}

async function companionRequestBlocked(req, res, url) {
  if (!COMPANION_LOCAL_TOKEN) return false;
  const expectedHost = `127.0.0.1:${boundPort()}`;
  const expectedOrigin = `http://${expectedHost}`;
  if (!expectedHost || req.headers.host !== expectedHost) {
    send(res, 403, { error: { code: 'invalid_local_host', message: 'The local service only accepts its bound loopback host.' } });
    return true;
  }
  const origin = req.headers.origin;
  if ((origin && origin !== expectedOrigin)
      || (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || '') && origin !== expectedOrigin)) {
    send(res, 403, { error: { code: 'invalid_local_origin', message: 'The request origin is not the Flowmeet local app.' } });
    return true;
  }

  if ((req.method || 'GET') === 'GET' && url.pathname === '/__local/bootstrap') {
    companionBootstrapPage(res);
    return true;
  }
  if ((req.method || 'GET') === 'POST' && url.pathname === '/__local/session') {
    if (origin !== expectedOrigin || companionBootstrapUsed || companionBootstrapExchangePending) {
      send(res, 403, { error: { code: 'invalid_local_token', message: 'The companion bootstrap token is invalid or already used.' } });
      return true;
    }
    // Reserve the one-time exchange before the first await so concurrent requests cannot both pass.
    companionBootstrapExchangePending = true;
    let body;
    try { body = await readJSON(req, 4096); }
    catch (error) {
      companionBootstrapExchangePending = false;
      if (error instanceof HttpError) send(res, error.status, { error: { code: error.code, message: error.message } });
      else send(res, 400, { error: { code: 'invalid_local_token', message: 'The companion bootstrap token is invalid.' } });
      return true;
    }
    if (!secretMatches(body.token, COMPANION_LOCAL_TOKEN)) {
      companionBootstrapExchangePending = false;
      send(res, 403, { error: { code: 'invalid_local_token', message: 'The companion bootstrap token is invalid.' } });
      return true;
    }
    companionBootstrapUsed = true;
    companionBootstrapExchangePending = false;
    companionSessionToken = randomBytes(32).toString('hex');
    send(res, 200, { sessionToken: companionSessionToken });
    return true;
  }

  // Static app assets are public code; only data and audio API routes need a session.
  if (!url.pathname.startsWith('/api/')) return false;

  const authorization = req.headers.authorization || '';
  const bearer = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const healthCheck = (req.method || 'GET') === 'GET' && url.pathname === '/api/bootstrap';
  if (!secretMatches(bearer, companionSessionToken)
      && !(healthCheck && !companionBootstrapUsed && secretMatches(bearer, COMPANION_LOCAL_TOKEN))) {
    send(res, 401, { error: { code: 'local_auth_required', message: 'A Flowmeet companion session is required.' } });
    return true;
  }
  return false;
}

function send(res, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(body);
}
function success(res, payload, status = 200) { send(res, status, payload); }

function requireLiveHost(req) {
  if (!isLoopbackHost(req.headers.host, boundPort())) fail(403, 'Live speech is available only on the local Flowmeet address.', 'live_host_rejected');
}
function requireLiveRequest(req) {
  if (!sameOriginRequest(req, boundPort())) fail(403, 'Live speech requests must come from this local Flowmeet page.', 'live_origin_rejected');
  if (!hasSessionToken(liveSessionToken, req.headers['x-flowmeet-live-token'])) fail(403, 'Live speech session token is invalid.', 'live_token_rejected');
}
function liveSessionId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,120}$/.test(value)) fail(400, 'Live speech session id is invalid.', 'invalid_live_session');
  return value;
}
async function readBody(req, limit = JSON_LIMIT) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) {
    req.resume();
    fail(413, 'Request body is too large.', 'body_too_large');
  }
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    if (tooLarge) continue;
    size += chunk.length;
    if (size > limit) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  if (tooLarge) fail(413, 'Request body is too large.', 'body_too_large');
  return Buffer.concat(chunks);
}
async function readJSON(req, limit = JSON_LIMIT) {
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  const contentType = String(req.headers['content-type'] || '');
  if (!contentType.includes('application/json')) fail(415, 'Expected application/json.', 'unsupported_media_type');
  try { return JSON.parse(raw.toString('utf8')); }
  catch { fail(400, 'Request body is not valid JSON.', 'invalid_json'); }
}
function routeMatch(url, pattern) { return url.pathname.match(pattern); }
function validDate(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    fail(400, 'Date must use YYYY-MM-DD.', 'invalid_date');
  }
  return value;
}
function validTimestamp(value) {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n) || n < 0 || n > 24 * 60 * 60 * 1000) fail(400, 'Timestamp is out of range.', 'invalid_timestamp');
  return n;
}
function requireText(value, name, max = 500) {
  const result = trim(value, max);
  if (!result) fail(400, `${name} is required.`, 'missing_field');
  return result;
}
function projectById(projectId) {
  const row = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM tasks t WHERE t.project_id=p.id AND t.status!='done') AS open_tasks
    FROM projects p WHERE p.id=?`).get(projectId);
  if (!row) fail(404, 'Project not found.', 'not_found');
  return row;
}
function checkedStoredFile(relativePath, allowedDir) {
  const root = path.resolve(dataDir, allowedDir);
  const file = path.resolve(dataDir, relativePath);
  if (!file.startsWith(`${root}${path.sep}`)) fail(500, 'Stored media path is invalid; project deletion was cancelled.', 'storage_path_invalid');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) fail(500, 'Stored media is not a regular file; project deletion was cancelled.', 'storage_path_invalid');
  } catch (error) {
    if (error.code === 'ENOENT') return file;
    throw error;
  }
  return file;
}
function deleteProject(projectId) {
  const meetings = db.prepare('SELECT id,audio_path FROM meetings WHERE project_id=?').all(projectId);
  const files = [];
  for (const meeting of meetings) {
    if (meeting.audio_path) files.push(checkedStoredFile(meeting.audio_path, 'audio'));
    for (const row of db.prepare('SELECT file_path FROM meeting_recordings WHERE meeting_id=?').all(meeting.id)) files.push(checkedStoredFile(row.file_path, 'audio'));
    for (const row of db.prepare('SELECT file_path FROM recording_chunks WHERE meeting_id=?').all(meeting.id)) files.push(checkedStoredFile(row.file_path, 'audio-partials'));
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const queue = db.prepare('INSERT OR IGNORE INTO file_cleanup_queue (file_path,created_at) VALUES (?,?)');
    for (const file of new Set(files)) queue.run(path.relative(dataDir, file), now());
    db.prepare('DELETE FROM projects WHERE id=?').run(projectId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  drainFileCleanupQueue();
}
function drainFileCleanupQueue() {
  const remove = db.prepare('DELETE FROM file_cleanup_queue WHERE file_path=?');
  for (const row of db.prepare('SELECT file_path FROM file_cleanup_queue').all()) {
    const file = path.resolve(dataDir, row.file_path);
    if (!file.startsWith(`${path.join(dataDir, 'audio')}${path.sep}`) && !file.startsWith(`${path.join(dataDir, 'audio-partials')}${path.sep}`)) continue;
    try { fs.unlinkSync(file); remove.run(row.file_path); }
    catch (error) { if (error.code === 'ENOENT') remove.run(row.file_path); }
  }
}
function reconcilePendingRecordings() {
  const pending = db.prepare('SELECT file_path FROM pending_recordings').all();
  const isReferenced = db.prepare('SELECT 1 FROM meeting_recordings WHERE file_path=?');
  for (const row of pending) {
    const referenced = isReferenced.get(row.file_path);
    const file = path.resolve(dataDir, row.file_path);
    if (!file.startsWith(`${path.join(dataDir, 'audio')}${path.sep}`)) continue;
    if (!referenced) {
      try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') continue; }
      try { fs.unlinkSync(`${file}.tmp`); } catch (error) { if (error.code !== 'ENOENT') continue; }
    }
    db.prepare('DELETE FROM pending_recordings WHERE file_path=?').run(row.file_path);
  }
}
function meetingById(meetingId) {
  const row = db.prepare('SELECT * FROM meetings WHERE id=?').get(meetingId);
  if (!row) fail(404, 'Meeting not found.', 'not_found');
  return row;
}
function mapProject(row) {
  const openTasks = row.open_tasks ?? db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE project_id=? AND status!='done'").get(row.id).n;
  const totalTasks = row.total_tasks ?? db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id=?').get(row.id).n;
  return { id: row.id, name: row.name, description: row.description, status: row.status, openTasks, totalTasks, createdAt: row.created_at, updatedAt: row.updated_at };
}
function mapMeeting(row) {
  const partial = db.prepare('SELECT COUNT(*) AS chunks,COALESCE(SUM(byte_length),0) AS bytes,MIN(content_type) AS content_type FROM recording_chunks WHERE meeting_id=?').get(row.id);
  const recordings = db.prepare('SELECT * FROM meeting_recordings WHERE meeting_id=? ORDER BY offset_ms,id').all(row.id).map((item) => ({ id:item.id, url:`/api/recordings/${item.id}/audio`, type:item.content_type, bytes:item.byte_length, offsetMs:item.offset_ms, durationMs:item.duration_ms, createdAt:item.created_at }));
  if (row.audio_path) recordings.unshift({ id:`legacy-${row.id}`, url:`/api/meetings/${row.id}/audio`, type:row.audio_type, bytes:row.audio_bytes, offsetMs:0, durationMs:0, createdAt:row.created_at });
  return {
    id: row.id, projectId: row.project_id, title: row.title, agenda: row.agenda,
    participants: parseJSON(row.participants_json), status: row.status, startsAt: row.starts_at,
    endsAt: row.ends_at, audio: row.audio_path ? { type: row.audio_type, bytes: row.audio_bytes, url: `/api/meetings/${row.id}/audio` } : null, recordings,
    audioRecovery: { chunks: partial.chunks, bytes: partial.bytes, type: partial.content_type },
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
function mapSegment(row) {
  const revisions = db.prepare('SELECT * FROM transcript_segment_revisions WHERE segment_id=? ORDER BY archived_at,id').all(row.id).map(mapRevision);
  return mapSegmentWithRevisions(row, revisions);
}
function mapRevision(revision) {
  return { id: revision.id, timestampMs: revision.timestamp_ms, speaker: revision.speaker, text: revision.text,
    transcriptionSource: revision.transcription_source || null, recordingId: revision.recording_id || null, archivedAt: revision.archived_at };
}
function mapSegmentWithRevisions(row, revisions) {
  return { id: row.id, meetingId: row.meeting_id, timestampMs: row.timestamp_ms, speaker: row.speaker, text: row.text, transcriptionSource: row.transcription_source || null, recordingId: row.recording_id || null, createdAt: row.created_at, revisions };
}
function mapSegments(rows) {
  if (!rows.length) return [];
  const revisionsBySegment = new Map(rows.map((row) => [row.id, []]));
  for (let index = 0; index < rows.length; index += 500) {
    const batch = rows.slice(index, index + 500), placeholders = batch.map(() => '?').join(',');
    const revisions = db.prepare(`SELECT * FROM transcript_segment_revisions WHERE segment_id IN (${placeholders}) ORDER BY archived_at,id`).all(...batch.map((row) => row.id));
    for (const revision of revisions) revisionsBySegment.get(revision.segment_id)?.push(mapRevision(revision));
  }
  return rows.map((row) => mapSegmentWithRevisions(row, revisionsBySegment.get(row.id)));
}
function mapCapture(row) {
  return { id: row.id, meetingId: row.meeting_id, type: row.type, text: row.text, timestampMs: row.timestamp_ms, speaker: row.speaker, status: row.status, assignee: row.assignee, dueDate: row.due_date, taskId: row.task_id, createdAt: row.created_at, updatedAt: row.updated_at };
}
function mapTask(row) {
  return { id: row.id, projectId: row.project_id, meetingId: row.meeting_id, sourceCaptureId: row.source_capture_id, sourceTimestampMs: row.source_timestamp_ms, title: row.title, description: row.description, assignee: row.assignee, dueDate: row.due_date, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at };
}
function getCapture(captureId) {
  const row = db.prepare('SELECT * FROM captures WHERE id=?').get(captureId);
  if (!row) fail(404, 'Meeting item not found.', 'not_found');
  return row;
}
function getTask(taskId) {
  const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!row) fail(404, 'Task not found.', 'not_found');
  return row;
}

function bootstrap() {
  const workspace = db.prepare('SELECT id,name,created_at FROM workspace LIMIT 1').get();
  const projects = db.prepare(`SELECT p.*,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id=p.id AND t.status!='done') AS open_tasks,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id=p.id) AS total_tasks
    FROM projects p ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,p.updated_at DESC`).all().map(mapProject);
  const meetings = db.prepare('SELECT * FROM meetings ORDER BY starts_at DESC').all().map(mapMeeting);
  const tasks = db.prepare('SELECT * FROM tasks ORDER BY CASE status WHEN \'in_progress\' THEN 0 WHEN \'todo\' THEN 1 ELSE 2 END, due_date IS NULL, due_date, created_at DESC').all().map(mapTask);
  const captures = db.prepare(`SELECT c.* FROM captures c JOIN meetings m ON m.id=c.meeting_id
    ORDER BY CASE c.status WHEN 'pending' THEN 0 ELSE 1 END,m.starts_at DESC,c.timestamp_ms`).all().map(mapCapture);
  return { workspace: { id: workspace.id, name: workspace.name, createdAt: workspace.created_at }, projects, meetings, tasks, captures };
}

function meetingDetail(meetingId) {
  const meeting = mapMeeting(meetingById(meetingId));
  meeting.segments = mapSegments(db.prepare('SELECT * FROM transcript_segments WHERE meeting_id=? ORDER BY timestamp_ms,id').all(meetingId));
  meeting.captures = db.prepare('SELECT * FROM captures WHERE meeting_id=? ORDER BY timestamp_ms,id').all(meetingId).map(mapCapture);
  meeting.transcriptionCandidates = mapTranscriptCandidates(db.prepare('SELECT * FROM transcript_candidates WHERE meeting_id=? ORDER BY created_at,id').all(meetingId));
  return meeting;
}
function mapTranscriptCandidate(row, adoptions = db.prepare('SELECT segment_index,transcript_segment_id FROM transcript_candidate_adoptions WHERE candidate_id=?').all(row.id)) {
  const segments = parseJSON(row.segments_json);
  for (const adoption of adoptions) if (segments[adoption.segment_index]) segments[adoption.segment_index].adoptedSegmentId = adoption.transcript_segment_id;
  return { id: row.id, meetingId: row.meeting_id, recordingId: row.recording_id, sourceSegmentId: row.source_segment_id || null, segments, createdAt: row.created_at };
}
function mapTranscriptCandidates(rows) {
  if (!rows.length) return [];
  const adoptionsByCandidate = new Map(rows.map((row) => [row.id, []]));
  for (let index = 0; index < rows.length; index += 500) {
    const batch = rows.slice(index, index + 500), placeholders = batch.map(() => '?').join(',');
    const adoptions = db.prepare(`SELECT candidate_id,segment_index,transcript_segment_id FROM transcript_candidate_adoptions WHERE candidate_id IN (${placeholders})`).all(...batch.map((row) => row.id));
    for (const adoption of adoptions) adoptionsByCandidate.get(adoption.candidate_id)?.push(adoption);
  }
  return rows.map((row) => mapTranscriptCandidate(row, adoptionsByCandidate.get(row.id)));
}
function clearRecordingChunks(meetingId) {
  const rows = db.prepare('SELECT file_path FROM recording_chunks WHERE meeting_id=?').all(meetingId);
  db.exec('BEGIN IMMEDIATE');
  try {
    const queue = db.prepare('INSERT OR IGNORE INTO file_cleanup_queue (file_path,created_at) VALUES (?,?)');
    for (const row of rows) {
      const file = path.resolve(dataDir, row.file_path);
      if (file.startsWith(`${path.join(dataDir, 'audio-partials')}${path.sep}`)) queue.run(path.relative(dataDir, file), now());
    }
    db.prepare('DELETE FROM recording_chunks WHERE meeting_id=?').run(meetingId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  drainFileCleanupQueue();
}
async function streamChunkFiles(rows, outputPath) {
  const output = createWriteStream(outputPath, { flags: 'wx', mode: 0o600 });
  try {
    for (const row of rows) {
      const file = path.resolve(dataDir, row.file_path);
      if (!file.startsWith(`${path.join(dataDir, 'audio-partials')}${path.sep}`)) fail(500, 'Stored partial audio path is invalid.', 'storage_error');
      let stat;
      try { stat = fs.statSync(file); } catch (error) { if (error.code === 'ENOENT') fail(409, 'A saved recording chunk is missing; remaining chunks were preserved.', 'recording_chunk_missing'); throw error; }
      if (stat.size !== row.byte_length) fail(409, 'A saved recording chunk is incomplete; chunks were preserved.', 'recording_chunk_incomplete');
      for await (const buffer of fs.createReadStream(file)) {
        await new Promise((resolve, reject) => output.write(buffer, (error) => error ? reject(error) : resolve()));
      }
    }
    output.end();
    await finished(output);
  } catch (error) {
    output.destroy();
    await finished(output).catch(() => {});
    try { fs.unlinkSync(outputPath); } catch {}
    throw error;
  }
}
const recordingCommitPromises = new Map();
function saveChunksAsRecording(meetingId, recordingId, offsetMs, durationMs) {
  const key = `${meetingId}:${recordingId}`;
  const inProgress = recordingCommitPromises.get(key);
  if (inProgress) return inProgress;
  const work = saveChunksAsRecordingOnce(meetingId, recordingId, offsetMs, durationMs);
  recordingCommitPromises.set(key, work);
  return work.finally(() => { if (recordingCommitPromises.get(key) === work) recordingCommitPromises.delete(key); });
}
async function saveChunksAsRecordingOnce(meetingId, recordingId, offsetMs, durationMs) {
  const existing = db.prepare('SELECT * FROM meeting_recordings WHERE id=?').get(recordingId);
  if (existing) {
    if (existing.meeting_id !== meetingId) fail(409, 'Recording id is already in use.', 'recording_id_conflict');
    clearRecordingChunks(meetingId);
    return { id:existing.id,url:`/api/recordings/${existing.id}/audio`,type:existing.content_type,bytes:existing.byte_length,offsetMs:existing.offset_ms,durationMs:existing.duration_ms,createdAt:existing.created_at };
  }
  const rows = db.prepare('SELECT * FROM recording_chunks WHERE meeting_id=? ORDER BY chunk_index').all(meetingId);
  if (!rows.length) return null;
  if (rows.some((row, index) => row.chunk_index !== index || row.content_type !== rows[0].content_type)) {
    fail(409, 'Saved recording chunks are incomplete or inconsistent; they were preserved for recovery.', 'recording_chunks_inconsistent');
  }
  const rawType = rows[0].content_type;
  offsetMs = Math.max(0, Number(offsetMs ?? rows[0].session_offset_ms) || 0);
  durationMs = Math.max(0, Number(durationMs) || 0);
  const extensions = { 'audio/webm':'webm', 'audio/ogg':'ogg', 'audio/mp4':'m4a', 'audio/mpeg':'mp3', 'audio/wav':'wav', 'audio/x-wav':'wav', 'application/octet-stream':'bin' };
  const ext = extensions[rawType];
  if (!ext) fail(415, 'Saved partial audio type is not supported.', 'unsupported_audio_type');
  const filename = `${recordingId}.${ext}`;
  const audioPath = path.join(dataDir, 'audio', filename);
  const tempPath = `${audioPath}.tmp`;
  const relativePath = path.join('audio', filename);
  db.prepare('INSERT INTO pending_recordings (file_path,created_at) VALUES (?,?)').run(relativePath, now());
  try { await streamChunkFiles(rows, tempPath); fs.renameSync(tempPath, audioPath); }
  catch (error) { try { fs.unlinkSync(tempPath); } catch {} try { db.prepare('DELETE FROM pending_recordings WHERE file_path=?').run(relativePath); } catch {} throw error; }
  const stamp=now();
  try {
    db.prepare('INSERT INTO meeting_recordings (id,meeting_id,file_path,content_type,byte_length,offset_ms,duration_ms,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(recordingId,meetingId,relativePath,rawType,rows.reduce((sum,row)=>sum+row.byte_length,0),offsetMs,durationMs,stamp);
  } catch (error) { try { fs.unlinkSync(audioPath); db.prepare('DELETE FROM pending_recordings WHERE file_path=?').run(relativePath); } catch {} throw error; }
  try { db.prepare('DELETE FROM pending_recordings WHERE file_path=?').run(relativePath); } catch {}
  db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(stamp,meetingId);
  clearRecordingChunks(meetingId);
  return { id:recordingId,url:`/api/recordings/${recordingId}/audio`,type:rawType,bytes:rows.reduce((sum,row)=>sum+row.byte_length,0),offsetMs,durationMs,createdAt:stamp };
}
async function recoverRecordingChunks(meetingId) {
  const rows = db.prepare('SELECT * FROM recording_chunks WHERE meeting_id=? ORDER BY chunk_index').all(meetingId);
  if (!rows.length) return null;
  const offsetMs = Math.max(0, Number(rows[0].session_offset_ms) || 0);
  const lastTimestamp = rows.reduce((last,row)=>Math.max(last,Number(row.timestamp_ms)||0),offsetMs);
  const previousTimestamp = rows.length > 1 ? Number(rows.at(-2).timestamp_ms) : offsetMs;
  const finalInterval = Number.isFinite(previousTimestamp) && lastTimestamp > previousTimestamp ? lastTimestamp - previousTimestamp : 1000;
  return saveChunksAsRecording(meetingId, id(), offsetMs, Math.max(0,lastTimestamp-offsetMs+Math.min(finalInterval,1500)));
}

function staticFile(req, res, pathname) {
  const decoded = decodeURIComponent(pathname);
  const requestPath = decoded === '/' ? '/index.html' : decoded;
  const file = path.resolve(PUBLIC, `.${requestPath}`);
  if (!file.startsWith(`${PUBLIC}${path.sep}`)) fail(403, 'Forbidden.', 'forbidden');
  let stat;
  try { stat = fs.statSync(file); } catch { return false; }
  if (!stat.isFile()) return false;
  const types = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon', '.webmanifest':'application/manifest+json; charset=utf-8' };
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'content-length': stat.size, 'cache-control': path.basename(file) === 'index.html' ? 'no-cache' : 'public, max-age=3600', 'x-content-type-options':'nosniff', 'referrer-policy':'strict-origin-when-cross-origin' });
  fs.createReadStream(file).pipe(res);
  return true;
}

async function handle(req, res) {
  const expectedHost = `127.0.0.1:${boundPort()}`;
  if (req.headers.host !== expectedHost) {
    send(res, 403, { error: { code: 'invalid_local_host', message: 'The local service only accepts its bound loopback host.' } });
    return;
  }
  const origin = req.headers.origin;
  if (origin && origin !== `http://${expectedHost}`) {
    send(res, 403, { error: { code: 'invalid_local_origin', message: 'The request origin is not the Flowmeet local app.' } });
    return;
  }
  const url = new URL(req.url, `http://${expectedHost}`);
  if (await companionRequestBlocked(req, res, url)) return;
  const method = req.method || 'GET';
  const p = url.pathname;
  if (method === 'GET' && p === '/api/live/token') {
    requireLiveHost(req);
    if (req.headers.origin && !sameOriginRequest(req, boundPort())) fail(403, 'Live speech token requests must come from this local Flowmeet page.', 'live_origin_rejected');
    return success(res, { token: liveSessionToken });
  }
  if (p.startsWith('/api/live/')) requireLiveRequest(req);
  if (method === 'POST' && p === '/api/live/sessions') {
    const body = await readJSON(req);
    const sessionId = liveSessionId(body.sessionId);
    const meetingId = requireText(body.meetingId, 'Meeting', 100);
    const recordingId = liveSessionId(requireText(body.recordingId, 'Recording', 120));
    const baseOffsetMs = Number(body.baseOffsetMs || 0);
    if (!Number.isSafeInteger(baseOffsetMs) || baseOffsetMs < 0) fail(400, 'Live speech time offset is invalid.', 'invalid_live_offset');
    const prompt = buildLivePrompt(body.terms);
    const language = typeof body.language === 'string' ? body.language : 'auto';
    if (!/^(auto|[a-z]{2,3})$/.test(language)) fail(400, 'Live speech language is invalid.', 'invalid_live_language');
    const meeting = meetingById(meetingId);
    if (meeting.status !== 'live') fail(409, 'Live recognition requires an active meeting recording.', 'meeting_not_live');
    const existingRecording = db.prepare('SELECT meeting_id FROM meeting_recordings WHERE id=?').get(recordingId);
    if (existingRecording && existingRecording.meeting_id !== meetingId) fail(409, 'Recording does not belong to this meeting.', 'recording_meeting_mismatch');
    try {
      await liveWhisper.start({ sessionId, language, prompt, baseOffsetMs });
    } catch (error) {
      fail(error.code === 'session_busy' ? 409 : error.code === 'engine_unavailable' ? 503 : 500, error.message || 'Native live speech could not start.', error.code || 'live_start_failed');
    }
    const session = liveWhisper.getSession(sessionId);
    session.meetingId = meetingId; session.recordingId = recordingId;
    return success(res, { sessionId, baseOffsetMs, maxAudioQueueBytes: liveWhisper.limits.maxQueueBytes }, 201);
  }
  let liveMatch = routeMatch(url, /^\/api\/live\/sessions\/([^/]+)\/events$/);
  if (method === 'POST' && liveMatch) {
    const session = liveWhisper.getSession(liveSessionId(decodeURIComponent(liveMatch[1])));
    if (!session) fail(404, 'Live speech session is unavailable.', 'live_session_missing');
    res.writeHead(200, { 'content-type':'text/event-stream; charset=utf-8', 'cache-control':'no-store', connection:'keep-alive', 'x-accel-buffering':'no', 'x-content-type-options':'nosniff' });
    const cleanup = createLiveEventSubscriber(session, res, { maxQueueBytes:LIVE_EVENT_QUEUE_LIMIT });
    req.on('aborted', cleanup);
    return;
  }
  liveMatch = routeMatch(url, /^\/api\/live\/sessions\/([^/]+)\/audio$/);
  if (method === 'POST' && liveMatch) {
    const sessionId = liveSessionId(decodeURIComponent(liveMatch[1]));
    if (!liveWhisper.getSession(sessionId)) fail(404, 'Live speech session is unavailable.', 'live_session_missing');
    if (!String(req.headers['content-type'] || '').startsWith('application/octet-stream')) fail(415, 'Expected raw Float32 PCM.', 'live_audio_media_type');
    const elapsedMs = Number(req.headers['x-flowmeet-elapsed-ms']);
    if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0) fail(400, 'Live speech time is invalid.', 'invalid_live_offset');
    const raw = await readBody(req, 8 + 16000 * 4);
    if (!raw.length || raw.length % 4 !== 0 || raw.length > 16000 * 4) fail(413, 'Live audio frame must contain at most one second of PCM.', 'live_audio_frame_too_large');
    const samples = new Float32Array(raw.length / 4);
    for (let index = 0; index < samples.length; index++) {
      samples[index] = raw.readFloatLE(index * 4);
      if (!Number.isFinite(samples[index])) fail(400, 'Live PCM contains an invalid sample.', 'invalid_live_pcm');
    }
    try { liveWhisper.pushAudio(sessionId, { samples, elapsedMs }); }
    catch (error) { fail(error.code === 'live_queue_overflow' ? 429 : 409, error.message, error.code || 'live_audio_failed'); }
    return success(res, { accepted: true });
  }
  liveMatch = routeMatch(url, /^\/api\/live\/sessions\/([^/]+)\/(stop|cancel)$/);
  if (method === 'POST' && liveMatch) {
    const sessionId = liveSessionId(decodeURIComponent(liveMatch[1]));
    const action = liveMatch[2];
    if (action === 'cancel') {
      const cancelled = liveWhisper.cancel(sessionId);
      return success(res, { cancelled }, cancelled ? 202 : 409);
    }
    try { await liveWhisper.stop(sessionId); return success(res, { complete: true }); }
    catch (error) { fail(504, error.message || 'Native live speech did not finish.', error.code || 'live_stop_failed'); }
  }
  if (method === 'GET' && p === '/api/bootstrap') return success(res, bootstrap());
  if (method === 'GET' && p === '/api/speech/capabilities') {
    const speech = macSpeechCapabilities();
    speech.engines.whisperNative = { ...whisperNative.capabilities(), locales: ['auto'], liveStreaming: liveWhisper.capability() };
    return success(res, { speech });
  }

  if (method === 'POST' && p === '/api/projects') {
    const body = await readJSON(req);
    const name = requireText(body.name, 'Project name', 120);
    const description = trim(body.description, 1000);
    const workspace = db.prepare('SELECT id FROM workspace LIMIT 1').get();
    const stamp = now(), projectId = id();
    db.prepare('INSERT INTO projects (id,workspace_id,name,description,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(projectId, workspace.id, name, description, 'active', stamp, stamp);
    return success(res, { project: mapProject(projectById(projectId)) }, 201);
  }
  let match = routeMatch(url, /^\/api\/projects\/([^/]+)$/);
  if (method === 'PATCH' && match) {
    const projectId = decodeURIComponent(match[1]);
    const old = projectById(projectId), body = await readJSON(req);
    const name = body.name === undefined ? old.name : requireText(body.name, 'Project name', 120);
    const description = body.description === undefined ? old.description : trim(body.description, 1000);
    const status = body.status === undefined ? old.status : body.status;
    if (!['active','paused','completed'].includes(status)) fail(400, 'Project status is invalid.', 'invalid_status');
    db.prepare('UPDATE projects SET name=?,description=?,status=?,updated_at=? WHERE id=?').run(name, description, status, now(), projectId);
    return success(res, { project: mapProject(projectById(projectId)) });
  }
  if (method === 'DELETE' && match) {
    const projectId = decodeURIComponent(match[1]);
    projectById(projectId);
    deleteProject(projectId);
    return success(res, { deleted: true, projectId });
  }

  if (method === 'POST' && p === '/api/meetings') {
    const body = await readJSON(req);
    projectById(requireText(body.projectId, 'Project', 100));
    const title = requireText(body.title, 'Meeting title', 160);
    const agenda = trim(body.agenda, 5000);
    const participants = Array.isArray(body.participants) ? body.participants.map(x => trim(x, 80)).filter(Boolean).slice(0, 50) : [];
    const stamp = now(), meetingId = id();
    db.prepare('INSERT INTO meetings (id,project_id,title,agenda,participants_json,status,starts_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(meetingId, body.projectId, title, agenda, JSON.stringify(participants), 'scheduled', stamp, stamp, stamp);
    return success(res, { meeting: mapMeeting(meetingById(meetingId)) }, 201);
  }
  if (method === 'POST' && p === '/api/tasks') {
    const body = await readJSON(req);
    projectById(requireText(body.projectId, 'Project', 100));
    const title = requireText(body.title, 'Task title', 300);
    const description = trim(body.description, 5000);
    const assignee = optionalText(body.assignee, 120);
    const dueDate = validDate(body.dueDate);
    const taskId = id(), stamp = now();
    db.prepare('INSERT INTO tasks (id,project_id,title,description,assignee,due_date,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(taskId, body.projectId, title, description, assignee, dueDate, 'todo', stamp, stamp);
    return success(res, { task: mapTask(getTask(taskId)) }, 201);
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)$/);
  if (method === 'GET' && match) return success(res, { meeting: meetingDetail(decodeURIComponent(match[1])) });
  if (method === 'PATCH' && match) {
    const meetingId = decodeURIComponent(match[1]), old = meetingById(meetingId), body = await readJSON(req);
    const title = body.title === undefined ? old.title : requireText(body.title, 'Meeting title', 160);
    const status = body.status === undefined ? old.status : body.status;
    if (!['scheduled','live','review','completed'].includes(status)) fail(400, 'Meeting status is invalid.', 'invalid_status');
    if (old.status === 'completed' && status !== 'completed') fail(409, 'Completed meetings cannot be reopened.', 'meeting_completed');
    const endsAt = status === 'completed' ? (old.ends_at || now()) : status === 'live' ? null : old.ends_at;
    db.prepare('UPDATE meetings SET title=?,status=?,ends_at=?,updated_at=? WHERE id=?').run(title, status, endsAt, now(), meetingId);
    return success(res, { meeting: mapMeeting(meetingById(meetingId)) });
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/finish$/);
  if (method === 'POST' && match) {
    const meetingId = decodeURIComponent(match[1]);
    const meeting = meetingById(meetingId);
    if (meeting.status === 'completed') fail(409, 'Completed meetings cannot be finished again.', 'meeting_completed');
    await recoverRecordingChunks(meetingId);
    db.prepare("UPDATE meetings SET status='review',ends_at=?,updated_at=? WHERE id=?").run(now(), now(), meetingId);
    return success(res, { meeting: mapMeeting(meetingById(meetingId)) });
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/segments$/);
  if (method === 'POST' && match) {
    const meetingId = decodeURIComponent(match[1]), meeting = meetingById(meetingId), body = await readJSON(req);
    if (meeting.status === 'completed' && body.transcriptionSource !== 'local-whisper') fail(409, 'Completed meetings cannot be changed.', 'meeting_completed');
    const text = requireText(body.text, 'Transcript text', 20000);
    const speaker = optionalText(body.speaker, 120) || '未標記';
    const timestampMs = validTimestamp(body.timestampMs);
    const transcriptionSource = body.transcriptionSource === 'local-whisper' ? 'local-whisper' : null;
    const recordingId = transcriptionSource ? optionalText(body.recordingId, 120) : null;
    const segmentId = id(), createdAt = now();
    db.prepare('INSERT INTO transcript_segments (id,meeting_id,timestamp_ms,speaker,text,transcription_source,recording_id,created_at) VALUES (?,?,?,?,?,?,?,?)').run(segmentId, meetingId, timestampMs, speaker, text, transcriptionSource, recordingId, createdAt);
    db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(createdAt, meetingId);
    return success(res, { segment: mapSegment(db.prepare('SELECT * FROM transcript_segments WHERE id=?').get(segmentId)) }, 201);
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/recordings\/([^/]+)\/transcribe$/);
  if (method === 'POST' && match) {
    const meetingId = decodeURIComponent(match[1]), recordingId = decodeURIComponent(match[2]);
    meetingById(meetingId);
    const recording = db.prepare('SELECT * FROM meeting_recordings WHERE id=? AND meeting_id=?').get(recordingId, meetingId);
    if (!recording) fail(404, 'Saved recording is unavailable for this meeting.', 'not_found');
    const audioPath = path.resolve(dataDir, recording.file_path);
    if (!audioPath.startsWith(`${path.join(dataDir, 'audio')}${path.sep}`)) fail(500, 'Stored audio path is invalid.', 'storage_error');
    if (!whisperNative.capabilities().available) fail(503, 'Optional native Whisper CLI and model are not configured. Use local Web Whisper or configure the CLI and model.', 'engine_unavailable');
    const body = await readJSON(req), language = body.language === 'zh' || body.language === 'en' ? body.language : 'auto';
    let output;
    const terms = Array.isArray(body.terms) ? body.terms.slice(0, 100) : [];
    try { output = await whisperNative.transcribeFile(audioPath, { language, prompt: terms }); }
    catch (error) { fail(error.code === 'engine_unavailable' ? 503 : 502, error.message, error.code || 'engine_failed'); }
    const createdAt = now(), segments = [];
    const insert = db.prepare('INSERT INTO transcript_segments (id,meeting_id,timestamp_ms,speaker,text,transcription_source,recording_id,created_at) VALUES (?,?,?,?,?,?,?,?)');
    for (const item of output.segments) {
      const timestampMs = validTimestamp(Number(recording.offset_ms) + item.timestampMs);
      const existing = db.prepare('SELECT * FROM transcript_segments WHERE meeting_id=? AND recording_id=? AND transcription_source=? AND timestamp_ms=? AND text=?').get(meetingId, recordingId, 'whisper-native', timestampMs, item.text);
      if (existing) { segments.push(mapSegment(existing)); continue; }
      const segmentId = id();
      insert.run(segmentId, meetingId, timestampMs, '未標記', requireText(item.text, 'Transcript text', 20000), 'whisper-native', recordingId, createdAt);
      segments.push(mapSegment(db.prepare('SELECT * FROM transcript_segments WHERE id=?').get(segmentId)));
    }
    db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(createdAt, meetingId);
    return success(res, { segments, backend: output.backend });
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/recordings\/([^/]+)\/segments\/([^/]+)\/rerun-native$/);
  if (method === 'POST' && match) {
    const meetingId = decodeURIComponent(match[1]), recordingId = decodeURIComponent(match[2]), sourceSegmentId = decodeURIComponent(match[3]);
    meetingById(meetingId);
    const recording = db.prepare('SELECT * FROM meeting_recordings WHERE id=? AND meeting_id=?').get(recordingId, meetingId);
    if (!recording) fail(404, 'Saved recording is unavailable for this meeting.', 'not_found');
    const sourceSegment = db.prepare('SELECT timestamp_ms,recording_id FROM transcript_segments WHERE id=? AND meeting_id=?').get(sourceSegmentId, meetingId);
    if (!sourceSegment || sourceSegment.recording_id !== recordingId) fail(400, 'Selected source segment does not belong to this recording.', 'invalid_candidate_source');
    if (!whisperNative.capabilities().available) fail(503, 'Optional native Whisper CLI and model are not configured.', 'engine_unavailable');
    const body = await readJSON(req, 2 * 1024 * 1024);
    if (typeof body.audioWavBase64 !== 'string' || body.audioWavBase64.length > 1_400_000) fail(400, 'A bounded WAV crop is required.', 'invalid_rerun_audio');
    const audio = Buffer.from(body.audioWavBase64, 'base64');
    if (audio.toString('base64') !== body.audioWavBase64 || audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE'
      || audio.toString('ascii', 12, 16) !== 'fmt ' || audio.readUInt32LE(16) !== 16 || audio.readUInt16LE(20) !== 1
      || audio.readUInt16LE(22) !== 1 || audio.readUInt32LE(24) !== 16000 || audio.readUInt16LE(34) !== 16
      || audio.toString('ascii', 36, 40) !== 'data' || audio.readUInt32LE(40) !== audio.length - 44) {
      fail(400, 'Rerun audio must be a mono 16 kHz PCM WAV crop.', 'invalid_rerun_audio');
    }
    const cropDurationMs = audio.readUInt32LE(40) / 32, cropStartMs = Number(body.cropStartMs);
    const recordingOffsetMs = Number(recording.offset_ms) || 0, targetMs = Number(sourceSegment.timestamp_ms) - recordingOffsetMs;
    const recordingDurationMs = Number(recording.duration_ms) || 0;
    if (!Number.isFinite(cropStartMs) || !Number.isInteger(cropStartMs) || cropStartMs < 0 || cropDurationMs <= 0 || cropDurationMs > 30_000
      || cropStartMs > targetMs || cropStartMs + cropDurationMs <= targetMs
      || cropStartMs + cropDurationMs > recordingDurationMs + 100) {
      fail(400, 'Rerun crop must cover the selected segment and stay within the 30-second recording window.', 'invalid_rerun_window');
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-rerun-'));
    const cropPath = path.join(tempDir, 'segment.wav');
    try {
      fs.writeFileSync(cropPath, audio, { flag: 'wx' });
      const language = body.language === 'zh' || body.language === 'en' ? body.language : 'auto';
      let output;
      try { output = await whisperNative.transcribeFile(cropPath, { language, prompt: Array.isArray(body.terms) ? body.terms.slice(0, 100) : [] }); }
      catch (error) { fail(error.code === 'engine_unavailable' ? 503 : 502, error.message, error.code || 'engine_failed'); }
      const segments = output.segments.map(item => ({
        timestampMs: validTimestamp(recordingOffsetMs + cropStartMs + item.timestampMs),
        speaker: '未標記',
        text: requireText(item.text, 'Candidate transcript text', 20000),
      })).filter(item => item.timestampMs >= recordingOffsetMs + cropStartMs && item.timestampMs <= recordingOffsetMs + cropStartMs + cropDurationMs);
      if (!segments.length) fail(502, 'Native Whisper returned no candidate text within the selected crop.', 'empty_candidate');
      const candidateId = id(), createdAt = now();
      db.prepare('INSERT INTO transcript_candidates (id,meeting_id,recording_id,source_segment_id,segments_json,created_at) VALUES (?,?,?,?,?,?)')
        .run(candidateId, meetingId, recordingId, sourceSegmentId, JSON.stringify(segments), createdAt);
      db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(createdAt, meetingId);
      return success(res, { candidate: mapTranscriptCandidate(db.prepare('SELECT * FROM transcript_candidates WHERE id=?').get(candidateId)), backend: output.backend }, 201);
    } finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/transcription-candidates$/);
  if (method === 'POST' && match) {
    const meetingId = decodeURIComponent(match[1]);
    meetingById(meetingId);
    const body = await readJSON(req, CANDIDATE_JSON_LIMIT), recordingId = requireText(body.recordingId, 'Recording id', 120);
    const recording = db.prepare('SELECT id,offset_ms,duration_ms FROM meeting_recordings WHERE id=? AND meeting_id=?').get(recordingId, meetingId);
    if (!recording) fail(404, 'Source recording not found for this meeting.', 'recording_not_found');
    let sourceSegmentId = null;
    if (body.sourceSegmentId !== undefined && body.sourceSegmentId !== null) {
      sourceSegmentId = requireText(body.sourceSegmentId, 'Source segment id', 120);
      const sourceSegment = db.prepare('SELECT recording_id FROM transcript_segments WHERE id=? AND meeting_id=?').get(sourceSegmentId, meetingId);
      if (!sourceSegment || sourceSegment.recording_id !== recordingId) fail(400, 'Selected source segment does not belong to this recording.', 'invalid_candidate_source');
    }
    if (!Array.isArray(body.segments) || body.segments.length < 1 || body.segments.length > TRANSCRIPT_CANDIDATE_SEGMENT_LIMIT) fail(400, `Candidate must contain between 1 and ${TRANSCRIPT_CANDIDATE_SEGMENT_LIMIT} timed transcript segments.`, 'invalid_candidate');
    const segments = body.segments.map((item) => {
      const timestampMs = validTimestamp(item?.timestampMs);
      const start = Number(recording.offset_ms) || 0, end = start + (Number(recording.duration_ms) || 0);
      if (timestampMs < start || (recording.duration_ms > 0 && timestampMs > end)) fail(400, 'Candidate segment timestamp is outside its source recording.', 'invalid_candidate_timestamp');
      return { timestampMs, speaker: optionalText(item?.speaker, 120) || '未標記', text: requireText(item?.text, 'Candidate transcript text', 20000) };
    });
    const candidateId = id(), createdAt = now();
    db.prepare('INSERT INTO transcript_candidates (id,meeting_id,recording_id,source_segment_id,segments_json,created_at) VALUES (?,?,?,?,?,?)').run(candidateId, meetingId, recordingId, sourceSegmentId, JSON.stringify(segments), createdAt);
    db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(createdAt, meetingId);
    return success(res, { candidate: mapTranscriptCandidate(db.prepare('SELECT * FROM transcript_candidates WHERE id=?').get(candidateId)) }, 201);
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/transcription-candidates\/([^/]+)\/adopt$/);
  if (method === 'POST' && match) {
    const meetingId = decodeURIComponent(match[1]), candidateId = decodeURIComponent(match[2]);
    meetingById(meetingId);
    const candidate = db.prepare('SELECT * FROM transcript_candidates WHERE id=? AND meeting_id=?').get(candidateId, meetingId);
    if (!candidate) fail(404, 'Transcript candidate not found for this meeting.', 'candidate_not_found');
    const body = await readJSON(req), segmentIndex = Number(body.segmentIndex), candidateSegments = parseJSON(candidate.segments_json);
    if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= candidateSegments.length) fail(400, 'Candidate segment index is invalid.', 'invalid_candidate_segment');
    const source = candidateSegments[segmentIndex], segmentId = id(), stamp = now();
    db.exec('BEGIN IMMEDIATE');
    try {
      const existingAdoption = db.prepare('SELECT transcript_segment_id FROM transcript_candidate_adoptions WHERE candidate_id=? AND segment_index=?').get(candidateId, segmentIndex);
      if (existingAdoption) {
        db.exec('COMMIT');
        return success(res, { segment: mapSegment(db.prepare('SELECT * FROM transcript_segments WHERE id=?').get(existingAdoption.transcript_segment_id)) });
      }
      db.prepare("INSERT INTO transcript_segments (id,meeting_id,timestamp_ms,speaker,text,transcription_source,recording_id,created_at) VALUES (?,?,?,?,?,'manual-candidate',?,?)")
        .run(segmentId, meetingId, source.timestampMs, source.speaker || '未標記', source.text, candidate.recording_id, stamp);
      db.prepare('INSERT INTO transcript_candidate_adoptions (id,candidate_id,segment_index,transcript_segment_id,created_at) VALUES (?,?,?,?,?)')
        .run(id(), candidateId, segmentIndex, segmentId, stamp);
      db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(stamp, meetingId);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return success(res, { segment: mapSegment(db.prepare('SELECT * FROM transcript_segments WHERE id=?').get(segmentId)) }, 201);
  }
  match = routeMatch(url, /^\/api\/segments\/([^/]+)$/);
  if (method === 'PATCH' && match) {
    const segmentId = decodeURIComponent(match[1]), old = db.prepare('SELECT * FROM transcript_segments WHERE id=?').get(segmentId);
    if (!old) fail(404, 'Transcript segment not found.', 'not_found');
    if (meetingById(old.meeting_id).status === 'completed') fail(409, 'Completed meetings cannot be changed.', 'meeting_completed');
    const body = await readJSON(req), text = requireText(body.text, 'Transcript text', 20000), speaker = optionalText(body.speaker, 120) || '未標記';
    const stamp = now();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (old.text !== text || old.speaker !== speaker) {
        db.prepare('INSERT INTO transcript_segment_revisions (id,segment_id,timestamp_ms,speaker,text,transcription_source,recording_id,archived_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(id(), segmentId, old.timestamp_ms, old.speaker, old.text, old.transcription_source, old.recording_id, stamp);
        db.prepare('UPDATE transcript_segments SET text=?,speaker=? WHERE id=?').run(text, speaker, segmentId);
        db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(stamp, old.meeting_id);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return success(res, { segment: mapSegment(db.prepare('SELECT * FROM transcript_segments WHERE id=?').get(segmentId)) });
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/captures$/);
  if (method === 'POST' && match) {
    const meetingId = decodeURIComponent(match[1]), meeting = meetingById(meetingId), body = await readJSON(req);
    if (meeting.status === 'completed') fail(409, 'Completed meetings cannot be changed.', 'meeting_completed');
    const type = body.type;
    if (!['decision','action','risk'].includes(type)) fail(400, 'Item type must be decision, action, or risk.', 'invalid_type');
    const text = requireText(body.text, 'Item text', 5000);
    const speaker = optionalText(body.speaker, 120) || '未標記';
    const timestampMs = validTimestamp(body.timestampMs), stamp = now(), captureId = id();
    db.prepare('INSERT INTO captures (id,meeting_id,type,text,timestamp_ms,speaker,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(captureId, meetingId, type, text, timestampMs, speaker, 'pending', stamp, stamp);
    return success(res, { capture: mapCapture(getCapture(captureId)) }, 201);
  }
  match = routeMatch(url, /^\/api\/captures\/([^/]+)$/);
  if (method === 'PATCH' && match) {
    const captureId = decodeURIComponent(match[1]), old = getCapture(captureId), body = await readJSON(req);
    const meeting = meetingById(old.meeting_id), parentProject = projectById(meeting.project_id);
    if (parentProject.status === 'completed' || parentProject.status === 'archived') fail(409, 'Meeting items in archived projects cannot be changed.', 'project_archived');
    const text = body.text === undefined ? old.text : requireText(body.text, 'Item text', 5000);
    const assignee = body.assignee === undefined ? old.assignee : optionalText(body.assignee, 120);
    const dueDate = body.dueDate === undefined ? old.due_date : validDate(body.dueDate);
    const stamp = now();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE captures SET text=?,assignee=?,due_date=?,updated_at=? WHERE id=?').run(text, assignee, dueDate, stamp, captureId);
      if (old.task_id) db.prepare('UPDATE tasks SET title=?,assignee=?,due_date=?,updated_at=? WHERE id=?').run(text, assignee, dueDate, stamp, old.task_id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return success(res, { capture: mapCapture(getCapture(captureId)) });
  }
  match = routeMatch(url, /^\/api\/captures\/([^/]+)\/(confirm|reject)$/);
  if (method === 'POST' && match) {
    const captureId = decodeURIComponent(match[1]), action = match[2], old = getCapture(captureId), body = await readJSON(req);
    if (action === 'reject') {
      if (old.status !== 'pending') fail(409, 'Only pending items can be rejected.', 'capture_not_pending');
      db.prepare("UPDATE captures SET status='rejected',updated_at=? WHERE id=?").run(now(), captureId);
      return success(res, { capture: mapCapture(getCapture(captureId)) });
    }
    if (old.status === 'confirmed') {
      return success(res, { capture: mapCapture(old), task: old.task_id ? mapTask(getTask(old.task_id)) : null });
    }
    if (old.status !== 'pending') fail(409, 'Rejected items cannot be confirmed.', 'capture_not_pending');
    const assignee = body.assignee === undefined ? old.assignee : optionalText(body.assignee, 120);
    const dueDate = body.dueDate === undefined ? old.due_date : validDate(body.dueDate);
    let createdTask = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (old.type === 'action') {
        const meeting = meetingById(old.meeting_id), stamp = now(), taskId = id();
        db.prepare('INSERT INTO tasks (id,project_id,meeting_id,source_capture_id,source_timestamp_ms,title,description,assignee,due_date,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(taskId, meeting.project_id, meeting.id, old.id, old.timestamp_ms, old.text, '', assignee, dueDate, 'todo', stamp, stamp);
        db.prepare('UPDATE captures SET status=\'confirmed\',assignee=?,due_date=?,task_id=?,updated_at=? WHERE id=?').run(assignee, dueDate, taskId, stamp, captureId);
        createdTask = mapTask(getTask(taskId));
      } else {
        db.prepare("UPDATE captures SET status='confirmed',assignee=?,due_date=?,updated_at=? WHERE id=?").run(assignee, dueDate, now(), captureId);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return success(res, { capture: mapCapture(getCapture(captureId)), task: createdTask });
  }

  match = routeMatch(url, /^\/api\/tasks\/([^/]+)$/);
  if (method === 'PATCH' && match) {
    const taskId = decodeURIComponent(match[1]), old = getTask(taskId), body = await readJSON(req);
    const title = body.title === undefined ? old.title : requireText(body.title, 'Task title', 300);
    const assignee = body.assignee === undefined ? old.assignee : optionalText(body.assignee, 120);
    const dueDate = body.dueDate === undefined ? old.due_date : validDate(body.dueDate);
    const status = body.status === undefined ? old.status : body.status;
    if (!['todo','in_progress','done'].includes(status)) fail(400, 'Task status is invalid.', 'invalid_status');
    db.prepare('UPDATE tasks SET title=?,assignee=?,due_date=?,status=?,updated_at=? WHERE id=?').run(title, assignee, dueDate, status, now(), taskId);
    return success(res, { task: mapTask(getTask(taskId)) });
  }

  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/audio-chunks\/commit$/);
  if (match && method === 'POST') {
    const meetingId = decodeURIComponent(match[1]), meeting = meetingById(meetingId);
    if (meeting.status === 'completed') fail(409, 'Completed meetings cannot be changed.', 'meeting_completed');
    const recordingId = String(req.headers['x-recording-id'] || '');
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(recordingId)) fail(400, 'Recording id is invalid.', 'invalid_recording_id');
    const offsetMs = Number(req.headers['x-recording-offset-ms'] || 0);
    const durationMs = Number(req.headers['x-recording-duration-ms'] || 0);
    if (!Number.isSafeInteger(offsetMs) || offsetMs < 0 || !Number.isSafeInteger(durationMs) || durationMs < 0) fail(400, 'Recording timing is invalid.', 'invalid_recording_timing');
    const recording = await saveChunksAsRecording(meetingId, recordingId, offsetMs, durationMs);
    if (!recording) fail(409, 'No saved recording chunks are available.', 'recording_chunks_missing');
    return success(res, { recording }, 201);
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/audio-chunks$/);
  if (match && method === 'POST') {
    const meetingId = decodeURIComponent(match[1]), meeting = meetingById(meetingId);
    if (meeting.status === 'completed') fail(409, 'Completed meetings cannot be changed.', 'meeting_completed');
    const index = Number(req.headers['x-audio-chunk-index']);
    if (!Number.isSafeInteger(index) || index < 0) fail(400, 'A non-negative audio chunk index is required.', 'invalid_chunk_index');
    const rawType = String(req.headers['content-type'] || 'audio/webm').split(';')[0].trim().toLowerCase();
    const allowed = new Set(['audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav','audio/x-wav','application/octet-stream']);
    if (!allowed.has(rawType)) fail(415, 'Audio content type is not supported.', 'unsupported_audio_type');
    const body = await readBody(req, AUDIO_CHUNK_LIMIT);
    if (!body.length) fail(400, 'Audio chunk is empty.', 'empty_audio');
    const count = db.prepare('SELECT COUNT(*) AS n FROM recording_chunks WHERE meeting_id=?').get(meetingId).n;
    if (index > count) fail(409, 'Audio chunks must be uploaded in order.', 'chunk_out_of_order');
    const dir = path.join(dataDir, 'audio-partials');
    const filename = `${meetingId}-${String(index).padStart(8,'0')}.part`;
    const fullPath = path.join(dir, filename), tempPath = `${fullPath}.tmp`;
    fs.writeFileSync(tempPath, body, { flag: 'w', mode: 0o600 });
    fs.renameSync(tempPath, fullPath);
    const relativePath = path.join('audio-partials', filename), stamp = now();
    const sessionOffsetMs=Math.max(0,Number(req.headers['x-recording-offset-ms'])||0),timestampMs=Math.max(0,Number(req.headers['x-recording-timestamp-ms'])||0);
    db.prepare(`INSERT INTO recording_chunks (meeting_id,chunk_index,file_path,byte_length,content_type,session_offset_ms,timestamp_ms,created_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(meeting_id,chunk_index) DO UPDATE SET file_path=excluded.file_path,byte_length=excluded.byte_length,content_type=excluded.content_type,session_offset_ms=excluded.session_offset_ms,timestamp_ms=excluded.timestamp_ms,created_at=excluded.created_at`)
      .run(meetingId, index, relativePath, body.length, rawType, sessionOffsetMs, timestampMs, stamp);
    db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(stamp, meetingId);
    const totals = db.prepare('SELECT COUNT(*) AS chunks,COALESCE(SUM(byte_length),0) AS bytes FROM recording_chunks WHERE meeting_id=?').get(meetingId);
    return success(res, { savedChunks: totals.chunks, savedBytes: totals.bytes }, 201);
  }
  match = routeMatch(url, /^\/api\/meetings\/([^/]+)\/audio$/);
  if (match && method === 'POST') {
    const meetingId = decodeURIComponent(match[1]), meeting = meetingById(meetingId);
    if (meeting.status === 'completed') fail(409, 'Completed meetings cannot be changed.', 'meeting_completed');
    const body = await readBody(req, AUDIO_LIMIT);
    if (!body.length) fail(400, 'Audio body is empty.', 'empty_audio');
    const rawType = String(req.headers['content-type'] || 'audio/webm').split(';')[0].trim().toLowerCase();
    const extensions = { 'audio/webm':'webm', 'audio/ogg':'ogg', 'audio/mp4':'m4a', 'audio/mpeg':'mp3', 'audio/wav':'wav', 'audio/x-wav':'wav', 'application/octet-stream':'bin' };
    if (!extensions[rawType]) fail(415, 'Audio content type is not supported.', 'unsupported_audio_type');
    const ext = extensions[rawType], requestedId=String(req.headers['x-recording-id']||''), recordingId=requestedId||id();
    if(!/^[a-zA-Z0-9-]{1,100}$/.test(recordingId))fail(400,'Recording id is invalid.','invalid_recording_id');
    const existing=db.prepare('SELECT * FROM meeting_recordings WHERE id=?').get(recordingId);
    if(existing){if(existing.meeting_id!==meetingId)fail(409,'Recording id is already in use.','recording_id_conflict');clearRecordingChunks(meetingId);return success(res,{recording:{id:existing.id,url:`/api/recordings/${existing.id}/audio`,type:existing.content_type,bytes:existing.byte_length,offsetMs:existing.offset_ms,durationMs:existing.duration_ms,createdAt:existing.created_at}},200);}
    const filename = `${recordingId}.${ext}`;
    const audioDir = path.join(dataDir, 'audio');
    const relativePath = path.join('audio', filename);
    const audioPath = path.join(audioDir, filename);
    db.prepare('INSERT INTO pending_recordings (file_path,created_at) VALUES (?,?)').run(relativePath, now());
    try { fs.writeFileSync(audioPath, body, { flag: 'wx', mode: 0o600 }); }
    catch (error) { db.prepare('DELETE FROM pending_recordings WHERE file_path=?').run(relativePath); throw error; }
    const offsetMs = Math.max(0, Number(req.headers['x-recording-offset-ms']) || 0);
    const durationMs = Math.max(0, Number(req.headers['x-recording-duration-ms']) || 0);
    const stamp = now();
    try {
      db.prepare('INSERT INTO meeting_recordings (id,meeting_id,file_path,content_type,byte_length,offset_ms,duration_ms,created_at) VALUES (?,?,?,?,?,?,?,?)').run(recordingId, meetingId, relativePath, rawType, body.length, offsetMs, durationMs, stamp);
    } catch (error) { try { fs.unlinkSync(audioPath); db.prepare('DELETE FROM pending_recordings WHERE file_path=?').run(relativePath); } catch {} throw error; }
    try { db.prepare('DELETE FROM pending_recordings WHERE file_path=?').run(relativePath); } catch {}
    db.prepare('UPDATE meetings SET updated_at=? WHERE id=?').run(stamp, meetingId);
    clearRecordingChunks(meetingId);
    return success(res, { recording: { id:recordingId, url:`/api/recordings/${recordingId}/audio`, type:rawType, bytes:body.length, offsetMs, durationMs, createdAt:stamp } }, 201);
  }
  match = routeMatch(url, /^\/api\/recordings\/([^/]+)\/audio$/);
  if (match && method === 'GET') {
    const recording = db.prepare('SELECT * FROM meeting_recordings WHERE id=?').get(decodeURIComponent(match[1]));
    if (!recording) fail(404, 'Saved recording is unavailable.', 'not_found');
    const audioPath = path.resolve(dataDir, recording.file_path);
    if (!audioPath.startsWith(`${path.join(dataDir, 'audio')}${path.sep}`)) fail(500, 'Stored audio path is invalid.', 'storage_error');
    let stat;
    try { stat = fs.statSync(audioPath); } catch { fail(404, 'Saved recording is unavailable.', 'not_found'); }
    res.writeHead(200, { 'content-type':recording.content_type, 'content-length':stat.size, 'cache-control':'private, no-store', 'x-content-type-options':'nosniff', 'content-disposition':'inline' });
    fs.createReadStream(audioPath).pipe(res);
    return;
  }
  const legacyMeetingAudioMatch = routeMatch(url, /^\/api\/meetings\/([^/]+)\/audio$/);
  if (legacyMeetingAudioMatch && method === 'GET') {
    const meetingId = decodeURIComponent(legacyMeetingAudioMatch[1]), meeting = meetingById(meetingId);
    if (!meeting.audio_path) fail(404, 'No saved recording for this meeting.', 'not_found');
    const audioPath = path.resolve(dataDir, meeting.audio_path);
    if (!audioPath.startsWith(`${path.join(dataDir, 'audio')}${path.sep}`)) fail(500, 'Stored audio path is invalid.', 'storage_error');
    let stat;
    try { stat = fs.statSync(audioPath); } catch { fail(404, 'Saved recording is unavailable.', 'not_found'); }
    res.writeHead(200, { 'content-type': meeting.audio_type || 'application/octet-stream', 'content-length': stat.size, 'cache-control': 'private, no-store', 'x-content-type-options':'nosniff', 'content-disposition': 'inline' });
    fs.createReadStream(audioPath).pipe(res);
    return;
  }

  if (p.startsWith('/api/')) return send(res, 404, { error: { code: 'not_found', message: 'API route not found.' } });
  if (method === 'GET' && staticFile(req, res, p)) return;
  return send(res, 404, { error: { code: 'not_found', message: 'Page not found.' } });
}

const server = http.createServer((req, res) => {
  Promise.resolve(handle(req, res)).catch((error) => {
    if (res.headersSent) { res.destroy(error); return; }
    if (error instanceof HttpError) return send(res, error.status, { error: { code: error.code, message: error.message } });
    console.error(`[api-error] ${req.method} ${req.url}:`, error);
    return send(res, 500, { error: { code: 'internal_error', message: 'The request could not be completed.' } });
  });
});

drainFileCleanupQueue();
reconcilePendingRecordings();
let shutdownRequested = false;
const modelInstallAbortController = new AbortController();
let modelInstallPromise = null;
function preparePackagedWhisperModel(approved = process.env.FLOWMEET_MODEL_INSTALL_APPROVED === '1') {
  if (process.env.FLOWMEET_MODEL_INSTALL_ENABLED !== '1') return Promise.resolve();
  if (modelInstallPromise) return modelInstallPromise;
  const modelPath = process.env.FLOWMEET_WHISPER_MODEL;
  modelInstallPromise = (async () => {
    try {
      const result = await ensureWhisperModel({
        modelPath,
        approved,
        signal: modelInstallAbortController.signal,
        onStatus: status => {
          if (status.status === 'downloading') console.log('Flowmeet model: downloading offline speech model (about 60 MB)…');
        },
      });
      if (result.status === 'ready') console.log(`Flowmeet model: ready (${MODEL_FILE}).`);
      else if (result.status === 'needs-download') console.log('Flowmeet model: not installed. Use “Download speech model (~60 MB)” in the Flowmeet menu; recording remains available and no cloud fallback is used.');
      else if (result.status === 'integrity-failed') console.error('Flowmeet model: integrity check failed. Use “Download speech model (~60 MB)” in the Flowmeet menu to replace it after a verified download.');
      else console.error('Flowmeet model: download failed or offline. Check the connection, then use “Download speech model (~60 MB)” in the Flowmeet menu to retry.');
    } catch (error) {
      console.error(`Flowmeet model: setup could not finish (${error.message}). Recording remains available; retry from the Flowmeet menu.`);
    }
  })().finally(() => { modelInstallPromise = null; });
  return modelInstallPromise;
}

function listenOnLoopback() {
  if (shutdownRequested) {
    db.close();
    process.exit(0);
    return;
  }
  server.listen(PORT, '127.0.0.1', () => {
    const address = server.address();
    const boundPort = address && typeof address === 'object' ? address.port : PORT;
    console.log(`Meetroom ready at http://127.0.0.1:${boundPort}`);
  });
}

preparePackagedWhisperModel().finally(listenOnLoopback);
process.on('SIGUSR2', () => { void preparePackagedWhisperModel(true); });
function shutdown() {
  shutdownRequested = true;
  modelInstallAbortController.abort();
  liveWhisper.close();
  if (server.listening) server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => {
    if (!server.listening) {
      db.close();
      process.exit(0);
    }
    process.exit(1);
  }, 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
