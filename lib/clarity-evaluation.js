const TRANSCRIPT_LABELS = new Set(['clear', 'unclear', 'insufficient']);
const DECISION_LABELS = new Set(['clear', 'unclear', 'not_stated', 'insufficient']);

function validateDataset(cases) {
  if (!Array.isArray(cases) || !cases.length) throw new Error('Dataset must contain at least one case.');
  const ids = new Set();
  for (const item of cases) {
    if (!item || typeof item !== 'object') throw new Error('Every dataset case must be an object.');
    if (typeof item.id !== 'string' || !item.id.trim()) throw new Error('Every case needs a non-empty id.');
    if (ids.has(item.id)) throw new Error(`Duplicate case id: ${item.id}`);
    ids.add(item.id);
    if (item.source !== 'synthetic') throw new Error(`Case ${item.id} must use synthetic source data.`);
    if (typeof item.text !== 'string' || !item.text.trim()) throw new Error(`Case ${item.id} needs text.`);
    if (!TRANSCRIPT_LABELS.has(item.transcriptClarity)) throw new Error(`Case ${item.id} has invalid transcriptClarity.`);
    if (!DECISION_LABELS.has(item.decisionClarity)) throw new Error(`Case ${item.id} has invalid decisionClarity.`);
    if (typeof item.rationale !== 'string' || !item.rationale.trim()) throw new Error(`Case ${item.id} needs a rationale.`);
  }
  return cases;
}

function scoreLabel(cases, predictions, key, target, excludeInsufficientGold = false) {
  const labels = key === 'transcriptClarity' ? TRANSCRIPT_LABELS : DECISION_LABELS;
  const counts = { tp: 0, fp: 0, fn: 0, tn: 0, excluded: 0 };
  const byId = new Map(predictions.map((item) => [item.id, item]));
  for (const item of cases) {
    const actual = item[key];
    if (excludeInsufficientGold && actual === 'insufficient') {
      counts.excluded += 1;
      continue;
    }
    const prediction = byId.get(item.id)[key];
    if (!labels.has(prediction)) throw new Error(`Prediction for ${item.id} has invalid ${key}.`);
    const expectedPositive = actual === target;
    const predictedPositive = prediction === target;
    if (expectedPositive && predictedPositive) counts.tp += 1;
    else if (!expectedPositive && predictedPositive) counts.fp += 1;
    else if (expectedPositive) counts.fn += 1;
    else counts.tn += 1;
  }
  const precisionDenominator = counts.tp + counts.fp;
  const recallDenominator = counts.tp + counts.fn;
  return {
    ...counts,
    precision: precisionDenominator ? counts.tp / precisionDenominator : null,
    recall: recallDenominator ? counts.tp / recallDenominator : null,
  };
}

function scoreDimension(cases, predictions, key) {
  return {
    unclear: scoreLabel(cases, predictions, key, 'unclear', true),
    insufficient: scoreLabel(cases, predictions, key, 'insufficient'),
  };
}

function evaluatePredictions(cases, predictions) {
  validateDataset(cases);
  if (!Array.isArray(predictions) || predictions.length !== cases.length) {
    throw new Error('Provide exactly one prediction per dataset case.');
  }
  const ids = new Set();
  for (const item of predictions) {
    if (!item || typeof item.id !== 'string' || !item.id.trim()) throw new Error('Every prediction needs a case id.');
    if (ids.has(item.id)) throw new Error(`Duplicate prediction id: ${item.id}`);
    ids.add(item.id);
  }
  const caseIds = new Set(cases.map((item) => item.id));
  if ([...ids].some((id) => !caseIds.has(id)) || [...caseIds].some((id) => !ids.has(id))) {
    throw new Error('Predictions must match dataset case ids exactly.');
  }
  for (const item of predictions) {
    if (!TRANSCRIPT_LABELS.has(item.transcriptClarity)) throw new Error(`Prediction for ${item.id} has invalid transcriptClarity.`);
    if (!DECISION_LABELS.has(item.decisionClarity)) throw new Error(`Prediction for ${item.id} has invalid decisionClarity.`);
  }
  return {
    evaluatedCases: cases.length,
    transcript: scoreDimension(cases, predictions, 'transcriptClarity'),
    decision: scoreDimension(cases, predictions, 'decisionClarity'),
  };
}

module.exports = { validateDataset, evaluatePredictions };
