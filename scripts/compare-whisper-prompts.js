'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { buildLivePrompt } = require('../lib/live-whisper-prompt');
const { scorePairedPromptComparison, summarizeRuns } = require('./speech-benchmark');

const STRATA = new Set(['zh', 'en', 'mixed']);

function parseArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!['--baseline', '--prompted', '--manifest', '--glossary', '--prompt-file', '--backend', '--split', '--language-stratum', '--output'].includes(key)
        || !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error('usage: compare-whisper-prompts --baseline FILE --prompted FILE --manifest FILE --glossary FILE --prompt-file FILE --backend cpu|metal --split test|heldout [--language-stratum zh|en|mixed] --output FILE');
    }
    if (values[key]) throw new Error(`duplicate option ${key}`);
    values[key] = args[index + 1];
  }
  for (const key of ['--baseline', '--prompted', '--manifest', '--glossary', '--prompt-file', '--backend', '--split', '--output']) {
    if (!values[key]) throw new Error(`${key} is required`);
  }
  if (!['cpu', 'metal'].includes(values['--backend'])) throw new TypeError('--backend must be cpu or metal');
  if (!['test', 'heldout'].includes(values['--split'])) throw new TypeError('--split must be test or heldout');
  if (values['--language-stratum'] && !STRATA.has(values['--language-stratum'])) {
    throw new TypeError('--language-stratum must be zh, en, or mixed');
  }
  return {
    baseline:values['--baseline'], prompted:values['--prompted'], manifest:values['--manifest'],
    glossary:values['--glossary'], promptFile:values['--prompt-file'], backend:values['--backend'],
    split:values['--split'], languageStratum:values['--language-stratum'] || null, output:values['--output'],
  };
}

function readJson(filename, label) {
  try { return JSON.parse(fs.readFileSync(filename, 'utf8')); }
  catch (error) { throw new Error(`${label} is not valid readable JSON: ${error.message}`); }
}

function validateSameRunInputs(baseline, prompted, manifest, promptFileBytes, glossary, languageStratum, split) {
  if (!baseline || !prompted || !manifest || !glossary) throw new TypeError('all run, manifest, and glossary inputs must be JSON objects');
  if (baseline.engine?.whisperCppRevision !== prompted.engine?.whisperCppRevision) throw new Error('baseline and prompted runs use different whisper.cpp revisions');
  if (baseline.model?.sha256 !== prompted.model?.sha256) throw new Error('baseline and prompted runs use different model hashes');
  for (const key of ['platform', 'arch', 'release', 'osVersion', 'cpuBrand']) {
    if (baseline.device?.[key] !== prompted.device?.[key]) throw new Error(`baseline and prompted runs use different device ${key}`);
  }
  if (baseline.method?.language !== prompted.method?.language) throw new Error('baseline and prompted runs use different Whisper language settings');
  if (baseline.method?.backendOrder !== prompted.method?.backendOrder) throw new Error('baseline and prompted runs use different backend ordering');
  if (baseline.dataset?.source !== prompted.dataset?.source || baseline.dataset?.source !== manifest.source) {
    throw new Error('baseline, prompted, and held-out manifest dataset sources must match');
  }
  if (!Number.isInteger(baseline.method?.repetitions) || baseline.method.repetitions < 1
      || baseline.method.repetitions !== prompted.method?.repetitions) {
    throw new Error('baseline and prompted runs must use the same positive repetition count');
  }
  if (baseline.method?.prompt?.source !== 'none' || baseline.method.prompt.sha256 !== null) {
    throw new Error('baseline run must have no prompt');
  }
  const promptHash = createHash('sha256').update(promptFileBytes).digest('hex');
  if (prompted.method?.prompt?.source !== 'file'
      || prompted.method.prompt.sha256 !== promptHash
      || prompted.method.prompt.utf8Bytes !== promptFileBytes.length) {
    throw new Error('prompted run metadata does not match the frozen prompt file');
  }
  if (!Array.isArray(manifest.records) || manifest.records.length === 0) throw new TypeError('held-out manifest must contain records');
  if (!['test', 'heldout'].includes(manifest.split) || manifest.split !== split) {
    throw new Error(`manifest split ${manifest.split || '(missing)'} does not match requested split ${split}`);
  }
  if (!Array.isArray(glossary.terms) || glossary.terms.length === 0
      || typeof glossary.source !== 'string' || !glossary.source.trim()
      || typeof glossary.predeclaredAt !== 'string') {
    throw new TypeError('glossary must contain terms, source, and predeclaredAt');
  }
  const promptText = new TextDecoder('utf-8', { fatal:true }).decode(promptFileBytes);
  if (buildLivePrompt(glossary.terms) !== promptText) throw new Error('frozen prompt file must exactly match the glossary terms passed through the live prompt builder');
  if (promptFileBytes.length > 1000 || !promptText.trim() || promptText.includes('\0')) {
    throw new Error('frozen prompt must be non-empty, NUL-free, and at most 1000 UTF-8 bytes');
  }
  const manifestByFile = new Map();
  for (const record of manifest.records) {
    if (typeof record.file !== 'string' || !record.file || manifestByFile.has(record.file)
        || typeof record.reference !== 'string' || !record.reference.trim()
        || typeof record.sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(record.sha256)) {
      throw new TypeError('manifest records must have unique files, reference text, and audio SHA-256');
    }
    if (record.split !== undefined && record.split !== manifest.split) {
      throw new Error(`manifest record ${record.file} split does not match manifest split ${manifest.split}`);
    }
    const stratum = record.languageStratum || record.language || languageStratum;
    if (!STRATA.has(stratum)) throw new Error(`manifest record ${record.file} lacks a zh/en/mixed language stratum`);
    manifestByFile.set(record.file, { ...record, languageStratum:stratum });
  }
  for (const run of [baseline, prompted]) {
    if (!Array.isArray(run.dataset?.records) || run.dataset.records.length !== manifestByFile.size) {
      throw new Error('each benchmark run must contain the exact held-out manifest records');
    }
    for (const record of run.dataset.records) {
      const expected = manifestByFile.get(record.file);
      if (!expected || expected.sha256 !== record.sha256 || expected.reference !== record.reference) {
        throw new Error(`benchmark run does not match held-out manifest record ${record.file || '(unknown)'}`);
      }
    }
  }
  return manifestByFile;
}

function indexRows(run, backend, repetition, manifestByFile, split) {
  const rows = run.rows.filter(row => row.backend === backend && row.rep === repetition);
  if (rows.length !== manifestByFile.size) throw new Error(`backend ${backend} repetition ${repetition} does not contain every manifest record`);
  const indexed = new Map();
  for (const row of rows) {
    const manifestRecord = manifestByFile.get(row.file);
    if (!manifestRecord || indexed.has(row.file) || row.success !== true || typeof row.text !== 'string') {
      throw new Error(`backend ${backend} repetition ${repetition} contains a failed, duplicate, or unknown record`);
    }
    if (row.reference !== manifestRecord.reference) throw new Error(`benchmark row reference does not match manifest for ${row.file}`);
    indexed.set(row.file, {
      id:row.file,
      split,
      languageStratum:manifestRecord.languageStratum,
      audioSha256:manifestRecord.sha256,
      referenceText:manifestRecord.reference,
      hypothesisText:row.text,
    });
  }
  return [...manifestByFile.keys()].map(file => indexed.get(file));
}

function resourceSummary(run, backend) {
  const selected = run.summary?.[backend];
  if (!selected) return null;
  const keys = [
    'resourceCompleteRepetitions',
    'corpusWallMsByRepetition',
    'corpusRtfByRepetition',
    'cpuUserMsByRepetition',
    'cpuSystemMsByRepetition',
    'cpuTimeMsByRepetition',
    'cpuCoreEquivalentUtilizationPercentByRepetition',
    'cpuCapacitySharePercentByRepetition',
    'gpuCommandBufferTimeMsByRepetition',
    'gpuBusyWallSharePercentByRepetition',
  ];
  return Object.fromEntries(keys.filter(key => selected[key] !== undefined).map(key => [key, selected[key]]));
}

function compareBenchmarkRuns({ baseline, prompted, manifest, glossary, promptFileBytes, backend, split, languageStratum = null }) {
  const manifestByFile = validateSameRunInputs(baseline, prompted, manifest, promptFileBytes, glossary, languageStratum, split);
  if (!Array.isArray(baseline.rows) || !Array.isArray(prompted.rows)) throw new TypeError('benchmark runs must contain rows');
  const expectedRepetitions = Array.from({ length:baseline.method.repetitions }, (_, index) => index + 1);
  for (const [label, run] of [['baseline', baseline], ['prompted', prompted]]) {
    const actual = [...new Set(run.rows.filter(row => row.backend === backend).map(row => row.rep))].sort((a, b) => a - b);
    if (JSON.stringify(actual) !== JSON.stringify(expectedRepetitions)) throw new Error(`${label} run does not contain the declared repetitions for ${backend}`);
  }
  const repetitions = expectedRepetitions.map(rep => {
    const baselineRecords = indexRows(baseline, backend, rep, manifestByFile, split);
    const promptedRecords = indexRows(prompted, backend, rep, manifestByFile, split);
    return { rep, ...scorePairedPromptComparison({ glossary, baselineRecords, promptedRecords }) };
  });
  const summary = {
    repetitions:repetitions.length,
    baselineWeightedCer:summarizeRuns(repetitions.map(item => item.cer.baselineWeightedCer)),
    promptedWeightedCer:summarizeRuns(repetitions.map(item => item.cer.promptedWeightedCer)),
    weightedCerDelta:summarizeRuns(repetitions.map(item => item.cer.weightedCerDelta)),
  };
  return {
    measurement:'paired no-prompt versus frozen-prompt comparison; no accuracy improvement is claimed by the scorer itself',
    backend,
    whisperLanguage:baseline.method.language,
    whisperCppRevision:baseline.engine.whisperCppRevision,
    modelSha256:baseline.model.sha256,
    device:baseline.device,
    datasetSource:manifest.source,
    split,
    promptSha256:createHash('sha256').update(promptFileBytes).digest('hex'),
    promptUtf8Bytes:promptFileBytes.length,
    glossarySource:glossary.source.trim(),
    glossaryPredeclaredAt:new Date(glossary.predeclaredAt).toISOString(),
    resources:{ baseline:resourceSummary(baseline, backend), prompted:resourceSummary(prompted, backend) },
    summary,
    repetitions,
  };
}

function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  const baseline = readJson(options.baseline, 'baseline run');
  const prompted = readJson(options.prompted, 'prompted run');
  const manifest = readJson(options.manifest, 'held-out manifest');
  const glossary = readJson(options.glossary, 'glossary');
  const promptFileBytes = fs.readFileSync(options.promptFile);
  const outputPath = path.resolve(options.output);
  const repoRoot = path.resolve(__dirname, '..');
  const relativeOutput = path.relative(repoRoot, outputPath);
  if (relativeOutput === '' || (!relativeOutput.startsWith('..') && !path.isAbsolute(relativeOutput))) {
    throw new Error('comparison output must be outside the repository to keep references and hypotheses local');
  }
  const result = compareBenchmarkRuns({
    baseline, prompted, manifest, glossary, promptFileBytes, backend:options.backend,
    split:options.split, languageStratum:options.languageStratum,
  });
  fs.mkdirSync(path.dirname(outputPath), { recursive:true, mode:0o700 });
  fs.writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`, { mode:0o600 });
  process.stdout.write(JSON.stringify({ output:outputPath, repetitions:result.summary.repetitions, summary:result.summary }));
}

if (require.main === module) {
  try { main(); }
  catch (error) { process.stderr.write(`prompt comparison: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = { parseArgs, compareBenchmarkRuns };
