const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
  validateManifest,
  normalizeTranscript,
  characterErrorRate,
  realTimeFactor,
  summarizeRuns,
  scoreHeldOutTerminology,
} = require('../scripts/speech-benchmark.js');
const { runnerMetadata } = require('../scripts/run-live-whisper-benchmark.js');

test('runner provenance labels GitHub Actions and leaves local environment class uninferred', () => {
  assert.equal(runnerMetadata({
    GITHUB_ACTIONS: 'true', RUNNER_NAME: 'GitHub Actions 2', RUNNER_OS: 'macOS', ImageOS: 'macos15', ImageVersion: '20261225.1',
  }).environment, 'GitHub-hosted runner VM; not a user-owned physical Mac.');
  assert.equal(runnerMetadata({}).environment, 'Environment class not inferred; confirm independently.');
  assert.equal(runnerMetadata({ GITHUB_ACTIONS: 'false', RUNNER_NAME: 'local-machine' }).environment,
    'Environment class not inferred; confirm independently.');
});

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

test('held-out terminology scoring deduplicates normalized glossary entries and counts overlaps independently', () => {
  const result = scoreHeldOutTerminology({
    glossary: {
      terms: ['Flowmeet', 'ＡＩ', 'AI', 'AI meeting'],
      source: 'project glossary frozen before evaluation',
      predeclaredAt: '2026-01-01T00:00:00.000Z',
    },
    records: [{
      id: 'meeting-test-001', split: 'test',
      referenceText: 'Flowmeet AI meeting. AI',
      hypothesisText: 'flowmeet ai meeting AI AI',
    }],
  });

  assert.equal(result.measurement.includes('does not establish'), true);
  assert.equal(result.leakageControls.frozenBeforeScoring, true);
  assert.equal(result.leakageControls.recordsScored, 1);
  assert.equal(result.matching.duplicateGlossaryEntriesRemoved, 1);
  assert.equal(result.matching.glossaryTermCount, 3);
  assert.match(result.matching.overlapRule, /independently/);
  assert.deepEqual(result.terms.map(term => [term.term, term.referenceOccurrences, term.hypothesisOccurrences]), [
    ['Flowmeet', 1, 1], ['ＡＩ', 2, 3], ['AI meeting', 1, 1],
  ]);
  assert.equal(result.totals.truePositive, 4);
  assert.equal(result.totals.falsePositive, 1);
  assert.equal(result.totals.falseNegative, 0);
  assert.equal(result.totals.referenceTermCount, 3);
  assert.equal(result.totals.recognizedTermCount, 3);
  assert.equal(result.totals.precision, 4 / 5);
  assert.equal(result.totals.recall, 1);
  assert.ok(Math.abs(result.totals.f1 - (8 / 9)) < Number.EPSILON * 2);
});

test('held-out terminology scoring rejects non-held-out records and a glossary frozen after scoring starts', () => {
  const glossary = {
    terms: ['Flowmeet'], source: 'frozen glossary', predeclaredAt: '2026-01-01T00:00:00Z',
  };
  const record = { id: 'one', split: 'test', referenceText: 'Flowmeet', hypothesisText: '' };
  assert.throws(() => scoreHeldOutTerminology({
    glossary, records: [{ ...record, split: 'train' }],
  }), /split must be test or heldout/);
  assert.throws(() => scoreHeldOutTerminology({
    glossary: { ...glossary, predeclaredAt: '2999-01-03T00:00:00Z' },
    records: [record],
  }), /frozen before held-out scoring/);
});

test('held-out terminology scoring reports zero F1 for false positives without reference terms', () => {
  const result = scoreHeldOutTerminology({
    glossary: {
      terms: ['Flowmeet'], source: 'frozen glossary', predeclaredAt: '2026-01-01T00:00:00Z',
    },
    records: [{ id: 'one', split: 'heldout', referenceText: '一般詞句', hypothesisText: 'Flowmeet' }],
  });
  assert.equal(result.totals.referenceOccurrences, 0);
  assert.equal(result.totals.hypothesisOccurrences, 1);
  assert.equal(result.totals.precision, 0);
  assert.equal(result.totals.recall, null);
  assert.equal(result.totals.f1, 0);
  assert.equal(result.terms[0].f1, 0);
});

test('held-out terminology F1 is zero when glossary terms are missed entirely', () => {
  const result = scoreHeldOutTerminology({
    glossary: {
      terms: ['Flowmeet'], source: 'frozen glossary', predeclaredAt: '2026-01-01T00:00:00Z',
    },
    records: [{ id: 'one', split: 'test', referenceText: 'Flowmeet', hypothesisText: '' }],
  });
  assert.equal(result.totals.precision, null);
  assert.equal(result.totals.recall, 0);
  assert.equal(result.totals.f1, 0);
});
