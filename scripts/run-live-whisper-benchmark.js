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
    if (!['--manifest', '--audio-dir', '--helper', '--model', '--pcm-decoder', '--whisper-revision', '--output', '--repetitions'].includes(key)
        || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('usage: run-live-whisper-benchmark --manifest FILE --audio-dir DIR --helper FILE --model FILE --pcm-decoder FILE --whisper-revision SHA --output FILE [--repetitions N]');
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
  return {
    manifest: values['--manifest'], audioDir: values['--audio-dir'], helper: values['--helper'],
    model: values['--model'], pcmDecoder: values['--pcm-decoder'], whisperRevision: values['--whisper-revision'], output: values['--output'], repetitions,
  };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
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
    const picked = lines.find(line => /ggml_metal_init: picking default device:/i.test(line));
    if (picked) metalDevicePickedLine = picked.trim();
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
    if (!metalDevicePickedLine && /ggml_metal_init: picking default device:/i.test(stderrLineRemainder)) {
      metalDevicePickedLine = stderrLineRemainder.trim();
    }
    closed = true;
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(streamError || new Error('native helper exited before completing the session'));
    }
  });

  return {
    get stderr() { return stderr; },
    get metalDevicePickedLine() { return metalDevicePickedLine; },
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

async function runClip({ helper, model, backend, fixture }) {
  const startedAt = performance.now();
  const child = spawn(helper, [model, backend], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: backend === 'metal' ? { ...process.env, GGML_METAL_SHARED_BUFFERS_ENABLE: '1' } : process.env,
  });
  const reader = createFrameReader(child);
  try {
    queueBuffer(child.stdin, encodeFrame('start', { language: 'zh', prompt: '' }));
    const ready = await reader.waitFor(frame => frame.type === 'ready' || frame.type === 'error');
    const readyAt = performance.now();
    if (ready.type === 'error') throw new Error(`native helper failed before decoding: ${ready.code || ready.message}`);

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
    for (;;) {
      const event = await reader.waitFor(frame => ['final', 'partial', 'complete', 'error'].includes(frame.type));
      if (event.type === 'error') throw new Error(`native helper inference failed: ${event.code || event.message}`);
      if (event.type === 'final') finalEvents.push(event);
      if (event.type === 'complete') break;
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
    const text = finalEvents.map(event => event.text || '').join(' ').trim();
    return {
      success: true,
      backendRequested: backend,
      readyBackendRequestEcho: ready.backendRequested || null,
      metalLogLines,
      metalDevicePickedLine: reader.metalDevicePickedLine,
      metalRuntimeConfirmed,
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
    }
    const metric = key => completeReps.length ? summarizeRuns(completeReps.map(row => row[key])) : null;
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
      repetitions: completeReps,
    };
  }
  return output;
}

async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  const { fixtures, tempDir, manifest } = loadFixtures(options.manifest, options.audioDir, options.pcmDecoder);
  const rows = [];
  try {
    for (let rep = 1; rep <= options.repetitions; rep += 1) {
      const backends = rep % 2 ? ['cpu', 'metal'] : ['metal', 'cpu'];
      for (const backend of backends) {
        for (const fixture of fixtures) {
          const result = await runClip({ ...options, backend, fixture });
          rows.push({ rep, backend, file: fixture.file, reference: fixture.reference, ...result });
          process.stdout.write(`${backend} rep ${rep} ${fixture.file}: ${result.success ? `${result.coldEndToEndMs.toFixed(0)}ms` : `FAILED ${result.error}`}\n`);
        }
      }
    }
    const modelHash = sha256(fs.readFileSync(options.model));
    const result = {
      schemaVersion: 1,
      recordedAt: new Date().toISOString(),
      device: {
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        osVersion: execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
        cpuBrand: (() => { try { return execFileSync('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim(); } catch { return null; } })(),
      },
      runner: {
        name: process.env.RUNNER_NAME || null,
        os: process.env.RUNNER_OS || null,
        imageOS: process.env.ImageOS || null,
        imageVersion: process.env.ImageVersion || null,
        environment: 'GitHub-hosted runner VM; not a user-owned physical Mac.',
      },
      engine: { name: 'Flowmeet live whisper helper', whisperCppRevision: options.whisperRevision },
      model: { file: path.basename(options.model), sha256: modelHash },
      dataset: { ...manifest, fixtureCount: fixtures.length },
      method: {
        repetitions: options.repetitions,
        backendOrder: 'Alternates CPU→Metal and Metal→CPU by corpus repetition.',
        timing: 'Cold end-to-end includes helper process startup, model load, PCM transfer, inference, and final event. MP3 decode to PCM is done before timing.',
        crossArchitectureComparison: `Not a controlled cross-machine comparison: this run uses the live helper protocol and a GitHub-hosted VM; the Intel pilot used a fresh-process CLI on physical hardware. The Intel CLI revision was c331e9ca30b539cb5104150cabd654b6d6cd011c; this run uses ${options.whisperRevision}.`,
        energy: 'Not measured; hosted CI runners do not expose a valid battery-energy measurement.',
      },
      summary: summarize(rows, options.repetitions, fixtures.length),
      rows,
    };
    fs.mkdirSync(path.dirname(path.resolve(options.output)), { recursive: true });
    fs.writeFileSync(options.output, `${JSON.stringify(result, null, 2)}\n`);
    const cpu = result.summary.cpu;
    if (cpu.successful !== cpu.attempted || cpu.completeRepetitions !== options.repetitions) {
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

module.exports = { parseArgs, loadFixtures, runClip, summarize };
