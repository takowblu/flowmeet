const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkerProvider, createNativeProvider, createNativeOrWorkerProvider, contract, nativeLiveCapability } = require('../public/live-asr-provider');

function fakeWorker() {
  const calls = [];
  return { calls, postMessage(message, transfer = []) { calls.push({ message, transfer }); } };
}

function companionSessionStorage(token = 'companion-secret') {
  return { getItem(key) { return key === 'flowmeet.localSessionToken' ? token : null; } };
}

test('browser Worker adapter exposes the transport-neutral lifecycle and truthful native capability', () => {
  assert.deepEqual(contract, ['start', 'pushAudio', 'acknowledgeWindow', 'stop', 'cancel', 'resumePending', 'close']);
  assert.deepEqual(nativeLiveCapability, { available: false, reason: 'native_live_helper_unavailable' });
});

test('Worker adapter starts, transfers PCM, acknowledges, stops and resumes a session', () => {
  const worker = fakeWorker();
  const provider = createWorkerProvider(worker);
  provider.start({ sessionId: 's1', meetingId: 'm1', recordingId: 'r1', baseOffsetMs: 500 });
  const samples = new Float32Array([0.1, 0.2]);
  provider.pushAudio({ sessionId: 's1', samples, elapsedMs: 700 });
  provider.acknowledgeWindow({ sessionId: 's1', windowId: 'w1', success: true });
  provider.stop('s1');
  provider.resumePending();
  assert.deepEqual(worker.calls.map(({ message }) => message.type), [
    'stream-start', 'stream-audio', 'stream-window-ack', 'stream-stop', 'stream-resume',
  ]);
  assert.equal(worker.calls[1].message.samples, samples);
  assert.deepEqual(worker.calls[1].transfer, [samples.buffer]);
  assert.equal(provider.pushAudio({ sessionId: 's1', samples: new Float32Array([0]), elapsedMs: 800 }), false);
  provider.close();
  assert.throws(() => provider.resumePending(), /closed/);
});

test('Worker adapter rejects duplicate sessions and malformed audio', () => {
  const provider = createWorkerProvider(fakeWorker());
  provider.start({ sessionId: 's1', meetingId: 'm1', recordingId: 'r1' });
  assert.throws(() => provider.start({ sessionId: 's1', meetingId: 'm1', recordingId: 'r1' }), /already started/);
  assert.throws(() => provider.pushAudio({ sessionId: 's1', samples: new ArrayBuffer(8) }), /Float32 PCM/);
});

test('cancelling a session stops new PCM while the worker preserves durable windows', () => {
  const worker = fakeWorker();
  const provider = createWorkerProvider(worker);
  provider.start({ sessionId: 's1', meetingId: 'm1', recordingId: 'r1' });
  assert.equal(provider.cancel('s1'), true);
  assert.equal(provider.cancel('s1'), false);
  assert.equal(provider.pushAudio({ sessionId: 's1', samples: new Float32Array([0]), elapsedMs: 1 }), false);
  assert.deepEqual(worker.calls.map(({ message }) => message.type), ['stream-start', 'stream-cancel']);
});

test('native adapter uses a same-origin token, rebases audio and emits absolute final timestamps', async () => {
  const requests = [], messages = [];
  const encoder = new TextEncoder();
  const eventBlock = [
    { type:'ready' },
    { type:'partial', text:'draft' },
    { type:'final', timestampMs:1200, endMs:1800, text:'done' },
    { type:'complete' },
  ].map((event) => `data:${JSON.stringify(event)}\n\n`).join('');
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });
    if (url === '/api/live/token') return { ok:true, json:async()=>({token:'session-secret'}) };
    if (url === '/api/live/sessions') return { ok:true, json:async()=>({maxAudioQueueBytes:1024}) };
    if (url.endsWith('/events')) return { ok:true, body:new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(eventBlock)); controller.close(); } }) };
    if (url.endsWith('/stop')) return { ok:true, json:async()=>({complete:true}) };
    return { ok:true, json:async()=>({accepted:true}) };
  };
  const provider = await createNativeProvider({ fetchImpl, sessionStorage:companionSessionStorage(), onMessage:(message)=>messages.push(message) });
  await provider.start({ sessionId:'native1', meetingId:'meeting', recordingId:'recording', baseOffsetMs:8700, terms:['Flowmeet','專案'] });
  const startRequest=requests.find((request)=>request.url==='/api/live/sessions');
  assert.deepEqual(JSON.parse(startRequest.options.body).terms, ['Flowmeet','專案']);
  assert.equal(provider.pushAudio({ sessionId:'native1', samples:new Float32Array([0.25]), elapsedMs:9700 }), true);
  await new Promise((resolve)=>setTimeout(resolve,0));
  const audioRequest = requests.find((request)=>request.url.endsWith('/audio'));
  assert.equal(audioRequest.options.headers['x-flowmeet-elapsed-ms'], '1000');
  assert.equal(audioRequest.options.headers['x-flowmeet-live-token'], 'session-secret');
  assert.deepEqual(messages.filter((message)=>message.type==='stream-segment').map((message)=>message.segment.timestampMs), [9900]);
  assert.equal(messages.find((message)=>message.type==='stream-complete').native, true);
  await provider.stop('native1');
  const tokenRequest = requests.find((request)=>request.url==='/api/live/token');
  assert.equal(tokenRequest.options.headers.authorization, 'Bearer companion-secret');
  assert.equal(tokenRequest.options.headers['x-flowmeet-live-token'], undefined);
  for (const request of requests.filter((item)=>item.url.startsWith('/api/live/sessions'))) {
    assert.equal(request.options.headers.authorization, 'Bearer companion-secret', `${request.url} carries companion auth`);
    assert.equal(request.options.headers['x-flowmeet-live-token'], 'session-secret', `${request.url} carries live auth`);
  }
  provider.close();
});

test('native adapter reports browser queue overflow while preserving provider operation', async () => {
  const messages = [];
  const fetchImpl = async (url) => {
    if (url === '/api/live/token') return { ok:true, json:async()=>({token:'token'}) };
    if (url === '/api/live/sessions') return { ok:true, json:async()=>({maxAudioQueueBytes:32}) };
    return { ok:true, json:async()=>({}) };
  };
  const provider = await createNativeProvider({ fetchImpl, sessionStorage:companionSessionStorage(), onMessage:(message)=>messages.push(message) });
  await provider.start({ sessionId:'overflow', meetingId:'m', recordingId:'r' });
  assert.equal(provider.pushAudio({ sessionId:'overflow', samples:new Float32Array(16), elapsedMs:0 }), false);
  assert.equal(messages.at(-1).code, 'live_queue_overflow');
  provider.close();
});

test('native cancellation aborts an in-flight audio request before cancelling the helper', async () => {
  let audioSignal;
  const requests=[];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });
    if (url === '/api/live/token') return { ok:true, json:async()=>({token:'token'}) };
    if (url === '/api/live/sessions') return { ok:true, json:async()=>({maxAudioQueueBytes:1024}) };
    if (url.endsWith('/events')) return { ok:true, body:new ReadableStream({}) };
    if (url.endsWith('/audio')) { audioSignal=options.signal; return new Promise((resolve, reject)=>options.signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true})); }
    return { ok:true, json:async()=>({cancelled:true}) };
  };
  const provider = await createNativeProvider({ fetchImpl, sessionStorage:companionSessionStorage() });
  await provider.start({ sessionId:'abort', meetingId:'m', recordingId:'r' });
  provider.pushAudio({ sessionId:'abort', samples:new Float32Array([0]), elapsedMs:0 });
  await provider.cancel('abort');
  assert.equal(audioSignal.aborted, true);
  const tokenRequest=requests.find((request)=>request.url==='/api/live/token');
  assert.equal(tokenRequest.options.headers.authorization,'Bearer companion-secret');
  assert.equal(tokenRequest.options.headers['x-flowmeet-live-token'],undefined);
  for(const request of requests.filter((item)=>item.url.startsWith('/api/live/sessions'))){
    assert.equal(request.options.headers.authorization,'Bearer companion-secret',`${request.url} carries companion auth`);
    assert.equal(request.options.headers['x-flowmeet-live-token'],'token',`${request.url} carries live auth`);
  }
  provider.close();
});

test('native token setup failure falls back to the browser worker provider', async () => {
  const workerProvider = { isNative:false };
  let reported;
  const provider = await createNativeOrWorkerProvider({
    createNativeProvider:()=>createNativeProvider({fetchImpl:async()=>({ok:false,status:503})}),
    createWorkerProvider:()=>workerProvider,
    onNativeFailure:(error)=>{reported=error;},
  });
  assert.equal(provider, workerProvider);
  assert.match(reported.message, /token is unavailable/);
});

test('native terminal error releases stop while an audio request is in flight', async () => {
  const messages=[];
  const encoder=new TextEncoder();
  let eventController, audioSignal;
  const fetchImpl=async(url,options={})=>{
    if(url==='/api/live/token')return {ok:true,json:async()=>({token:'token'})};
    if(url==='/api/live/sessions')return {ok:true,json:async()=>({maxAudioQueueBytes:1024})};
    if(url.endsWith('/events'))return {ok:true,body:new ReadableStream({start(controller){eventController=controller;}})};
    if(url.endsWith('/audio')){audioSignal=options.signal;return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true}));}
    if(url.endsWith('/cancel'))return {ok:true,json:async()=>({cancelled:true})};
    if(url.endsWith('/stop'))return {ok:true,json:async()=>({complete:true})};
    return {ok:true,json:async()=>({})};
  };
  const provider=await createNativeProvider({fetchImpl,sessionStorage:companionSessionStorage(),onMessage:(message)=>messages.push(message)});
  await provider.start({sessionId:'error-drain',meetingId:'m',recordingId:'r'});
  provider.pushAudio({sessionId:'error-drain',samples:new Float32Array([0.1]),elapsedMs:10});
  const stop=provider.stop('error-drain');
  await new Promise((resolve)=>setTimeout(resolve,0));
  eventController.enqueue(encoder.encode(`data:${JSON.stringify({type:'error',code:'decode_failed',message:'decode failed'})}\n\n`));
  const stopped=await Promise.race([stop,new Promise((_,reject)=>setTimeout(()=>reject(new Error('stop did not drain after terminal error')),100))]);
  assert.equal(stopped,false);
  assert.equal(audioSignal.aborted,true);
  assert.equal(messages.at(-1).code,'decode_failed');
  provider.close();
});
