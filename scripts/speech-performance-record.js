'use strict';

const fs = require('node:fs');
const { summarizeRuns } = require('./speech-benchmark.js');

function parseArgs(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!['--input', '--engine', '--model'].includes(key) || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('usage: speech-performance-record --input RUNS.json --engine ID --model ID');
    }
    if (values[key.slice(2)]) throw new Error(`duplicate option ${key}`);
    values[key.slice(2)] = args[i + 1];
  }
  for (const key of ['input', 'engine', 'model']) if (!values[key]) throw new Error(`--${key} is required`);
  return values;
}

function optional(value, validate) {
  if (value === undefined || value === null) return null;
  if (!validate(value)) throw new TypeError('optional performance metric has an invalid value');
  return value;
}

function createRecord({ host = { platform: process.platform, arch: process.arch, release: require('node:os').release() }, engine, model, results, metrics = {} }) {
  if (!engine || !model) throw new TypeError('engine and model are required');
  if (!host || !['platform', 'arch', 'release'].every(key => typeof host[key] === 'string' && host[key])) {
    throw new TypeError('host platform, architecture and release are required');
  }
  if (!Array.isArray(results) || results.length === 0) throw new TypeError('at least one benchmark result is required');
  for (const row of results) {
    for (const key of ['rtf', 'latencyMs', 'cer']) {
      if (!Number.isFinite(row?.[key]) || row[key] < 0) throw new TypeError(`each result needs a non-negative ${key}`);
    }
  }
  return {
    schemaVersion: 1,
    recordedAt: new Date().toISOString(),
    device: { platform: host.platform, arch: host.arch, release: host.release },
    engine, model,
    summary: Object.fromEntries(['rtf', 'latencyMs', 'cer'].map(key => [key, summarizeRuns(results.map(row => row[key]))])),
    metrics: {
      cpuPercent: optional(metrics.cpuPercent, value => Number.isFinite(value) && value >= 0 && value <= 100),
      gpuPercent: optional(metrics.gpuPercent, value => Number.isFinite(value) && value >= 0 && value <= 100),
      batteryPercent: optional(metrics.batteryPercent, value => Number.isFinite(value) && value >= 0 && value <= 100),
      thermalState: optional(metrics.thermalState, value => ['nominal', 'fair', 'serious', 'critical'].includes(value)),
      powerSource: optional(metrics.powerSource, value => ['ac', 'battery', 'unknown'].includes(value)),
    },
    results,
  };
}

function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  const input = JSON.parse(fs.readFileSync(options.input, 'utf8'));
  const record = createRecord({ engine: options.engine, model: options.model, results: input.results, metrics: input.metrics });
  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
}

if (require.main === module) {
  try { main(); } catch (error) {
    process.stderr.write(`speech performance record: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { createRecord, parseArgs };
