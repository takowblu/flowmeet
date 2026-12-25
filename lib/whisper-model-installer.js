'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MODEL_FILE = 'ggml-base-q5_1.bin';
const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-base-q5_1.bin';
const MODEL_SHA256 = '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898';
const MODEL_APPROX_BYTES = 60_000_000;

function sha256File(filename) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filename));
  return hash.digest('hex');
}

async function ensureWhisperModel({
  modelPath,
  approved = false,
  fetchImpl = globalThis.fetch,
  url = MODEL_URL,
  expectedSha256 = MODEL_SHA256,
  onStatus = () => {},
  signal,
} = {}) {
  if (typeof modelPath !== 'string' || modelPath.length === 0) throw new Error('A model destination is required.');
  if (typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required.');

  if (fs.existsSync(modelPath)) {
    try {
      if (sha256File(modelPath) === expectedSha256) return { status: 'ready', path: modelPath };
    } catch {}
    if (!approved) return { status: 'integrity-failed', path: modelPath };
  } else if (!approved) {
    return { status: 'needs-download', path: modelPath };
  }

  const directory = path.dirname(modelPath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const tempPath = path.join(directory, `.${path.basename(modelPath)}.${process.pid}.${crypto.randomUUID()}.partial`);
  let handle;
  try {
    handle = await fs.promises.open(tempPath, 'wx', 0o600);
    await handle.close();
    handle = null;
    onStatus({ status: 'downloading', approximateBytes: MODEL_APPROX_BYTES });
    const downloadSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(180_000)])
      : AbortSignal.timeout(180_000);
    const response = await fetchImpl(url, { redirect: 'follow', signal: downloadSignal });
    if (!response.ok || !response.body) throw new Error(`Model download returned HTTP ${response.status}.`);
    const hash = crypto.createHash('sha256');
    let receivedBytes = 0;
    const meter = new Transform({
      transform(chunk, _encoding, callback) {
        receivedBytes += chunk.length;
        if (receivedBytes > 100_000_000) return callback(new Error('Model download exceeded the 100 MB safety limit.'));
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    const { Readable } = require('node:stream');
    await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(tempPath, { flags: 'w', mode: 0o600 }), { signal: downloadSignal });
    if (hash.digest('hex') !== expectedSha256) throw new Error('Downloaded model SHA-256 did not match the pinned release.');
    await fs.promises.rename(tempPath, modelPath);
    return { status: 'ready', path: modelPath };
  } catch (error) {
    try { await fs.promises.rm(tempPath, { force: true }); } catch {}
    return { status: error.message.includes('SHA-256') ? 'integrity-failed' : 'download-failed', path: modelPath, error };
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

module.exports = { MODEL_FILE, MODEL_URL, MODEL_SHA256, MODEL_APPROX_BYTES, ensureWhisperModel };
