const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildLivePrompt } = require('../lib/live-whisper-prompt');

test('live Whisper prompt deduplicates terms and respects count and UTF-8 byte limits', () => {
  const prompt = buildLivePrompt(['  Flowmeet  ', 'flowmeet', '專案名稱', 'Alpha']);
  assert.equal(prompt, 'Flowmeet, 專案名稱, Alpha');
  assert.ok(Buffer.byteLength(buildLivePrompt(['會'.repeat(120), ...Array(40).fill('額外詞彙')]), 'utf8') <= 1000);
  assert.equal(buildLivePrompt(['x'.repeat(120), ...Array.from({length:50},(_,index)=>`term${index}`)]).split(', ').length, 40);
});

test('live Whisper prompt ignores non-string and empty entries', () => {
  assert.equal(buildLivePrompt([null, '', '   ', 42, '有用詞']), '有用詞');
});

test('live Whisper prompt removes NUL and control characters from saved terms', () => {
  assert.equal(buildLivePrompt(['A\0B\nC\rD\tE\u001fF\u007fG']), 'A B C D E F G');
});
