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

module.exports = { validateManifest, normalizeTranscript, characterErrorRate, realTimeFactor, summarizeRuns, energyReading };
