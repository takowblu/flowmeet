'use strict';

const { createHash } = require('node:crypto');

function validateManifest(rows, audioFiles = {}) {
  if (!Array.isArray(rows)) return ['manifest must be an array'];
  const errors = [];
  const seen = new Set();
  rows.forEach((row, index) => {
    const at = `row ${index + 1}`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    for (const key of ['id', 'audioPath', 'languageCode', 'split']) {
      if (typeof row[key] !== 'string' || !row[key].trim()) errors.push(`${at}: ${key} is required`);
    }
    if (typeof row.id === 'string') {
      if (seen.has(row.id)) errors.push(`${at}: duplicate id ${row.id}`);
      seen.add(row.id);
    }
    if (!Number.isFinite(row.durationMs) || row.durationMs <= 0) errors.push(`${at}: durationMs must be positive`);
    if (!Number.isInteger(row.sampleRate) || row.sampleRate <= 0) errors.push(`${at}: sampleRate must be a positive integer`);
    if (typeof row.referenceText !== 'string' || !row.referenceText.trim()) errors.push(`${at}: referenceText is required`);
    if (!Array.isArray(row.terms) || row.terms.some(term => typeof term !== 'string')) errors.push(`${at}: terms must be an array of strings`);
    if (typeof row.sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(row.sha256)) {
      errors.push(`${at}: sha256 must be a 64-character hex digest`);
    } else if (typeof row.audioPath === 'string') {
      const audio = audioFiles[row.audioPath];
      if (audio === undefined) errors.push(`${at}: audio file is missing`);
      else {
        const digest = createHash('sha256').update(audio).digest('hex');
        if (digest !== row.sha256.toLowerCase()) errors.push(`${at}: sha256 does not match audio file`);
      }
    }
  });
  return errors;
}

// Scoring rule: NFKC compatibility normalization, NFC composition, remove all
// Unicode punctuation, collapse whitespace, then compare Unicode code points.
function normalizeTranscript(text) {
  if (typeof text !== 'string') throw new TypeError('transcript must be a string');
  return text.normalize('NFKC').normalize('NFC')
    .replace(/\p{P}/gu, ' ')
    .replace(/\p{S}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function characterErrorRate(reference, hypothesis) {
  const expected = [...normalizeTranscript(reference)];
  const actual = [...normalizeTranscript(hypothesis)];
  if (expected.length === 0) {
    if (actual.length === 0) return 0;
    throw new Error('empty reference cannot score non-empty hypothesis');
  }
  let previous = Array.from({ length: actual.length + 1 }, (_, i) => i);
  for (let i = 1; i <= expected.length; i++) {
    const current = [i];
    for (let j = 1; j <= actual.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (expected[i - 1] === actual[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[actual.length] / expected.length;
}

function terminologyForm(text, label) {
  if (typeof text !== 'string') throw new TypeError(`${label} must be a string`);
  return normalizeTranscript(text).toLowerCase();
}

function countOccurrences(text, term) {
  let count = 0;
  let offset = 0;
  for (;;) {
    const index = text.indexOf(term, offset);
    if (index < 0) return count;
    count += 1;
    offset = index + term.length;
  }
}

function ratio(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

function f1Score(truePositive, falsePositive, falseNegative) {
  const denominator = 2 * truePositive + falsePositive + falseNegative;
  return denominator === 0 ? null : (2 * truePositive) / denominator;
}

/**
 * Score an already-frozen glossary against transcripts in a held-out split.
 * This measures literal normalized term occurrence only. It cannot prove that
 * a person did not inspect held-out references before freezing the glossary.
 */
function scoreHeldOutTerminology({ glossary, records } = {}) {
  if (!glossary || typeof glossary !== 'object' || Array.isArray(glossary)) {
    throw new TypeError('glossary must be an object with terms and predeclaredAt');
  }
  if (!Array.isArray(glossary.terms) || glossary.terms.length === 0
      || glossary.terms.some(term => typeof term !== 'string')) {
    throw new TypeError('glossary.terms must be a non-empty array of strings');
  }
  if (typeof glossary.source !== 'string' || !glossary.source.trim()) {
    throw new TypeError('glossary.source is required for evaluation provenance');
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new TypeError('records must be a non-empty held-out array');
  }

  if (typeof glossary.predeclaredAt !== 'string') {
    throw new TypeError('glossary.predeclaredAt must be a valid timestamp');
  }
  const frozenAtMs = Date.parse(glossary.predeclaredAt);
  const evaluationStartedAtMs = Date.now();
  if (!Number.isFinite(frozenAtMs)) throw new TypeError('glossary.predeclaredAt must be a valid timestamp');
  if (frozenAtMs > evaluationStartedAtMs) {
    throw new RangeError('glossary must be frozen before held-out scoring begins');
  }

  const uniqueTerms = [];
  const seenTerms = new Set();
  let duplicateGlossaryEntriesRemoved = 0;
  for (const rawTerm of glossary.terms) {
    const normalized = terminologyForm(rawTerm, 'glossary term');
    if (!normalized) throw new TypeError('glossary terms must not normalize to empty text');
    if (seenTerms.has(normalized)) {
      duplicateGlossaryEntriesRemoved += 1;
      continue;
    }
    seenTerms.add(normalized);
    uniqueTerms.push({ displayTerm: rawTerm.trim(), normalizedTerm: normalized });
  }

  const recordIds = new Set();
  const scoredRecords = records.map((record, index) => {
    const at = `record ${index + 1}`;
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new TypeError(`${at} must be an object`);
    if (typeof record.id !== 'string' || !record.id.trim()) throw new TypeError(`${at}.id is required`);
    if (recordIds.has(record.id)) throw new TypeError(`${at}: duplicate id ${record.id}`);
    recordIds.add(record.id);
    if (!['test', 'heldout'].includes(record.split)) {
      throw new TypeError(`${at}.split must be test or heldout; training and validation rows are not scored`);
    }
    if (typeof record.referenceText !== 'string' || !record.referenceText.trim()) {
      throw new TypeError(`${at}.referenceText is required`);
    }
    if (typeof record.hypothesisText !== 'string') throw new TypeError(`${at}.hypothesisText is required`);
    const reference = terminologyForm(record.referenceText, `${at}.referenceText`);
    const hypothesis = terminologyForm(record.hypothesisText, `${at}.hypothesisText`);
    const terms = uniqueTerms.map(({ displayTerm, normalizedTerm }) => {
      const referenceOccurrences = countOccurrences(reference, normalizedTerm);
      const hypothesisOccurrences = countOccurrences(hypothesis, normalizedTerm);
      return {
        term: displayTerm,
        normalizedTerm,
        referenceOccurrences,
        hypothesisOccurrences,
        truePositive: Math.min(referenceOccurrences, hypothesisOccurrences),
        falsePositive: Math.max(0, hypothesisOccurrences - referenceOccurrences),
        falseNegative: Math.max(0, referenceOccurrences - hypothesisOccurrences),
      };
    });
    return { id: record.id, split: record.split, terms };
  });

  const termScores = uniqueTerms.map(({ displayTerm, normalizedTerm }) => {
    const matching = scoredRecords.flatMap(record => record.terms).filter(item => item.normalizedTerm === normalizedTerm);
    const referenceOccurrences = matching.reduce((sum, item) => sum + item.referenceOccurrences, 0);
    const hypothesisOccurrences = matching.reduce((sum, item) => sum + item.hypothesisOccurrences, 0);
    const truePositive = matching.reduce((sum, item) => sum + item.truePositive, 0);
    const falsePositive = matching.reduce((sum, item) => sum + item.falsePositive, 0);
    const falseNegative = matching.reduce((sum, item) => sum + item.falseNegative, 0);
    const referenceTermCount = scoredRecords.filter(record => record.terms.find(item => item.normalizedTerm === normalizedTerm).referenceOccurrences > 0).length;
    const recognizedTermCount = scoredRecords.filter(record => {
      const item = record.terms.find(candidate => candidate.normalizedTerm === normalizedTerm);
      return item.referenceOccurrences > 0 && item.hypothesisOccurrences > 0;
    }).length;
    const precision = ratio(truePositive, truePositive + falsePositive);
    const recall = ratio(truePositive, truePositive + falseNegative);
    return {
      term: displayTerm,
      normalizedTerm,
      referenceOccurrences,
      hypothesisOccurrences,
      truePositive,
      falsePositive,
      falseNegative,
      referenceTermCount,
      recognizedTermCount,
      precision,
      recall,
      f1: f1Score(truePositive, falsePositive, falseNegative),
    };
  });

  const totals = termScores.reduce((sum, item) => ({
    referenceOccurrences: sum.referenceOccurrences + item.referenceOccurrences,
    hypothesisOccurrences: sum.hypothesisOccurrences + item.hypothesisOccurrences,
    truePositive: sum.truePositive + item.truePositive,
    falsePositive: sum.falsePositive + item.falsePositive,
    falseNegative: sum.falseNegative + item.falseNegative,
    referenceTermCount: sum.referenceTermCount + item.referenceTermCount,
    recognizedTermCount: sum.recognizedTermCount + item.recognizedTermCount,
  }), {
    referenceOccurrences: 0, hypothesisOccurrences: 0, truePositive: 0,
    falsePositive: 0, falseNegative: 0, referenceTermCount: 0, recognizedTermCount: 0,
  });

  const canonicalGlossary = uniqueTerms.map(item => item.normalizedTerm);
  const glossaryTermsSha256 = createHash('sha256').update(JSON.stringify(canonicalGlossary)).digest('hex');
  const precision = ratio(totals.truePositive, totals.truePositive + totals.falsePositive);
  const recall = ratio(totals.truePositive, totals.truePositive + totals.falseNegative);
  return {
    measurement: 'literal normalized glossary occurrence scoring; this does not establish that prompting improved recognition',
    leakageControls: {
      declaredSplit: 'test or heldout only',
      recordsScored: scoredRecords.length,
      glossarySource: glossary.source.trim(),
      glossaryPredeclaredAt: new Date(frozenAtMs).toISOString(),
      evaluationStartedAt: new Date(evaluationStartedAtMs).toISOString(),
      frozenBeforeScoring: true,
      glossaryTermsSha256,
      glossaryHashScope: 'SHA-256 of the ordered, normalized, deduplicated terms array; source and timestamps are reported separately.',
      provenanceLimitation: 'The scorer checks split labels and freeze timestamp but cannot prove that references were not inspected before the glossary was frozen.',
    },
    matching: {
      normalization: 'NFKC then NFC; Unicode punctuation becomes spaces; symbols are removed; whitespace is collapsed; case is lowercased.',
      occurrenceRule: 'Exact substring occurrences are counted non-overlapping within each term.',
      overlapRule: 'Different glossary terms are scored independently; overlapping terms may both match the same transcript span.',
      duplicateRule: 'Terms that normalize to the same form are deduplicated, keeping the first display form.',
      aggregation: 'Micro precision/recall/F1 over term occurrences; see per-term results because frequent terms contribute more occurrences.',
      duplicateGlossaryEntriesRemoved,
      glossaryTermCount: uniqueTerms.length,
    },
    totals: {
      ...totals,
      precision,
      recall,
      f1: f1Score(totals.truePositive, totals.falsePositive, totals.falseNegative),
    },
    terms: termScores,
    records: scoredRecords,
  };
}

function realTimeFactor(processingMs, audioDurationMs) {
  if (!Number.isFinite(audioDurationMs) || audioDurationMs <= 0) throw new RangeError('positive audio duration is required');
  if (!Number.isFinite(processingMs) || processingMs < 0) throw new RangeError('processing time must be non-negative');
  return processingMs / audioDurationMs;
}

function quantile(sorted, fraction) {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function summarizeRuns(values) {
  if (!Array.isArray(values) || values.length === 0 || values.some(value => !Number.isFinite(value))) {
    throw new TypeError('at least one finite run value is required');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  return { count: sorted.length, median, q1, q3, iqr: q3 - q1 };
}

function energyReading(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(value) || value < 0) throw new RangeError('energy reading must be non-negative or unavailable');
  return value;
}

module.exports = { validateManifest, normalizeTranscript, characterErrorRate, realTimeFactor, summarizeRuns, energyReading, scoreHeldOutTerminology };
