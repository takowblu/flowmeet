(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FlowmeetBackupValidation = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
  const PROJECT_STATUS = new Set(['active', 'paused', 'completed']);
  const MEETING_STATUS = new Set(['scheduled', 'live', 'review', 'completed']);
  const TASK_STATUS = new Set(['todo', 'in_progress', 'done']);
  const CAPTURE_TYPE = new Set(['action', 'decision', 'risk']);
  const CAPTURE_STATUS = new Set(['pending', 'confirmed', 'rejected']);
  const TRANSCRIPTION_SOURCE = new Set(['local-whisper', 'whisper-native', 'manual-candidate']);

  function invalid(kind, detail) {
    throw new Error(`備份 ${kind} 資料${detail ? `：${detail}` : '不符合格式'}。`);
  }
  function record(value, kind) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(kind, '必須是物件');
  }
  function string(value, kind, field, options = {}) {
    if (value === undefined && options.optional) return;
    if (options.nullable && value === null) return;
    if (typeof value !== 'string' || value.length > (options.max || 20000) || (!options.empty && !value.trim())) invalid(kind, `${field} 欄位無效`);
  }
  function id(value, kind, field, options = {}) {
    if (value === undefined && options.optional) return;
    if (options.nullable && value === null) return;
    if (typeof value !== 'string' || !ID.test(value)) invalid(kind, `${field} 識別碼無效`);
  }
  function enumValue(value, values, kind, field) {
    if (!values.has(value)) invalid(kind, `${field} 狀態或類型無效`);
  }
  function optionalDate(value, kind, field) {
    if (value === undefined || value === null || value === '') return;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) invalid(kind, `${field} 日期無效`);
  }
  function optionalTimestamp(value, kind, field) {
    if (value === undefined || value === null || value === '') return;
    if (typeof value !== 'string' || value.length > 100 || Number.isNaN(Date.parse(value))) invalid(kind, `${field} 時間無效`);
  }
  function nonNegativeNumber(value, kind, field, optional = false) {
    if (optional && (value === undefined || value === null)) return;
    if (!Number.isSafeInteger(value) || value < 0) invalid(kind, `${field} 數值無效`);
  }
  function list(payload, name) {
    const value = payload?.data?.[name];
    if (!Array.isArray(value)) invalid(name, '必須是陣列');
    return value;
  }
  function uniqueIds(items, kind) {
    const ids = new Set();
    for (const item of items) {
      record(item, kind);
      id(item.id, kind, 'id');
      if (ids.has(item.id)) invalid(kind, 'id 重複');
      ids.add(item.id);
    }
    return ids;
  }

  function validateBackupPayload(payload) {
    if (!payload || payload.format !== 'meetroom-backup' || payload.version !== 1 || !payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) {
      throw new Error('這不是支援的會議工作台備份檔。');
    }
    const projects = list(payload, 'projects');
    const meetings = list(payload, 'meetings');
    const segments = list(payload, 'segments');
    const captures = list(payload, 'captures');
    const tasks = list(payload, 'tasks');
    const projectIds = uniqueIds(projects, 'project');
    const meetingIds = uniqueIds(meetings, 'meeting');
    uniqueIds(segments, 'segment');
    const captureIds = uniqueIds(captures, 'capture');
    uniqueIds(tasks, 'task');

    for (const item of projects) {
      string(item.name, 'project', 'name', { max: 120 });
      string(item.description, 'project', 'description', { optional: true, empty: true, max: 1000 });
      enumValue(item.status, PROJECT_STATUS, 'project', 'status');
    }
    for (const item of meetings) {
      id(item.projectId, 'meeting', 'projectId');
      if (!projectIds.has(item.projectId)) invalid('meeting', 'projectId 找不到對應專案');
      string(item.title, 'meeting', 'title', { max: 160 });
      string(item.agenda, 'meeting', 'agenda', { optional: true, empty: true, max: 5000 });
      enumValue(item.status, MEETING_STATUS, 'meeting', 'status');
      if (item.participants !== undefined && (!Array.isArray(item.participants) || item.participants.length > 50 || item.participants.some((name) => typeof name !== 'string' || name.length > 80))) invalid('meeting', 'participants 欄位無效');
      for (const field of ['startsAt', 'endsAt', 'createdAt', 'updatedAt']) optionalTimestamp(item[field], 'meeting', field);
    }
    for (const item of segments) {
      id(item.meetingId, 'segment', 'meetingId');
      if (!meetingIds.has(item.meetingId)) invalid('segment', 'meetingId 找不到對應會議');
      nonNegativeNumber(item.timestampMs, 'segment', 'timestampMs', true);
      string(item.speaker, 'segment', 'speaker', { optional: true, empty: true, max: 120 });
      string(item.text, 'segment', 'text');
      optionalTimestamp(item.createdAt, 'segment', 'createdAt');
      if (item.transcriptionSource !== undefined && item.transcriptionSource !== null && !TRANSCRIPTION_SOURCE.has(item.transcriptionSource)) invalid('segment', 'transcriptionSource 無效');
      id(item.recordingId, 'segment', 'recordingId', { optional: true, nullable: true });
      if (item.revisions !== undefined) {
        if (!Array.isArray(item.revisions)) invalid('segment', 'revisions 必須是陣列');
        for (const revision of item.revisions) {
          record(revision, 'segment revision');
          nonNegativeNumber(revision.timestampMs, 'segment revision', 'timestampMs', true);
          string(revision.speaker, 'segment revision', 'speaker', { optional: true, empty: true, max: 120 });
          string(revision.text, 'segment revision', 'text');
          optionalTimestamp(revision.archivedAt, 'segment revision', 'archivedAt');
          if (revision.transcriptionSource !== undefined && revision.transcriptionSource !== null && !TRANSCRIPTION_SOURCE.has(revision.transcriptionSource)) invalid('segment revision', 'transcriptionSource 無效');
        }
      }
    }
    for (const item of captures) {
      id(item.meetingId, 'capture', 'meetingId');
      if (!meetingIds.has(item.meetingId)) invalid('capture', 'meetingId 找不到對應會議');
      enumValue(item.type, CAPTURE_TYPE, 'capture', 'type');
      enumValue(item.status, CAPTURE_STATUS, 'capture', 'status');
      string(item.text, 'capture', 'text', { max: 5000 });
      string(item.speaker, 'capture', 'speaker', { optional: true, empty: true, max: 120 });
      nonNegativeNumber(item.timestampMs, 'capture', 'timestampMs', true);
      string(item.assignee, 'capture', 'assignee', { optional: true, nullable: true, empty: true, max: 120 });
      optionalDate(item.dueDate, 'capture', 'dueDate');
      optionalTimestamp(item.createdAt, 'capture', 'createdAt');
      optionalTimestamp(item.updatedAt, 'capture', 'updatedAt');
      id(item.taskId, 'capture', 'taskId', { optional: true, nullable: true });
    }
    for (const item of tasks) {
      id(item.projectId, 'task', 'projectId');
      if (!projectIds.has(item.projectId)) invalid('task', 'projectId 找不到對應專案');
      string(item.title, 'task', 'title', { max: 300 });
      string(item.description, 'task', 'description', { optional: true, empty: true, max: 5000 });
      enumValue(item.status, TASK_STATUS, 'task', 'status');
      string(item.assignee, 'task', 'assignee', { optional: true, nullable: true, empty: true, max: 120 });
      optionalDate(item.dueDate, 'task', 'dueDate');
      optionalTimestamp(item.createdAt, 'task', 'createdAt');
      optionalTimestamp(item.updatedAt, 'task', 'updatedAt');
      id(item.meetingId, 'task', 'meetingId', { optional: true, nullable: true });
      id(item.sourceCaptureId, 'task', 'sourceCaptureId', { optional: true, nullable: true });
      nonNegativeNumber(item.sourceTimestampMs, 'task', 'sourceTimestampMs', true);
      if (item.meetingId !== undefined && item.meetingId !== null) {
        const parent = meetings.find((meeting) => meeting.id === item.meetingId);
        if (!parent || parent.projectId !== item.projectId) invalid('task', 'meetingId 與 projectId 不一致');
      }
      if (item.sourceCaptureId !== undefined && item.sourceCaptureId !== null) {
        const source = captures.find((capture) => capture.id === item.sourceCaptureId);
        const parent = source && meetings.find((meeting) => meeting.id === source.meetingId);
        if (!source || source.meetingId !== item.meetingId || parent?.projectId !== item.projectId) invalid('task', 'sourceCaptureId 參照不一致');
      }
    }
    for (const item of captures) {
      if (item.taskId !== undefined && item.taskId !== null) {
        const task = tasks.find((candidate) => candidate.id === item.taskId);
        if (!task || task.sourceCaptureId !== item.id || task.meetingId !== item.meetingId) invalid('capture', 'taskId 參照不一致');
      }
    }
    return true;
  }

  return { validateBackupPayload };
});
