const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = path.resolve(process.env.MEETROOM_DATA_DIR || path.join(__dirname, 'data'));
fs.mkdirSync(path.join(dataDir, 'audio'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'audio-partials'), { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'app.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS workspace (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspace(id),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','completed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS projects_workspace_idx ON projects(workspace_id, status);

  CREATE TABLE IF NOT EXISTS meetings (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    agenda TEXT NOT NULL DEFAULT '',
    participants_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','live','review','completed')),
    starts_at TEXT NOT NULL,
    ends_at TEXT,
    audio_path TEXT,
    audio_type TEXT,
    audio_bytes INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS meetings_project_idx ON meetings(project_id, starts_at DESC);

  CREATE TABLE IF NOT EXISTS meeting_recordings (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    content_type TEXT NOT NULL,
    byte_length INTEGER NOT NULL CHECK (byte_length > 0),
    offset_ms INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS meeting_recordings_idx ON meeting_recordings(meeting_id, created_at);

  CREATE TABLE IF NOT EXISTS recording_chunks (
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
    file_path TEXT NOT NULL,
    byte_length INTEGER NOT NULL CHECK (byte_length > 0),
    content_type TEXT NOT NULL,
    session_offset_ms INTEGER NOT NULL DEFAULT 0,
    timestamp_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (meeting_id, chunk_index)
  );
  CREATE INDEX IF NOT EXISTS recording_chunks_meeting_idx ON recording_chunks(meeting_id, chunk_index);

  CREATE TABLE IF NOT EXISTS transcript_segments (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    timestamp_ms INTEGER NOT NULL DEFAULT 0,
    speaker TEXT NOT NULL DEFAULT '未標記',
    text TEXT NOT NULL,
    transcription_source TEXT,
    recording_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS segments_meeting_time_idx ON transcript_segments(meeting_id, timestamp_ms);

  CREATE TABLE IF NOT EXISTS transcript_segment_revisions (
    id TEXT PRIMARY KEY,
    segment_id TEXT NOT NULL REFERENCES transcript_segments(id) ON DELETE CASCADE,
    timestamp_ms INTEGER NOT NULL DEFAULT 0,
    speaker TEXT NOT NULL DEFAULT '未標記',
    text TEXT NOT NULL,
    transcription_source TEXT,
    recording_id TEXT,
    archived_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS transcript_segment_revisions_idx ON transcript_segment_revisions(segment_id, archived_at, id);

  CREATE TABLE IF NOT EXISTS transcript_candidates (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    recording_id TEXT NOT NULL REFERENCES meeting_recordings(id) ON DELETE CASCADE,
    source_segment_id TEXT REFERENCES transcript_segments(id) ON DELETE SET NULL,
    segments_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS transcript_candidates_meeting_idx ON transcript_candidates(meeting_id, created_at, id);

  CREATE TABLE IF NOT EXISTS transcript_candidate_adoptions (
    id TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL REFERENCES transcript_candidates(id) ON DELETE CASCADE,
    segment_index INTEGER NOT NULL CHECK (segment_index >= 0),
    transcript_segment_id TEXT NOT NULL REFERENCES transcript_segments(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    UNIQUE(candidate_id, segment_index),
    UNIQUE(transcript_segment_id)
  );
  CREATE INDEX IF NOT EXISTS transcript_candidate_adoptions_candidate_idx ON transcript_candidate_adoptions(candidate_id, segment_index);

  CREATE TABLE IF NOT EXISTS captures (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('decision','action','risk')),
    text TEXT NOT NULL,
    timestamp_ms INTEGER NOT NULL DEFAULT 0,
    speaker TEXT NOT NULL DEFAULT '未標記',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
    assignee TEXT,
    due_date TEXT,
    task_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS captures_meeting_idx ON captures(meeting_id, status);

  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
    source_capture_id TEXT UNIQUE REFERENCES captures(id) ON DELETE SET NULL,
    source_timestamp_ms INTEGER,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    assignee TEXT,
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS tasks_project_status_idx ON tasks(project_id, status, due_date);
  CREATE INDEX IF NOT EXISTS tasks_meeting_idx ON tasks(meeting_id);

  CREATE TABLE IF NOT EXISTS file_cleanup_queue (
    file_path TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pending_recordings (
    file_path TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );
`);

const chunkColumns = new Set(db.prepare('PRAGMA table_info(recording_chunks)').all().map((column) => column.name));
if (!chunkColumns.has('session_offset_ms')) db.exec('ALTER TABLE recording_chunks ADD COLUMN session_offset_ms INTEGER NOT NULL DEFAULT 0');
if (!chunkColumns.has('timestamp_ms')) db.exec('ALTER TABLE recording_chunks ADD COLUMN timestamp_ms INTEGER NOT NULL DEFAULT 0');
const segmentColumns = new Set(db.prepare('PRAGMA table_info(transcript_segments)').all().map((column) => column.name));
if (!segmentColumns.has('transcription_source')) db.exec('ALTER TABLE transcript_segments ADD COLUMN transcription_source TEXT');
if (!segmentColumns.has('recording_id')) db.exec('ALTER TABLE transcript_segments ADD COLUMN recording_id TEXT');
const candidateColumns = new Set(db.prepare('PRAGMA table_info(transcript_candidates)').all().map((column) => column.name));
if (!candidateColumns.has('source_segment_id')) db.exec('ALTER TABLE transcript_candidates ADD COLUMN source_segment_id TEXT REFERENCES transcript_segments(id) ON DELETE SET NULL');

function now() { return new Date().toISOString(); }
function seedIfEmpty() {
  if (db.prepare('SELECT COUNT(*) AS n FROM workspace').get().n) return;
  const stamp = now();
  const ws = 'ws_northstar';
  const project = 'proj_launch';
  const meeting = 'meet_weekly';
  const oldMeeting = 'meet_kickoff';
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO workspace (id,name,created_at) VALUES (?,?,?)').run(ws, '我的工作區', stamp);
    db.prepare('INSERT INTO projects (id,workspace_id,name,description,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(project, ws, 'Q1 產品上線', '把新一代產品工作台從內部試用推進到正式上線。', 'active', stamp, stamp);
    db.prepare('INSERT INTO meetings (id,project_id,title,agenda,participants_json,status,starts_at,ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(oldMeeting, project, '產品上線啟動會', '確認第一階段範圍\n盤點上線依賴', JSON.stringify(['林予安','陳子晴','周以恆']), 'completed', new Date(Date.now() - 86400000 * 5).toISOString(), new Date(Date.now() - 86400000 * 5 + 3600000).toISOString(), stamp, stamp);
    db.prepare('INSERT INTO meetings (id,project_id,title,agenda,participants_json,status,starts_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(meeting, project, '每週產品進度', '設計交付與開發進度\n確認下週上線檢查項目', JSON.stringify(['林予安','陳子晴','王晨宇']), 'review', new Date(Date.now() - 3600000 * 3).toISOString(), stamp, stamp);
    const addSegment = db.prepare('INSERT INTO transcript_segments (id,meeting_id,timestamp_ms,speaker,text,created_at) VALUES (?,?,?,?,?,?)');
    addSegment.run('seg_kickoff_1', oldMeeting, 42000, '林予安', '我們先把這次上線的範圍收斂在核心工作流程，其他整合排到下一階段。', stamp);
    addSegment.run('seg_kickoff_2', oldMeeting, 97000, '陳子晴', '我會在週五前整理一版 onboarding 流程，讓大家可以一起檢查。', stamp);
    addSegment.run('seg_weekly_1', meeting, 185000, '陳子晴', '新版 onboarding 的文案已完成，等元件合併後就能接上。', stamp);
    addSegment.run('seg_weekly_2', meeting, 362000, '王晨宇', '我週四會跑一次完整的上線檢查，回報還卡住的地方。', stamp);
    const addCapture = db.prepare('INSERT INTO captures (id,meeting_id,type,text,timestamp_ms,speaker,status,assignee,due_date,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    addCapture.run('cap_kickoff_1', oldMeeting, 'action', '整理 onboarding 流程初稿', 97000, '陳子晴', 'confirmed', '陳子晴', new Date(Date.now() - 86400000).toISOString().slice(0,10), stamp, stamp);
    addCapture.run('cap_weekly_1', meeting, 'action', '完成上線前檢查並整理阻塞項目', 362000, '王晨宇', 'pending', '王晨宇', new Date(Date.now() + 86400000 * 2).toISOString().slice(0,10), stamp, stamp);
    addCapture.run('cap_weekly_2', meeting, 'decision', '本次上線先聚焦核心工作流程，外部整合列入下一階段', 185000, '林予安', 'confirmed', null, null, stamp, stamp);
    db.prepare('INSERT INTO tasks (id,project_id,meeting_id,source_capture_id,source_timestamp_ms,title,description,assignee,due_date,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('task_kickoff_1', project, oldMeeting, 'cap_kickoff_1', 97000, '整理 onboarding 流程初稿', '準備團隊檢視版本並標註待決問題。', '陳子晴', new Date(Date.now() - 86400000).toISOString().slice(0,10), 'in_progress', stamp, stamp);
    db.prepare('UPDATE captures SET task_id = ? WHERE id = ?').run('task_kickoff_1', 'cap_kickoff_1');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

seedIfEmpty();
module.exports = { db, dataDir, now };
