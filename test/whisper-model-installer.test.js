'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ensureWhisperModel } = require('../lib/whisper-model-installer');

function testDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-model-installer-'));
}

test('model installer does not download before explicit approval', async () => {
  const root = testDirectory();
  const modelPath = path.join(root, 'models', 'model.bin');
  let calls = 0;
  try {
    const result = await ensureWhisperModel({ modelPath, expectedSha256: 'unused', fetchImpl: async () => { calls += 1; } });
    assert.equal(result.status, 'needs-download');
    assert.equal(calls, 0);
    assert.equal(fs.existsSync(modelPath), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('model installer verifies bytes and atomically publishes the approved download', async () => {
  const root = testDirectory();
  const modelPath = path.join(root, 'models', 'model.bin');
  const content = Buffer.from('verified model fixture');
  const expectedSha256 = crypto.createHash('sha256').update(content).digest('hex');
  const states = [];
  let calls = 0;
  try {
    const result = await ensureWhisperModel({
      modelPath,
      approved: true,
      expectedSha256,
      fetchImpl: async () => { calls += 1; return new Response(content); },
      onStatus: state => states.push(state),
    });
    assert.equal(result.status, 'ready');
    assert.deepEqual(fs.readFileSync(modelPath), content);
    assert.deepEqual(states.map(state => state.status), ['downloading']);
    assert.equal(fs.readdirSync(path.dirname(modelPath)).some(name => name.endsWith('.partial')), false);
    const existing = await ensureWhisperModel({ modelPath, expectedSha256, fetchImpl: async () => { calls += 1; } });
    assert.equal(existing.status, 'ready');
    assert.equal(calls, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('model hash mismatch removes the partial and preserves an existing model', async () => {
  const root = testDirectory();
  const modelPath = path.join(root, 'models', 'model.bin');
  fs.mkdirSync(path.dirname(modelPath), { recursive: true });
  fs.writeFileSync(modelPath, 'previous file');
  const content = Buffer.from('wrong model bytes');
  try {
    const result = await ensureWhisperModel({ modelPath, approved: true, expectedSha256: '0'.repeat(64), fetchImpl: async () => new Response(content) });
    assert.equal(result.status, 'integrity-failed');
    assert.equal(fs.readFileSync(modelPath, 'utf8'), 'previous file');
    assert.deepEqual(fs.readdirSync(path.dirname(modelPath)), ['model.bin']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('model network failure leaves no partial file and reports retryable status', async () => {
  const root = testDirectory();
  const modelPath = path.join(root, 'models', 'model.bin');
  try {
    const result = await ensureWhisperModel({ modelPath, approved: true, expectedSha256: 'unused', fetchImpl: async () => { throw new Error('offline'); } });
    assert.equal(result.status, 'download-failed');
    assert.equal(fs.existsSync(modelPath), false);
    assert.deepEqual(fs.readdirSync(path.dirname(modelPath)), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
