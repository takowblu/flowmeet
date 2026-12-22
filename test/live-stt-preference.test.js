const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadLiveSttPreference, saveLiveSttPreference, startLiveTranscriptionIfEnabled } = require('../public/live-stt-preference.js');

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    values,
  };
}

test('live STT defaults off and persists an explicit opt-in', () => {
  const localStorage = storage();
  assert.equal(loadLiveSttPreference(localStorage), false);
  saveLiveSttPreference(localStorage, true);
  assert.equal(loadLiveSttPreference(localStorage), true);
});

test('an explicit opt-out survives reload and unavailable storage defaults off', () => {
  const localStorage = storage({ 'flowmeet:live-stt': 'true' });
  saveLiveSttPreference(localStorage, false);
  assert.equal(loadLiveSttPreference(localStorage), false);
  assert.equal(loadLiveSttPreference({ getItem() { throw new Error('blocked'); } }), false);
});

test('disabled STT never starts capture; opting in starts capture for the selected recording', async () => {
  const started = [];
  const capture = async (recordingId) => { started.push(recordingId); return true; };
  assert.equal(await startLiveTranscriptionIfEnabled(false, 'recording-off', capture), false);
  assert.deepEqual(started, []);
  assert.equal(await startLiveTranscriptionIfEnabled(true, 'recording-on', capture), true);
  assert.deepEqual(started, ['recording-on']);
});

test('recording/upload and post-meeting transcription paths remain available with live STT disabled', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');
  assert.equal((source.match(/startLiveTranscriptionIfEnabled\(loadLiveSttPreference\(localStorage\),state\.sessionRecordingId,startLiveTranscriptionCapture\)/g) || []).length, 2);
  assert.ok(source.indexOf('class="live-stt-choice"') < source.lastIndexOf('class="header-actions">${actions}'));
  assert.match(source, /async function resumePendingAsr\(\) \{\s*if\(!loadLiveSttPreference\(localStorage\)\)return;/);
  assert.match(source, /transcribe-recordings/);
  assert.match(source, /persistRecordingChunkUntilSaved/);
  const styles = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/styles.css'), 'utf8');
  assert.match(styles, /@media \(max-width: 450px\)/);
  assert.match(styles, /\.live-stt-choice/);
});
