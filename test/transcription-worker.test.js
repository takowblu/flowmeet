const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class FakeStore {
  constructor() {
    this.rows = new Map();
    this.indexNames = { contains: () => true };
  }
  createIndex() {}
  put(value, transaction = this.transaction) {
    this.rows.set(value.id, value);
    this.changed(transaction);
  }
  get(id) {
    const request = {};
    setImmediate(() => { request.result = this.rows.get(id); request.onsuccess?.(); });
    return request;
  }
  index() { return { openCursor: (range) => this.openCursor(range) }; }
  openCursor(range) {
    const request = {};
    const key = range?.value;
    const rows = [...this.rows.values()].filter((row) => key === undefined || row.meetingId === key);
    let index = 0;
    const deliver = () => {
      const row = rows[index];
      request.result = row ? { value: row, continue: () => { index += 1; setImmediate(deliver); } } : null;
      request.onsuccess?.();
    };
    setImmediate(deliver);
    return request;
  }
  changed(transaction) { setImmediate(() => transaction.oncomplete?.()); }
  attach(transaction) { this.transaction = transaction; }
}

class FakeDatabase {
  constructor() {
    this.stores = new Map();
    this.objectStoreNames = { contains: (name) => this.stores.has(name) };
  }
  createObjectStore(name) {
    const store = new FakeStore();
    this.stores.set(name, store);
    return store;
  }
  transaction(name) {
    const names = Array.isArray(name) ? name : [name];
    const transaction = {
      objectStore: (storeName) => {
        const store = this.stores.get(storeName);
        if (!store) return undefined;
        return {
          put: (value) => store.put(value, transaction),
          get: (id) => store.get(id),
          openCursor: (range) => store.openCursor(range),
          index: (name) => store.index(name),
        };
      },
    };
    for (const storeName of names) this.stores.get(storeName)?.attach(transaction);
    return transaction;
  }
}

function makeWorker(acknowledgeOnAttempt) {
  const messages = [];
  let windowAttempts = 0;
  const self = {
    navigator: {},
    postMessage(message) {
      messages.push(message);
      if (message.type === 'stream-window-result') {
        windowAttempts += 1;
        if (acknowledgeOnAttempt === true || acknowledgeOnAttempt === windowAttempts) {
          setImmediate(() => self.onmessage({ data: {
            type: 'stream-window-ack',
            sessionId: message.sessionId,
            windowId: message.windowId,
            success: true,
          } }));
        }
      }
    },
  };
  const database = new FakeDatabase();
  const indexedDB = {
    open() {
      const request = {};
      setImmediate(() => {
        request.result = database;
        request.transaction = { objectStore: (name) => database.stores.get(name) };
        request.onupgradeneeded?.();
        setImmediate(() => request.onsuccess?.());
      });
      return request;
    },
  };
  const keyRange = { only: (value) => ({ value }) };
  let source = fs.readFileSync(path.join(__dirname, '..', 'public', 'transcription-worker.js'), 'utf8');
  source = source.replace(/^import \{ pipeline, env \} from .*;\s*$/m, '');
  source = source.replace('const STREAM_ACK_TIMEOUT_MS = 15000;', 'const STREAM_ACK_TIMEOUT_MS = 30;');
  const context = vm.createContext({
    self,
    indexedDB,
    IDBKeyRange: keyRange,
    Float32Array,
    Map,
    Date,
    Math,
    setTimeout,
    clearTimeout,
    setImmediate,
    Promise,
    console,
    env: {},
    pipeline: async () => async () => ({ chunks: [{ text: '測試逐字稿', timestamp: [0, 1] }] }),
  });
  vm.runInContext(source, context, { filename: 'transcription-worker.js' });
  return { context, database, messages, attempts: () => windowAttempts };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('Timed out waiting for the worker result.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('retries a persisted ASR window when the UI does not acknowledge the first result', async () => {
  const worker = makeWorker(2);
  await worker.context.self.onmessage({ data: {
    type: 'stream-start', sessionId: 'session-one', meetingId: 'meeting-one', recordingId: 'recording-one', baseOffsetMs: 0,
  } });
  await worker.context.self.onmessage({ data: {
    type: 'stream-audio', sessionId: 'session-one', samples: new Float32Array(12 * 16000).fill(0.01), elapsedMs: 12000,
  } });
  await worker.context.self.onmessage({ data: { type: 'stream-stop', sessionId: 'session-one' } });

  await waitFor(() => worker.messages.some((message) => message.type === 'stream-complete'));
  assert.equal(worker.attempts(), 2);
  assert.equal(worker.messages.filter((message) => message.type === 'stream-window-result').length, 2);
  assert.equal(worker.messages.at(-1).type, 'stream-complete');
  const stored = [...worker.database.stores.get('asrWindows').rows.values()];
  assert.equal(stored.length, 1);
  assert.equal(stored[0].status, 'transcript_saved');
});

test('processes a later closed ASR session while an earlier session remains open', async () => {
  const worker = makeWorker(true);
  await worker.context.self.onmessage({ data: {
    type: 'stream-start', sessionId: 'session-open', meetingId: 'meeting-open', recordingId: 'recording-open', baseOffsetMs: 0,
  } });
  await worker.context.self.onmessage({ data: {
    type: 'stream-start', sessionId: 'session-closed', meetingId: 'meeting-closed', recordingId: 'recording-closed', baseOffsetMs: 0,
  } });
  for (const sessionId of ['session-open', 'session-closed']) {
    await worker.context.self.onmessage({ data: {
      type: 'stream-audio', sessionId, samples: new Float32Array(12 * 16000).fill(0.01), elapsedMs: 12000,
    } });
  }
  await worker.context.self.onmessage({ data: { type: 'stream-stop', sessionId: 'session-closed' } });

  await waitFor(() => worker.messages.some((message) => message.type === 'stream-complete' && message.sessionId === 'session-closed'));
  assert.equal(worker.messages.some((message) => message.type === 'stream-complete' && message.sessionId === 'session-open'), false);
  assert.equal(worker.messages.filter((message) => message.type === 'stream-window-result').length, 2);
});
