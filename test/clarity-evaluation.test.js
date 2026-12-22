const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateDataset, evaluatePredictions } = require('../lib/clarity-evaluation');

const sampleCases = [
  { id: 'c1', source: 'synthetic', text: '辨識結果無法還原句意。', transcriptClarity: 'unclear', decisionClarity: 'insufficient', rationale: '文字內容不足以判斷決策。' },
  { id: 'c2', source: 'synthetic', text: '先照原計畫，下週再看看。', transcriptClarity: 'clear', decisionClarity: 'unclear', rationale: '文字可讀，但沒有說明要決定什麼。' },
  { id: 'c3', source: 'synthetic', text: '今天討論天氣，沒有安排後續工作。', transcriptClarity: 'clear', decisionClarity: 'not_stated', rationale: '沒有決策是明確的會議結果。' },
  { id: 'c4', source: 'synthetic', text: '明確決定週五由小林寄出報價。', transcriptClarity: 'clear', decisionClarity: 'clear', rationale: '決策與負責人、時間都清楚。' },
  { id: 'c5', source: 'synthetic', text: '片段被截斷，無法判斷文字或決策。', transcriptClarity: 'insufficient', decisionClarity: 'insufficient', rationale: '案例資訊不足，應排除於分類指標。' },
];

test('accepts an explicitly synthetic dataset with separate clarity labels', () => {
  assert.equal(validateDataset(sampleCases), sampleCases);
});

test('ships a synthetic baseline covering both ambiguity dimensions and non-decision cases', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'clarity-evaluation-cases.json'), 'utf8'));
  validateDataset(cases);
  assert.ok(cases.length >= 12);
  assert.ok(cases.some((item) => item.transcriptClarity === 'unclear'));
  assert.ok(cases.some((item) => item.transcriptClarity === 'clear'));
  assert.ok(cases.some((item) => item.decisionClarity === 'unclear'));
  assert.ok(cases.some((item) => item.decisionClarity === 'not_stated'));
  assert.ok(cases.some((item) => item.decisionClarity === 'clear'));
  assert.ok(cases.some((item) => item.decisionClarity === 'insufficient'));
});

test('rejects non-synthetic, duplicate, or incomplete cases', () => {
  assert.throws(() => validateDataset([{ ...sampleCases[0], source: 'recording' }]), /synthetic/);
  assert.throws(() => validateDataset([sampleCases[0], sampleCases[0]]), /duplicate/i);
  assert.throws(() => validateDataset([{ ...sampleCases[0], decisionClarity: 'maybe' }]), /decisionClarity/);
});

test('scores transcript and decision ambiguity separately and excludes insufficient gold labels', () => {
  const predictions = [
    { id: 'c1', transcriptClarity: 'unclear', decisionClarity: 'unclear' },
    { id: 'c2', transcriptClarity: 'clear', decisionClarity: 'clear' },
    { id: 'c3', transcriptClarity: 'unclear', decisionClarity: 'unclear' },
    { id: 'c4', transcriptClarity: 'clear', decisionClarity: 'clear' },
    { id: 'c5', transcriptClarity: 'unclear', decisionClarity: 'unclear' },
  ];
  const result = evaluatePredictions(sampleCases, predictions);

  assert.deepEqual(result.transcript.unclear, { tp: 1, fp: 1, fn: 0, tn: 2, excluded: 1, precision: 0.5, recall: 1 });
  assert.deepEqual(result.decision.unclear, { tp: 0, fp: 1, fn: 1, tn: 1, excluded: 2, precision: 0, recall: 0 });
  assert.deepEqual(result.transcript.insufficient, { tp: 0, fp: 0, fn: 1, tn: 4, excluded: 0, precision: null, recall: 0 });
  assert.deepEqual(result.decision.insufficient, { tp: 0, fp: 0, fn: 2, tn: 3, excluded: 0, precision: null, recall: 0 });
});

test('requires exactly one prediction per case', () => {
  assert.throws(() => evaluatePredictions(sampleCases, []), /prediction/i);
});

test('CLI reads a complete prediction file and prints machine-readable scores', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'clarity-evaluation-cases.json'), 'utf8'));
  const predictions = cases.map(({ id, transcriptClarity, decisionClarity }) => ({ id, transcriptClarity, decisionClarity }));
  const predictionPath = path.join(os.tmpdir(), `flowmeet-clarity-predictions-${process.pid}.json`);
  try {
    fs.writeFileSync(predictionPath, JSON.stringify(predictions));
    const output = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'evaluate-clarity.js'), predictionPath], { encoding: 'utf8' });
    const result = JSON.parse(output);
    assert.equal(result.evaluatedCases, cases.length);
    assert.equal(result.transcript.unclear.recall, 1);
    assert.equal(result.decision.insufficient.recall, 1);
  } finally {
    fs.rmSync(predictionPath, { force: true });
  }
});
