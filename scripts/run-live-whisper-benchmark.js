'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const { encodeFrame, decodeFrames } = require('../lib/live-whisper-protocol.js');
const { characterErrorRate, normalizeTranscript, summarizeRuns } = require('./speech-benchmark.js');

const SAMPLE_RATE = 16000;
const MAX_FRAME_SAMPLES = 16000;

function parseArgs(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!['--manifest', '--audio-dir', '--helper', '--model', '--pcm-decoder', '--whisper-revision', '--output', '--repetitions', '--language', '--prompt-file'].includes(key)
        || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('usage: run-live-whisper-benchmark --manifest FILE --audio-dir DIR --helper FILE --model FILE --pcm-decoder FILE --whisper-revision SHA --output FILE [--repetitions N] [--language CODE] [--prompt-file FILE]');
    }
    if (values[key]) throw new Error(`duplicate option ${key}`);
    values[key] = args[i + 1];
  }
  for (const key of ['--manifest', '--audio-dir', '--helper', '--model', '--pcm-decoder', '--whisper-revision', '--output']) {
    if (!values[key]) throw new Error(`${key} is required`);
  }
  const repetitions = Number(values['--repetitions'] || 5);
  if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 20) {
    throw new RangeError('--repetitions must be an integer from 1 to 20');
  }
  const language = values['--language'] || 'zh';
  if (!/^(auto|[a-z]{2,3})$/.test(language) || Buffer.byteLength(language, 'utf8') > 8) {
    throw new TypeError('--language must be auto or a 2-3 letter lowercase Whisper language code');
  }
  return {
    manifest: values['--manifest'], audioDir: values['--audio-dir'], helper: values['--helper'],
    model: values['--model'], pcmDecoder: values['--pcm-decoder'], whisperRevision: values['--whisper-revision'], output: values['--output'], repetitions,
    language,
    promptFile: values['--prompt-file'] || null,
  };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function loadPrompt(promptFile) {
  if (!promptFile) return { text: '', metadata: { source: 'none', sha256: null, utf8Bytes: 0 } };
  const bytes = fs.readFileSync(promptFile);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new TypeError('prompt file must contain valid UTF-8');
  }
  if (!text.trim()) throw new TypeError('prompt file must not be empty or whitespace-only');
  if (text.includes('\0')) throw new TypeError('prompt file must not contain NUL characters');
  if (bytes.length > 1000) throw new RangeError('prompt file must be at most 1000 UTF-8 bytes');
  return {
    text,
    metadata: { source: 'file', sha256: sha256(bytes), utf8Bytes: bytes.length },
  };
}

function loadFixtures(manifestPath, audioDir, pcmDecoder) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest || !Array.isArray(manifest.records) || manifest.records.length === 0) {
    throw new TypeError('benchmark manifest must contain non-empty records');
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-speech-benchmark-'));
  try {
    const fixtures = manifest.records.map((record, index) => {
      if (!record || typeof record.file !== 'string' || path.basename(record.file) !== record.file
          || typeof record.reference !== 'string' || !record.reference.trim()
          || !Number.isInteger(record.bytes) || !/^[a-f0-9]{64}$/i.test(record.sha256 || '')) {
        throw new TypeError(`benchmark record ${index + 1} is malformed`);
      }
      const audioPath = path.join(audioDir, record.file);
      const bytes = fs.readFileSync(audioPath);
      if (bytes.length !== record.bytes || sha256(bytes) !== record.sha256.toLowerCase()) {
        throw new Error(`audio fixture ${record.file} does not match its size or SHA-256`);
      }
      const pcmPath = path.join(tempDir, `${index}.f32`);
      const pcm = execFileSync(pcmDecoder, [audioPath], { maxBuffer: 16 * 1024 * 1024 });
      if (pcm.length === 0 || pcm.length % 4 !== 0) throw new Error(`decoded PCM for ${record.file} is invalid`);
      fs.writeFileSync(pcmPath, pcm);
      return {
        file: record.file,
        reference: record.reference,
        pcmPath,
        sampleCount: pcm.length / 4,
        durationMs: pcm.length / 4 / SAMPLE_RATE * 1000,
      };
    });
    return { fixtures, tempDir, manifest };
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
}

function createFrameReader(child) {
  let remainder = Buffer.alloc(0);
  let closed = false;
  let streamError = null;
  let frames = [];
  const waiters = [];
  let stderr = '';
  let stderrLineRemainder = '';
  let metalDevicePickedLine = null;
  let metalGpuCommandBufferTimeNs = 0;
  let metalGpuCommandBufferSamples = 0;

  function captureStderrLine(line) {
    if (/ggml_metal_init: picking default device:/i.test(line)) metalDevicePickedLine = line.trim();
    const match = line.match(/FLOWMEET_METAL_GPU_COMMAND_BUFFER_NS=(\d+)/);
    if (match) {
      const value = Number(match[1]);
      if (Number.isSafeInteger(value) && value > 0) {
        metalGpuCommandBufferTimeNs += value;
        metalGpuCommandBufferSamples += 1;
      }
    }
  }

  child.stdout.on('data', chunk => {
    try {
      const decoded = decodeFrames(chunk, remainder);
      remainder = decoded.remainder;
      frames.push(...decoded.frames);
      for (let index = waiters.length - 1; index >= 0; index -= 1) {
        const waiter = waiters[index];
        const frameIndex = frames.findIndex(waiter.predicate);
        if (frameIndex >= 0) {
          const [frame] = frames.splice(frameIndex, 1);
          waiters.splice(index, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(frame);
        }
      }
    } catch (error) {
      streamError = error;
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
    }
  });
  child.stderr.on('data', chunk => {
    const text = chunk.toString('utf8');
    const lines = (stderrLineRemainder + text).split(/\r?\n/);
    stderrLineRemainder = lines.pop() || '';
    lines.forEach(captureStderrLine);
    stderr = (stderr + text).slice(-12000);
  });
  child.stdin.on('error', error => {
    streamError = error;
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  });
  child.on('error', error => {
    streamError = error;
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  });
  child.on('close', () => {
    if (stderrLineRemainder) captureStderrLine(stderrLineRemainder);
    closed = true;
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(streamError || new Error('native helper exited before completing the session'));
    }
  });

  return {
    get stderr() { return stderr; },
    get metalDevicePickedLine() { return metalDevicePickedLine; },
    get metalGpuCommandBufferTimeNs() { return metalGpuCommandBufferTimeNs; },
    get metalGpuCommandBufferSamples() { return metalGpuCommandBufferSamples; },
    waitFor(predicate, timeoutMs = 120000) {
      if (streamError) return Promise.reject(streamError);
      const frameIndex = frames.findIndex(predicate);
      if (frameIndex >= 0) return Promise.resolve(frames.splice(frameIndex, 1)[0]);
      if (closed) return Promise.reject(new Error('native helper exited before the expected event'));
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error(`native helper event timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
  };
}

function queueBuffer(stream, buffer) {
  if (stream.destroyed) throw new Error('native helper input closed unexpectedly');
  // The checked-in sample clips are short and the protocol caps each audio
  // frame at one second. Node preserves write order and flushes queued bytes
  // before end(), so we do not await drain while a child may be exiting.
  stream.write(buffer);
}

async function runClip({ helper, model, backend, fixture, language = 'zh', prompt = '', onReady = null }) {
  const startedAt = performance.now();
  const child = spawn(helper, [model, backend], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: backend === 'metal'
      ? { ...process.env, GGML_METAL_SHARED_BUFFERS_ENABLE: '1', FLOWMEET_METAL_RESOURCE_METRICS: '1' }
      : process.env,
  });
  const reader = createFrameReader(child);
  try {
    queueBuffer(child.stdin, encodeFrame('start', { language, prompt }));
    const ready = await reader.waitFor(frame => frame.type === 'ready' || frame.type === 'error');
    const readyAt = performance.now();
    if (ready.type === 'error') throw new Error(`native helper failed before decoding: ${ready.code || ready.message}`);
    if (typeof onReady === 'function') onReady(ready);

    const gpuTimeAtInferenceStartNs = reader.metalGpuCommandBufferTimeNs;
    const gpuSamplesAtInferenceStart = reader.metalGpuCommandBufferSamples;
    const pcm = fs.readFileSync(fixture.pcmPath);
    for (let start = 0; start < fixture.sampleCount; start += MAX_FRAME_SAMPLES) {
      const count = Math.min(MAX_FRAME_SAMPLES, fixture.sampleCount - start);
      const samples = new Float32Array(count);
      for (let index = 0; index < count; index += 1) samples[index] = pcm.readFloatLE((start + index) * 4);
      queueBuffer(child.stdin, encodeFrame('audio', {
        elapsedMs: Math.floor(start * 1000 / SAMPLE_RATE), samples,
      }));
    }
    queueBuffer(child.stdin, encodeFrame('stop'));
    const finalEvents = [];
    let completionEvent = null;
    for (;;) {
      const event = await reader.waitFor(frame => ['final', 'partial', 'complete', 'error'].includes(frame.type));
      if (event.type === 'error') throw new Error(`native helper inference failed: ${event.code || event.message}`);
      if (event.type === 'final') finalEvents.push(event);
      if (event.type === 'complete') {
        completionEvent = event;
        break;
      }
    }
    const completedAt = performance.now();
    const processExit = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('native helper did not exit after complete')); }, 5000);
      child.once('close', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`native helper exited with code ${code}`)); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
    });
    child.stdin.end();
    await processExit;
    const metalLogLines = backend === 'metal'
      ? reader.stderr.split(/\r?\n/).filter(line => /metal/i.test(line)).slice(-20)
      : [];
    const metalRuntimeConfirmed = backend === 'cpu' || Boolean(reader.metalDevicePickedLine);
    const inferenceWallMs = Number.isFinite(completionEvent?.inferenceWallMs)
      ? completionEvent.inferenceWallMs
      : completedAt - readyAt;
    const metalGpuCommandBufferSampleCount = reader.metalGpuCommandBufferSamples - gpuSamplesAtInferenceStart;
    const metalGpuCommandBufferTimeMs = backend === 'cpu' || metalGpuCommandBufferSampleCount > 0
      ? (reader.metalGpuCommandBufferTimeNs - gpuTimeAtInferenceStartNs) / 1e6
      : null;
    const text = finalEvents.map(event => event.text || '').join(' ').trim();
    return {
      success: true,
      backendRequested: backend,
      readyBackendRequestEcho: ready.backendRequested || null,
      metalLogLines,
      metalDevicePickedLine: reader.metalDevicePickedLine,
      metalRuntimeConfirmed,
      cpuMetricsAvailable: completionEvent?.cpuMetricsAvailable === true,
      cpuUserMs: Number.isFinite(completionEvent?.cpuUserMs) ? completionEvent.cpuUserMs : null,
      cpuSystemMs: Number.isFinite(completionEvent?.cpuSystemMs) ? completionEvent.cpuSystemMs : null,
      cpuTimeMs: Number.isFinite(completionEvent?.cpuTimeMs) ? completionEvent.cpuTimeMs : null,
      inferenceWallMs,
      logicalCpuCount: Number.isInteger(completionEvent?.logicalCpuCount) ? completionEvent.logicalCpuCount : null,
      cpuCoreEquivalentUtilizationPercent: Number.isFinite(completionEvent?.cpuCoreEquivalentUtilizationPercent)
        ? completionEvent.cpuCoreEquivalentUtilizationPercent : null,
      cpuCapacitySharePercent: Number.isFinite(completionEvent?.cpuCapacitySharePercent)
        ? completionEvent.cpuCapacitySharePercent : null,
      metalGpuCommandBufferTimeMs,
      metalGpuCommandBufferSampleCount,
      gpuBusyWallSharePercent: metalGpuCommandBufferTimeMs !== null && inferenceWallMs > 0
        ? metalGpuCommandBufferTimeMs / inferenceWallMs * 100 : null,
      gpuTelemetryAvailable: backend === 'cpu' || metalGpuCommandBufferSampleCount > 0,
      text,
      cer: characterErrorRate(fixture.reference, text),
      exactMatch: normalizeTranscript(fixture.reference) === normalizeTranscript(text),
      processStartToReadyMs: readyAt - startedAt,
      readyToCompleteMs: completedAt - readyAt,
      coldEndToEndMs: completedAt - startedAt,
      durationMs: fixture.durationMs,
      rtf: (completedAt - startedAt) / fixture.durationMs,
      stderr: reader.stderr,
    };
  } catch (error) {
    child.stdin.destroy();
    child.kill('SIGTERM');
    return {
      success: false,
      backendRequested: backend,
      error: error.message,
      signal: child.signalCode || null,
      durationMs: fixture.durationMs,
      stderr: reader.stderr,
    };
  }
}

function summarize(rows, repetitions, fixtureCount) {
  const output = {};
  for (const backend of ['cpu', 'metal']) {
    const selected = rows.filter(row => row.backend === backend);
    const completeReps = [];
    const resourceCompleteReps = [];
    for (let rep = 1; rep <= repetitions; rep += 1) {
      const repRows = selected.filter(row => row.rep === rep);
      if (repRows.length !== fixtureCount || repRows.some(row => !row.success
          || (backend === 'metal' && !row.metalRuntimeConfirmed))) continue;
      const referenceChars = repRows.reduce((total, row) => total + [...normalizeTranscript(row.reference)].length, 0);
      const weightedErrors = repRows.reduce((total, row) => total + row.cer * [...normalizeTranscript(row.reference)].length, 0);
      const audioMs = repRows.reduce((total, row) => total + row.durationMs, 0);
      const totalMs = repRows.reduce((total, row) => total + row.coldEndToEndMs, 0);
      completeReps.push({
        rep,
        weightedCer: referenceChars ? weightedErrors / referenceChars : null,
        exactMatchRate: repRows.filter(row => row.exactMatch).length / fixtureCount,
        corpusWallMs: totalMs,
        corpusRtf: totalMs / audioMs,
      });
      const resourceMetricsAvailable = repRows.every(row => row.cpuMetricsAvailable === true
        && Number.isFinite(row.cpuTimeMs)
        && Number.isFinite(row.cpuUserMs)
        && Number.isFinite(row.cpuSystemMs)
        && Number.isFinite(row.inferenceWallMs)
        && Number.isInteger(row.logicalCpuCount)
        && row.inferenceWallMs > 0
        && (backend === 'cpu' || row.gpuTelemetryAvailable === true));
      if (resourceMetricsAvailable) {
        const inferenceWallMs = repRows.reduce((total, row) => total + row.inferenceWallMs, 0);
        const cpuTimeMs = repRows.reduce((total, row) => total + row.cpuTimeMs, 0);
        const logicalCpuCount = repRows.reduce((total, row) => total + row.logicalCpuCount, 0) / fixtureCount;
        const gpuCommandBufferTimeMs = repRows.reduce((total, row) => total + (row.metalGpuCommandBufferTimeMs || 0), 0);
        resourceCompleteReps.push({
          rep,
          cpuUserMs: repRows.reduce((total, row) => total + row.cpuUserMs, 0),
          cpuSystemMs: repRows.reduce((total, row) => total + row.cpuSystemMs, 0),
          cpuTimeMs,
          inferenceWallMs,
          cpuCoreEquivalentUtilizationPercent: cpuTimeMs / inferenceWallMs * 100,
          cpuCapacitySharePercent: logicalCpuCount > 0 ? cpuTimeMs / inferenceWallMs / logicalCpuCount * 100 : null,
          gpuCommandBufferTimeMs,
          gpuBusyWallSharePercent: gpuCommandBufferTimeMs / inferenceWallMs * 100,
        });
      }
    }
    const metric = key => completeReps.length ? summarizeRuns(completeReps.map(row => row[key])) : null;
    const resourceMetric = key => resourceCompleteReps.length
      ? summarizeRuns(resourceCompleteReps.map(row => row[key])) : null;
    output[backend] = {
      attempted: selected.length,
      successful: selected.filter(row => row.success).length,
      failed: selected.filter(row => !row.success).length,
      confirmedRuntime: selected.filter(row => row.success && (backend === 'cpu' || row.metalRuntimeConfirmed)).length,
      successfulButUnconfirmed: selected.filter(row => row.success && backend === 'metal' && !row.metalRuntimeConfirmed).length,
      completeRepetitions: completeReps.length,
      weightedCerByRepetition: metric('weightedCer'),
      exactMatchRateByRepetition: metric('exactMatchRate'),
      corpusWallMsByRepetition: metric('corpusWallMs'),
      corpusRtfByRepetition: metric('corpusRtf'),
      resourceCompleteRepetitions: resourceCompleteReps.length,
      cpuUserMsByRepetition: resourceMetric('cpuUserMs'),
      cpuSystemMsByRepetition: resourceMetric('cpuSystemMs'),
      cpuTimeMsByRepetition: resourceMetric('cpuTimeMs'),
      cpuCoreEquivalentUtilizationPercentByRepetition: resourceMetric('cpuCoreEquivalentUtilizationPercent'),
      cpuCapacitySharePercentByRepetition: resourceMetric('cpuCapacitySharePercent'),
      gpuCommandBufferTimeMsByRepetition: resourceMetric('gpuCommandBufferTimeMs'),
      gpuBusyWallSharePercentByRepetition: resourceMetric('gpuBusyWallSharePercent'),
      resourceRepetitions: resourceCompleteReps,
      repetitions: completeReps,
    };
  }
  return output;
}

function runnerMetadata(env = process.env) {
  const isGitHubActions = env.GITHUB_ACTIONS === 'true';
  return {
    name: env.RUNNER_NAME || null,
    os: env.RUNNER_OS || null,
    imageOS: env.ImageOS || null,
    imageVersion: env.ImageVersion || null,
    environment: isGitHubActions
      ? 'GitHub-hosted runner VM; not a user-owned physical Mac.'
      : 'Environment class not inferred; confirm independently.',
  };
}

async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  const prompt = loadPrompt(options.promptFile);
  const { fixtures, tempDir, manifest } = loadFixtures(options.manifest, options.audioDir, options.pcmDecoder);
  const rows = [];
  try {
    for (let rep = 1; rep <= options.repetitions; rep += 1) {
      const backends = rep % 2 ? ['cpu', 'metal'] : ['metal', 'cpu'];
      for (const backend of backends) {
        for (const fixture of fixtures) {
          const result = await runClip({ ...options, prompt: prompt.text, backend, fixture });
          rows.push({ rep, backend, file: fixture.file, reference: fixture.reference, ...result });
          process.stdout.write(`${backend} rep ${rep} ${fixture.file}: ${result.success ? `${result.coldEndToEndMs.toFixed(0)}ms` : `FAILED ${result.error}`}\n`);
        }
      }
    }
    const modelHash = sha256(fs.readFileSync(options.model));
    const result = {
      schemaVersion: 3,
      recordedAt: new Date().toISOString(),
      device: {
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        osVersion: execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
        cpuBrand: (() => { try { return execFileSync('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim(); } catch { return null; } })(),
      },
      runner: runnerMetadata(),
      engine: { name: 'Flowmeet live whisper helper', whisperCppRevision: options.whisperRevision },
      model: { file: path.basename(options.model), sha256: modelHash },
      dataset: { ...manifest, fixtureCount: fixtures.length },
      method: {
        repetitions: options.repetitions,
        language: options.language,
        prompt: prompt.metadata,
        backendOrder: 'Alternates CPU→Metal and Metal→CPU by corpus repetition.',
        timing: 'Cold end-to-end includes helper process startup, model load, PCM transfer, inference, and final event. MP3 decode to PCM is done before timing.',
        crossArchitectureComparison: `The paired macos-15-intel and macos-15 VM artifacts use the same live helper protocol, engine revision (${options.whisperRevision}), model, fixtures, and repetitions. They are hosted VM results, not physical Mac comparisons. Do not compare directly with the earlier physical Intel CLI pilot, which used whisper.cpp c331e9ca30b539cb5104150cabd654b6d6cd011c.`,
        resourceMetrics: {
          cpu: 'Per-helper getrusage user/system CPU time inside whisper_full. CPU core-equivalent utilization is CPU time divided by inference wall time; CPU capacity share additionally divides by logical processor count.',
          gpu: 'Summed Metal command-buffer GPUStartTime-to-GPUEndTime duration from the pinned ggml-metal backend. Its ratio to helper inference wall time is a helper GPU busy-time proxy, not whole-device GPU utilization.',
        },
      },
      summary: summarize(rows, options.repetitions, fixtures.length),
      rows,
    };
    fs.mkdirSync(path.dirname(path.resolve(options.output)), { recursive: true });
    fs.writeFileSync(options.output, `${JSON.stringify(result, null, 2)}\n`);
    const cpu = result.summary.cpu;
    if (cpu.successful !== cpu.attempted || cpu.completeRepetitions !== options.repetitions
        || cpu.resourceCompleteRepetitions !== options.repetitions) {
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`live Whisper benchmark: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, loadFixtures, loadPrompt, runClip, summarize, runnerMetadata };
