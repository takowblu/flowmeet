const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');

// Replace the startup calls with a test harness, keeping the actual IndexedDB
// transaction handlers, recording queue, save paths and ZIP builder.
function recording({ hostname = 'example.github.io', failures = [], request = async () => {} } = {}) {
  const writes = [], saved = [], downloads = [], warnings = [], handlers = {};
  let delays = 0;
  const db = {
    transaction() {
      const tx = { objectStore: () => ({
        put(item) {
          writes.push(item.sequence);
          const failure = failures.shift();
          queueMicrotask(() => {
            if (failure) {
              tx.error = new DOMException('write failed', failure);
              tx.onabort();
            } else {
              saved.push(item);
              tx.oncomplete();
            }
          });
        }
      }) };
      return tx;
    }
  };
  const context = {
    Blob, TextEncoder, clearInterval, location: { hostname }, navigator: {},
    window: { addEventListener(name, fn) { handlers[name] = fn; } },
    document: { querySelector() { return null; }, addEventListener() {} },
    console: { warn() {} }, crypto: { randomUUID:()=>`session-${Math.random()}` },
    setTimeout(fn) {
      if (++delays > 3) throw Error('recording queue still retrying');
      queueMicrotask(fn);
    },
    db, saved, request, downloads, warnings
  };
  vm.runInNewContext(source.replace("  render();\n  void api('/api/speech/capabilities').then(({speech})=>{state.nativeWhisperAvailable=!!speech?.engines?.whisperNative?.available;state.nativeLiveStreamingAvailable=!!speech?.engines?.whisperNative?.liveStreaming?.available;if(state.route?.page==='meeting')renderMeeting(state.route);}).catch(()=>{});\n  void resumePendingAsr();", `
    openRecordingDB = async () => db;
    localAllRecordingChunks = async () => saved.slice();
    localAll = async name => name === 'meetings' ? [state.meeting] : [];
    chooseExportAudio = async () => true;
    downloadBlob = blob => downloads.push(blob);
    toast = message => warnings.push(message);
    renderMeeting = render = refresh = () => {};
    api = request;
    globalThis.app = { state, persistRecordingChunkUntilSaved, finishMeeting, exportBackup, exportMeeting, handleUnexpectedRecordingEnd, uploadPendingRecording, startLiveTranscriptionCapture };
  `), context);
  const app = context.app;
  const { state } = app;
  state.meeting = { id: 'm', title: 'meeting', status: 'live' };
  state.recorder = { state: 'inactive', mimeType: 'audio/webm' };
  state.sessionRecordingId = 'recording';
  function enqueue(text) {
    const n = state.chunkSequence++;
    state.chunkPersist = state.chunkPersist.then(() =>
      app.persistRecordingChunkUntilSaved('m', new Blob([text]), n, n * 1000, 0));
  }
  return { ...app, writes, downloads, warnings, handlers, enqueue, context };
}

test('quota failure releases stop and both exports, retaining the ordered tail until save succeeds', async () => {
  const calls = [];
  let full = true;
  const app = recording({
    failures: [null, ...Array(6).fill('QuotaExceededError')],
    async request(path, options) {
      calls.push(options.body instanceof Blob ? await options.body.text() : path);
      if (full) throw new DOMException('full', 'QuotaExceededError');
    }
  });
  ['head', 'middle', 'tail'].forEach(app.enqueue);
  await app.state.chunkPersist;
  assert.deepEqual(app.writes, [0, 1]);
  assert.match(app.warnings.join(' '), /空間不足.*匯出/);
  await app.finishMeeting();
  assert.equal(app.state.recorder, null);
  assert.equal(app.state.saving, false);
  assert.deepEqual(calls, ['headmiddletail']);
  assert.ok(app.state.pendingAudio);
  const shouldWarn = () => {
    let prevented = false;
    app.handlers.beforeunload({ preventDefault() { prevented = true; } });
    return prevented;
  };
  assert.equal(shouldWarn(), true);
  await app.exportBackup();
  await app.exportMeeting('m');
  assert.equal(app.downloads.length, 4);
  for (const i of [0, 2]) {
    const { recordingArchive } = JSON.parse(await app.downloads[i].text());
    assert.deepEqual(recordingArchive.chunks.map(c => c.sequence), [0, 1, 2]);
    assert.match(await app.downloads[i + 1].text(), /head.*middle.*tail/s);
  }
  full = false;
  await app.finishMeeting();
  assert.deepEqual(calls, ['headmiddletail', 'headmiddletail', '/api/meetings/m/finish']);
  assert.equal(shouldWarn(), false);
  assert.equal(app.state.chunks.length, 0);
});

test('native token setup failure falls back to browser ASR without stopping the recording', async () => {
  const app=recording();
  let workerStarted=false;
  class Worker { postMessage() {} terminate() {} }
  class AudioContext {
    constructor(){this.audioWorklet={addModule:async()=>{}};}
    createMediaStreamSource(){return {connect(){},disconnect(){}};}
    async resume() {}
    async close() {}
  }
  class AudioWorkletNode {
    constructor(){this.port={postMessage(){},addEventListener(){},removeEventListener(){}};}
    connect() {}
    disconnect() {}
  }
  const workerProvider={isNative:false,start(){workerStarted=true;},pushAudio(){return true;},stop(){return true;},cancel(){return true;},close(){}};
  app.context.Worker=Worker;
  app.context.AudioContext=AudioContext;
  app.context.AudioWorkletNode=AudioWorkletNode;
  app.context.window.AudioContext=AudioContext;
  app.context.window.AudioWorkletNode=AudioWorkletNode;
  app.context.window.FlowmeetLiveAsr={
    async createNativeProvider(){throw new Error('token setup failed');},
    createWorkerProvider(){return workerProvider;},
    async createNativeOrWorkerProvider({createNativeProvider,createWorkerProvider,onNativeFailure}){
      try{return await createNativeProvider();}catch(error){onNativeFailure(error);return createWorkerProvider();}
    },
  };
  app.state.stream={};
  app.state.nativeLiveStreamingAvailable=true;
  assert.equal(await app.startLiveTranscriptionCapture('recording'),true);
  assert.equal(workerStarted,true);
  assert.equal(app.state.recorder.state,'inactive');
  assert.equal(app.state.nativeLiveStreamingAvailable,false);
});

test('a transient failure retries and subsequent chunks still persist', async () => {
  const app = recording({ failures: ['AbortError'] });
  app.enqueue('a');
  app.enqueue('b');
  await app.state.chunkPersist;
  assert.deepEqual(app.writes, [0, 0, 1]);
  assert.equal(app.state.chunks.length, 0);
});

test('persistent write errors are bounded and local server commit waits for every chunk', async () => {
  const calls = [];
  let failOnce = true;
  const app = recording({
    hostname: 'localhost', failures: Array(8).fill('UnknownError'),
    async request(path, { headers }) {
      const index = headers?.['x-audio-chunk-index'];
      calls.push(index ?? path.split('/').at(-1));
      if (index === '1' && failOnce) {
        failOnce = false;
        throw Error('offline');
      }
    }
  });
  app.enqueue('a');
  app.enqueue('b');
  await app.state.chunkPersist;
  assert.deepEqual(app.writes, [0, 0, 0]);
  await app.finishMeeting();
  assert.deepEqual(calls, ['0', '1']);
  await app.finishMeeting();
  assert.deepEqual(calls, ['0', '1', '1', 'commit', 'finish']);
  assert.equal(app.state.chunks.length, 0);
});

test('interrupted recording retains its tail and concurrent retries share one upload', async () => {
  const calls = [];
  let offline = true;
  const app = recording({
    hostname: 'localhost', failures: ['QuotaExceededError'],
    async request(path, { headers }) {
      if (offline) throw Error('offline');
      calls.push(headers['x-audio-chunk-index'] ?? path.split('/').at(-1));
    }
  });
  ['a', 'b', 'c'].forEach(app.enqueue);
  await app.handleUnexpectedRecordingEnd(app.state.recorder, 'interrupted');
  assert.ok(app.state.pendingAudio);
  assert.equal(app.state.recorder, null);
  offline = false;
  await Promise.all([app.uploadPendingRecording(), app.uploadPendingRecording()]);
  assert.deepEqual(calls, ['0', '1', '2', 'commit']);
  assert.equal(app.state.pendingAudio, null);
});
