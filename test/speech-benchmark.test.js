const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
  validateManifest,
  normalizeTranscript,
  characterErrorRate,
  realTimeFactor,
  summarizeRuns,
  energyReading,
} = require('../scripts/speech-benchmark.js');

test('manifest validates audio metadata and content hashes', () => {
  const audio = Buffer.from('authorized fixture');
  const manifest = [{
    id: 'zh-001', audioPath: 'fixture.wav',
    sha256: createHash('sha256').update(audio).digest('hex'),
    durationMs: 12500, sampleRate: 16000, languageCode: 'zh-TW',
    split: 'test', referenceText: '會議記錄。', terms: ['Flowmeet'],
  }];
  assert.deepEqual(validateManifest(manifest, { 'fixture.wav': audio }), []);
  assert.match(validateManifest(manifest, { 'fixture.wav': Buffer.from('changed') })[0], /sha256/);
  assert.match(validateManifest([{ ...manifest[0], durationMs: 0 }], { 'fixture.wav': audio })[0], /durationMs/);
});

test('CER applies documented Unicode NFC, whitespace, and punctuation normalization', () => {
  assert.equal(normalizeTranscript('Ａ，Cafe\u0301！\n會議'), 'A Café 會議');
  assert.equal(characterErrorRate('Ａ，Cafe\u0301！\n會議', 'A Café 會議'), 0);
  assert.equal(characterErrorRate('甲乙丙', '甲丁丙'), 1 / 3);
  assert.equal(characterErrorRate('', ''), 0);
  assert.throws(() => characterErrorRate('', '參考文字'), /empty reference/);
});

test('RTF and repeated-run median/IQR use duration and completion-time samples', () => {
  assert.equal(realTimeFactor(20000, 10000), 2);
  assert.throws(() => realTimeFactor(10, 0), /positive audio duration/);
  assert.deepEqual(summarizeRuns([1, 2, 3, 4, 5]), { count: 5, median: 3, q1: 2, q3: 4, iqr: 2 });
});

test('unavailable energy measurements stay null rather than becoming invented zeroes', () => {
  assert.equal(energyReading(undefined), null);
  assert.equal(energyReading(null), null);
  assert.equal(energyReading(12.4), 12.4);
  assert.throws(() => energyReading(-1), /non-negative/);
});
