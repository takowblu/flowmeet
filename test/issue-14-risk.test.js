const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateBackupPayload } = require('../public/backup-validation');
const { allowLiveMeetingNavigation } = require('../public/meeting-navigation-guard');

const validBackup = () => ({
  format: 'meetroom-backup', version: 1,
  data: {
    projects: [{ id: 'project-1', name: 'Project', status: 'active' }],
    meetings: [{ id: 'meeting-1', projectId: 'project-1', title: 'Meeting', status: 'review' }],
    segments: [{ id: 'segment-1', meetingId: 'meeting-1', timestampMs: 0, speaker: '未標記', text: 'Transcript' }],
    captures: [{ id: 'capture-1', meetingId: 'meeting-1', type: 'action', status: 'pending', text: 'Action', timestampMs: 0 }],
    tasks: [{ id: 'task-1', projectId: 'project-1', title: 'Task', status: 'todo' }],
  },
});

test('backup validation accepts supported data and rejects unsafe or inconsistent records', () => {
  assert.equal(validateBackupPayload(validBackup()), true);

  const unsafeId = validBackup();
  unsafeId.data.projects[0].id = 'project-1"><img src=x onerror=alert(1)>';
  assert.throws(() => validateBackupPayload(unsafeId), /project/i);

  const invalidStatus = validBackup();
  invalidStatus.data.meetings[0].status = 'live"><script>alert(1)</script>';
  assert.throws(() => validateBackupPayload(invalidStatus), /meeting/i);

  const danglingReference = validBackup();
  danglingReference.data.tasks[0].projectId = 'missing-project';
  assert.throws(() => validateBackupPayload(danglingReference), /project/i);
});

test('backup validation fails before any restore write when a later record is malformed', () => {
  const payload = validBackup();
  payload.data.tasks.push({ id: 'task-2', projectId: 'project-1', title: 7, status: 'todo' });
  assert.throws(() => validateBackupPayload(payload), /task/i);
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const restore = source.slice(source.indexOf('async function restoreBackup'), source.indexOf('const json ='));
  assert.ok(restore.indexOf('validateBackupPayload(payload)') < restore.indexOf('store.clear()'));
});

test('live meeting navigation requires confirmation and successful save from every entry point', async () => {
  let finished = 0;
  const common = { meetingId: 'meeting-1', status: 'live', destinationHash: '#meetings', finish: async () => { finished += 1; }, isSaved: () => true };
  assert.equal(await allowLiveMeetingNavigation({ ...common, confirmLeave: () => false }), false);
  assert.equal(finished, 0);
  assert.equal(await allowLiveMeetingNavigation({ ...common, confirmLeave: () => true }), true);
  assert.equal(finished, 1);
  assert.equal(await allowLiveMeetingNavigation({ ...common, destinationHash: '#meeting/meeting-1', confirmLeave: () => false }), true);
  assert.equal(await allowLiveMeetingNavigation({ ...common, confirmLeave: () => true, isSaved: () => false }), false);
});

test('app routes all internal navigation through the live meeting guard', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(source, /allowLiveMeetingNavigation/);
  assert.match(source, /await navigateTo\(anchor\.hash\)/);
  assert.match(source, /const pagesMode = location\.protocol === 'https:'/);
  assert.match(source, /transcriptSegmentMarkup\(segment, editable = true\)/);
  assert.match(source, /transcriptSegmentMarkup\(seg,m\.status!=='completed'\)/);
});

