'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { compareBenchmarkRuns } = require('../scripts/compare-whisper-prompts');

function runFixture(prompt) {
  const promptBytes = Buffer.from('Flowmeet, OpenAI', 'utf8');
  const dataset = {
    source:'authorized held-out fixture',
    records:[
      { file:'zh.wav', reference:'Flowmeet', sha256:'a'.repeat(64) },
      { file:'en.wav', reference:'OpenAI', sha256:'b'.repeat(64) },
      { file:'mixed.wav', reference:'Flowmeet OpenAI', sha256:'c'.repeat(64) },
    ],
  };
  const base = {
    engine:{ whisperCppRevision:'a'.repeat(40) },
    model:{ sha256:'d'.repeat(64) },
    device:{ platform:'darwin', arch:'x64', release:'22.6.0', osVersion:'13.7.6', cpuBrand:'Intel fixture CPU' },
    dataset:{ ...dataset, fixtureCount:3 },
    method:{ language:'auto', repetitions:1, prompt:prompt
      ? { source:'file', sha256:createHash('sha256').update(promptBytes).digest('hex'), utf8Bytes:promptBytes.length }
      : { source:'none', sha256:null, utf8Bytes:0 } },
    summary:{ cpu:{
      resourceCompleteRepetitions:1,
      corpusRtfByRepetition:{count:1,median:0.8,q1:0.8,q3:0.8,iqr:0},
      cpuTimeMsByRepetition:{count:1,median:1200,q1:1200,q3:1200,iqr:0},
    } },
  };
  const textByFile = prompt
    ? { 'zh.wav':'Flowmeet', 'en.wav':'OpenAI', 'mixed.wav':'Flowmeet OpenAI' }
    : { 'zh.wav':'', 'en.wav':'OpenAI', 'mixed.wav':'Flowmeet' };
  return {
    run:{
      ...base,
      rows:dataset.records.map(record => ({
        rep:1, backend:'cpu', file:record.file, reference:record.reference,
        text:textByFile[record.file], success:true,
      })),
    },
    dataset,
    promptBytes,
  };
}

test('paired CLI comparison validates run identity and reports prompt effect by language stratum', () => {
  const baseline = runFixture(false);
  const prompted = runFixture(true);
  const result = compareBenchmarkRuns({
    baseline:baseline.run,
    prompted:prompted.run,
    manifest:{ source:baseline.dataset.source, split:'test', records:baseline.dataset.records.map(record => ({ ...record, languageStratum:record.file.split('.')[0] === 'mixed' ? 'mixed' : record.file.split('.')[0] })) },
    glossary:{ terms:['Flowmeet', 'OpenAI'], source:'independent project glossary', predeclaredAt:'2026-01-01T00:00:00Z' },
    promptFileBytes:prompted.promptBytes,
    backend:'cpu',
    split:'test',
  });
  assert.equal(result.summary.repetitions, 1);
  assert.ok(result.summary.weightedCerDelta.median < 0);
  assert.equal(result.resources.baseline.cpuTimeMsByRepetition.median, 1200);
  assert.equal(result.resources.prompted.corpusRtfByRepetition.median, 0.8);
  assert.deepEqual(Object.keys(result.repetitions[0].byLanguageStratum).sort(), ['en', 'mixed', 'zh']);
  assert.equal(result.repetitions[0].terminology.prompted.totals.f1, 1);
});

test('paired CLI comparison rejects runs with different models or prompt hashes', () => {
  const baseline = runFixture(false);
  const prompted = runFixture(true);
  const options = {
    baseline:baseline.run,
    prompted:prompted.run,
    manifest:{ source:baseline.dataset.source, split:'test', records:baseline.dataset.records.map(record => ({ ...record, languageStratum:'zh' })) },
    glossary:{ terms:['Flowmeet', 'OpenAI'], source:'independent project glossary', predeclaredAt:'2026-01-01T00:00:00Z' },
    promptFileBytes:prompted.promptBytes,
    backend:'cpu', split:'test',
  };
  assert.throws(() => compareBenchmarkRuns({
    ...options, prompted:{ ...prompted.run, model:{ sha256:'e'.repeat(64) } },
  }), /different model hashes/);
  assert.throws(() => compareBenchmarkRuns({
    ...options, promptFileBytes:Buffer.from('different glossary'),
  }), /prompted run metadata does not match/);
});

test('paired comparison rejects a manifest relabeled as held out or with mixed record splits', () => {
  const baseline = runFixture(false);
  const prompted = runFixture(true);
  const options = {
    baseline:baseline.run,
    prompted:prompted.run,
    manifest:{ source:baseline.dataset.source, split:'train', records:baseline.dataset.records.map(record => ({ ...record, languageStratum:'zh' })) },
    glossary:{ terms:['Flowmeet', 'OpenAI'], source:'independent project glossary', predeclaredAt:'2026-01-01T00:00:00Z' },
    promptFileBytes:prompted.promptBytes,
    backend:'cpu', split:'heldout',
  };
  assert.throws(() => compareBenchmarkRuns(options), /manifest split train does not match requested split heldout/);
  assert.throws(() => compareBenchmarkRuns({
    ...options,
    split:'test',
    manifest:{ ...options.manifest, split:'test', records:options.manifest.records.map((record, index) => ({ ...record, split:index ? 'test' : 'dev' })) },
  }), /record .* split does not match manifest split test/);
});
