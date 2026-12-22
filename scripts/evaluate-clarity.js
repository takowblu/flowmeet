#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { evaluatePredictions } = require('../lib/clarity-evaluation');

const datasetPath = path.join(__dirname, '..', 'test', 'fixtures', 'clarity-evaluation-cases.json');
const predictionsPath = process.argv[2];
if (!predictionsPath || process.argv.length !== 3) {
  console.error('Usage: node scripts/evaluate-clarity.js <predictions.json>');
  console.error('Predictions must be a JSON array with id, transcriptClarity, and decisionClarity for every case.');
  process.exit(2);
}

try {
  const cases = JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
  const predictions = JSON.parse(fs.readFileSync(path.resolve(predictionsPath), 'utf8'));
  console.log(JSON.stringify(evaluatePredictions(cases, predictions), null, 2));
} catch (error) {
  console.error(`Evaluation failed: ${error.message}`);
  process.exit(1);
}
