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
  scorePairedPromptComparison,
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
    split:'test',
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

test('held-out terminology scorer reports occurrence metrics by zh, en, and mixed strata', () => {
  const result = scoreHeldOutTerminology({
    glossary: {
      terms: ['Flowmeet'], source: 'project glossary frozen before evaluation',
      predeclaredAt: '2026-01-01T00:00:00.000Z',
    },
    split:'test',
    records: [
      { id:'zh', split:'test', languageStratum:'zh', referenceText:'Flowmeet', hypothesisText:'Flowmeet' },
      { id:'en', split:'test', languageStratum:'en', referenceText:'Flowmeet', hypothesisText:'' },
      { id:'mixed', split:'test', languageStratum:'mixed', referenceText:'Flowmeet', hypothesisText:'Flowmeet Flowmeet' },
    ],
  });
  assert.deepEqual(Object.keys(result.byLanguageStratum).sort(), ['en', 'mixed', 'zh']);
  assert.equal(result.byLanguageStratum.zh.recall, 1);
  assert.equal(result.byLanguageStratum.en.recall, 0);
  assert.equal(result.byLanguageStratum.mixed.precision, 0.5);
  assert.throws(() => scoreHeldOutTerminology({
    glossary:{ terms:['Flowmeet'], source:'frozen', predeclaredAt:'2026-01-01T00:00:00Z' },
    split:'test',
    records:[{ id:'bad', split:'test', languageStratum:'fr', referenceText:'Flowmeet', hypothesisText:'Flowmeet' }],
  }), /languageStratum must be zh, en, or mixed/);
});

test('paired prompt comparison verifies identical held-out records and reports CER and terminology by stratum', () => {
  const glossary = {
    terms:['Flowmeet', 'OpenAI'], source:'project glossary frozen from train/dev',
    predeclaredAt:'2026-01-01T00:00:00.000Z',
  };
  const baselineRecords = [
    { id:'zh-1', split:'test', languageStratum:'zh', audioSha256:'a'.repeat(64), referenceText:'Flowmeet', hypothesisText:'' },
    { id:'en-1', split:'test', languageStratum:'en', audioSha256:'b'.repeat(64), referenceText:'OpenAI', hypothesisText:'OpenAI' },
    { id:'mixed-1', split:'test', languageStratum:'mixed', audioSha256:'c'.repeat(64), referenceText:'Flowmeet OpenAI', hypothesisText:'Flowmeet' },
  ];
  const promptedRecords = [
    { ...baselineRecords[0], hypothesisText:'Flowmeet' },
    { ...baselineRecords[1], hypothesisText:'OpenAI' },
    { ...baselineRecords[2], hypothesisText:'Flowmeet OpenAI' },
  ];
  const result = scorePairedPromptComparison({ glossary, baselineRecords, promptedRecords });
  assert.equal(result.pairing.verifiedSameAudioSha256, true);
  assert.deepEqual(Object.keys(result.byLanguageStratum).sort(), ['en', 'mixed', 'zh']);
  assert.ok(result.cer.weightedCerDelta < 0);
  assert.equal(result.byLanguageStratum.zh.terminology.prompted.recall, 1);
  assert.equal(result.records.length, 3);
  assert.match(result.measurement, /does not establish causality/);
});

test('paired prompt comparison rejects changed audio, references, strata, and record sets', () => {
  const glossary = {
    terms:['Flowmeet'], source:'project glossary frozen before evaluation',
    predeclaredAt:'2026-01-01T00:00:00.000Z',
  };
  const baselineRecords = [{
    id:'one', split:'test', languageStratum:'zh', audioSha256:'a'.repeat(64),
    referenceText:'Flowmeet', hypothesisText:'Flowmeet',
  }];
  const makePrompted = changes => [{ ...baselineRecords[0], ...changes }];
  assert.throws(() => scorePairedPromptComparison({
    glossary, baselineRecords, promptedRecords:makePrompted({ audioSha256:'b'.repeat(64) }),
  }), /mismatched or invalid audio SHA-256/);
  assert.throws(() => scorePairedPromptComparison({
    glossary, baselineRecords, promptedRecords:makePrompted({ referenceText:'Flowmeet LLC' }),
  }), /mismatched reference text/);
  assert.throws(() => scorePairedPromptComparison({
    glossary, baselineRecords, promptedRecords:makePrompted({ languageStratum:'en' }),
  }), /mismatched or invalid language strata/);
  assert.throws(() => scorePairedPromptComparison({
    glossary, baselineRecords, promptedRecords:[],
  }), /record counts must match/);
  assert.throws(() => scorePairedPromptComparison({
    glossary,
    baselineRecords:[...baselineRecords, { ...baselineRecords[0], id:'other', split:'heldout' }],
    promptedRecords:[...baselineRecords, { ...baselineRecords[0], id:'other', split:'heldout' }],
  }), /requested common split test/);
});

test('held-out terminology scoring rejects non-held-out records and a glossary frozen after scoring starts', () => {
  const glossary = {
    terms: ['Flowmeet'], source: 'frozen glossary', predeclaredAt: '2026-01-01T00:00:00Z',
  };
  const record = { id: 'one', split: 'test', referenceText: 'Flowmeet', hypothesisText: '' };
  assert.throws(() => scoreHeldOutTerminology({
    glossary, split:'test', records: [{ ...record, split: 'train' }],
  }), /split must match requested split test/);
  assert.throws(() => scoreHeldOutTerminology({
    glossary, split:'heldout', records:[record],
  }), /split must match requested split heldout/);
  assert.throws(() => scoreHeldOutTerminology({
    glossary, split:'test', records:[{ ...record, split:'heldout' }],
  }), /split must match requested split test/);
  assert.throws(() => scoreHeldOutTerminology({
    glossary, split:'test', records:[record, { ...record, id:'two', split:'heldout' }],
  }), /split must match requested split test/);
  assert.throws(() => scoreHeldOutTerminology({
    glossary, records:[record],
  }), /split must be test or heldout/);
  assert.throws(() => scoreHeldOutTerminology({
    glossary: { ...glossary, predeclaredAt: '2999-01-03T00:00:00Z' },
    split:'test',
    records: [record],
  }), /frozen before held-out scoring/);
});

test('held-out terminology scoring reports zero F1 for false positives without reference terms', () => {
  const result = scoreHeldOutTerminology({
    glossary: {
      terms: ['Flowmeet'], source: 'frozen glossary', predeclaredAt: '2026-01-01T00:00:00Z',
    },
    split:'heldout',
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
    split:'test',
    records: [{ id: 'one', split: 'test', referenceText: 'Flowmeet', hypothesisText: '' }],
  });
  assert.equal(result.totals.precision, null);
  assert.equal(result.totals.recall, 0);
  assert.equal(result.totals.f1, 0);
});
