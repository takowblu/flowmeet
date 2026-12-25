const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTerms, termsStorageKey, readTerms, writeTerms } = require('../public/transcription-terms.js');

test('normalizes vocabulary entries, removes duplicates and enforces safe limits', () => {
  assert.deepEqual(normalizeTerms(' Flowmeet, 客戶名稱\nFlowmeet\n  專案代號  '), ['Flowmeet', '客戶名稱', '專案代號']);
  assert.equal(normalizeTerms(Array.from({ length: 120 }, (_, i) => 'term' + i).join('\n')).length, 100);
  assert.equal(normalizeTerms('x'.repeat(121))[0].length, 120);
});

test('vocabulary storage is scoped by project and safely handles denied storage', () => {
  assert.notEqual(termsStorageKey('project-a'), termsStorageKey('project-b'));
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
  writeTerms(storage, 'project-a', ['Flowmeet', '客戶名稱']);
  assert.deepEqual(readTerms(storage, 'project-a'), ['Flowmeet', '客戶名稱']);
  assert.deepEqual(readTerms(storage, 'project-b'), []);
  assert.deepEqual(readTerms({ getItem() { throw Error('denied'); } }, 'p'), []);
  assert.equal(writeTerms({ setItem() { throw Error('denied'); } }, 'p', ['x']), false);
});

test('the meeting vocabulary panel is review metadata and does not claim Whisper prompting', () => {
  const fs = require('node:fs');
  const app = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  assert.match(app, /專案辨識詞彙/);
  assert.match(app, /瀏覽器 Whisper 不支援提示/);
  assert.match(app, /選用原生 Whisper 時會以本機提示詞協助術語辨識/);
  assert.match(app, /transcriptionTerms.join/);
  assert.doesNotMatch(app, /transcriptionTerms.*postMessage/);
  const worker = fs.readFileSync(require.resolve('../public/transcription-worker.js'), 'utf8');
  assert.match(worker, /language:'chinese', task:'transcribe'/);
  assert.doesNotMatch(worker, /prompt_ids|initial_prompt|hotwords/);
});
