const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadLiveSttPreference, saveLiveSttPreference, startLiveTranscriptionIfEnabled, liveSttFailureMessage } = require('../public/live-stt-preference.js');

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

test('model resource details are collapsed and remain before the recording action', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');
  const optionAt = source.indexOf('class="live-stt-choice"');
  const detailsAt = source.indexOf('class="live-stt-details"');
  const actionAt = source.lastIndexOf('class="header-actions">${actions}');
  assert.ok(optionAt >= 0 && optionAt < detailsAt && detailsAt < actionAt);
  assert.match(source, /<summary>首次使用需下載約 760 MB/);
  const styles = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/styles.css'), 'utf8');
  assert.match(styles, /\.live-stt-details/);
  assert.match(styles, /\.live-stt-details summary[^\n]*min-height: 44px/);
  const index = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8');
  assert.match(index, /live-stt-preference\.js\?v=issue10-stt-ux/);
  assert.match(index, /app\.js\?v=issue33-session-contract/);
  assert.match(index, /styles\.css\?v=issue10-stt-ux/);
});

test('failure guidance separates unsupported, startup, transcript, storage, and recovery failures', () => {
  assert.match(liveSttFailureMessage('unsupported'), /此瀏覽器不支援即時逐字稿/);
  assert.match(liveSttFailureMessage('startup'), /啟動失敗/);
  assert.match(liveSttFailureMessage('transcription'), /會後.*重新辨識/);
  assert.match(liveSttFailureMessage('storage'), /持續重試/);
  assert.match(liveSttFailureMessage('storage'), /錄音片段保存也受影響.*另行提示/);
  assert.match(liveSttFailureMessage('recovery'), /保留.*會後/);
  assert.doesNotMatch(liveSttFailureMessage('save'), /自動重試/);
  assert.equal(liveSttFailureMessage('unknown'), liveSttFailureMessage('transcription'));
});

test('live STT UI does not display raw browser error strings', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');
  assert.doesNotMatch(source, /state\.liveStatus=`[^`]*\$\{event\.message/);
  assert.doesNotMatch(source, /state\.liveStatus=`[^`]*\$\{error\.message/);
});
