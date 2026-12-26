import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;
env.useBrowserCache = true;

let transcriber;
let traditionalizerPromise;
const STREAM_WINDOW_MS = 12000;
const STREAM_OVERLAP_MS = 3000;
const STREAM_HOP_MS = 9000;
const STREAM_ACK_TIMEOUT_MS = 15000;
const liveSessions = new Map();
let asrDbPromise;
let asrProcessing = false;

function openAsrDb() {
  if (asrDbPromise) return asrDbPromise;
  asrDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open('meetroom-recording-chunks-v1', 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('recordingChunks')) { const chunks = db.createObjectStore('recordingChunks', { keyPath: 'id' }); chunks.createIndex('meetingId', 'meetingId', { unique: false }); }
      if (!db.objectStoreNames.contains('asrWindows')) db.createObjectStore('asrWindows', { keyPath: 'id' });
      const store=request.transaction.objectStore('asrWindows');
      for(const name of ['sessionId','meetingId','status'])if(!store.indexNames.contains(name))store.createIndex(name,name,{unique:false});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { asrDbPromise = null; reject(request.error); };
    request.onblocked = () => { asrDbPromise = null; reject(new Error('ASR queue database upgrade is blocked.')); };
  });
  return asrDbPromise;
}
async function asrWindowPut(window) {
  const db = await openAsrDb();
  await new Promise((resolve, reject) => { const tx = db.transaction('asrWindows', 'readwrite'); tx.objectStore('asrWindows').put(window); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
}
async function asrWindowGet(id) {
  const db = await openAsrDb();
  return new Promise((resolve, reject) => { const request=db.transaction('asrWindows').objectStore('asrWindows').get(id);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error); });
}
async function asrWindowList(meetingId = null) {
  const db = await openAsrDb();
  return new Promise((resolve, reject) => {
    const rows=[],store=db.transaction('asrWindows').objectStore('asrWindows'),request=meetingId?store.index('meetingId').openCursor(IDBKeyRange.only(meetingId)):store.openCursor();
    request.onsuccess=()=>{const cursor=request.result;if(!cursor){resolve(rows.sort((a,b)=>a.startMs-b.startMs));return;}const row=cursor.value;rows.push({id:row.id,meetingId:row.meetingId,sessionId:row.sessionId,recordingId:row.recordingId,windowIndex:row.windowIndex,baseOffsetMs:row.baseOffsetMs,startMs:row.startMs,endMs:row.endMs,status:row.status,updatedAt:row.updatedAt});cursor.continue();};
    request.onerror=()=>reject(request.error);
  });
}
async function asrQueueBytes() {
  const db = await openAsrDb();
  return new Promise((resolve, reject) => {
    let total = 0;
    const request = db.transaction('asrWindows').objectStore('asrWindows').openCursor();
    request.onsuccess = () => { const cursor=request.result;if(!cursor){resolve(total);return;}if(cursor.value.status!=='transcript_saved')total+=Number(cursor.value.byteLength)||0;cursor.continue(); };
    request.onerror = () => reject(request.error);
  });
}
async function postAsrQueueStatus(session) {
  try { self.postMessage({type:'stream-queue-status',sessionId:session.sessionId,meetingId:session.meetingId,unprocessedBytes:await asrQueueBytes()}); }
  catch (error) { self.postMessage({type:'stream-storage-warning',sessionId:session.sessionId,meetingId:session.meetingId,message:`無法讀取辨識佇列狀態，音訊仍保留：${error?.message||'IndexedDB 讀取失敗'}`}); }
}

function streamPost(type, fields = {}) {
  const sessionId = fields.sessionId;
  if (sessionId) self.postMessage({ type, ...fields });
}

function appendFloat32(left, right) {
  const result = new Float32Array(left.length + right.length);
  result.set(left); result.set(right, left.length);
  return result;
}

async function restoreAsrSessions(meetingId = null) {
  const rows = await asrWindowList(meetingId);
  const grouped=new Map();
  for(const row of rows){const items=grouped.get(row.sessionId)||[];items.push(row);grouped.set(row.sessionId,items);}
  for (const [sessionId,items] of grouped) {
    const latest=items.reduce((a,b)=>Number(a.windowIndex)>Number(b.windowIndex)?a:b),pending=items.some((row)=>row.status!=='transcript_saved');
    let session = liveSessions.get(sessionId);
    if (!session&&pending) {
      session = { sessionId,meetingId:latest.meetingId,recordingId:latest.recordingId,baseOffsetMs:Number(latest.baseOffsetMs)||0,audioBaseMs:Number(latest.endMs)||0,audioEndMs:Number(latest.endMs)||0,audio:new Float32Array(0),committedThroughMs:Number(latest.startMs)||0,nextWindowIndex:Number(latest.windowIndex)+1,persisting:Promise.resolve(),coverageGap:false,pumping:false,failed:false,closed:true,queuedForPump:pending };
      liveSessions.set(sessionId,session);
    } else if(session) { session.nextWindowIndex=Math.max(session.nextWindowIndex,Number(latest.windowIndex)+1);if(pending)session.queuedForPump=true; }
  }
  for (const session of liveSessions.values()) if ((!meetingId || session.meetingId===meetingId) && session.queuedForPump) void pumpStreamQueue(session);
}

async function persistAsrWindowUntilSaved(session, record) {
  let delayMs=1000,reported=false;
  while (true) {
    try {
      await asrWindowPut(record);
      if (reported) self.postMessage({type:'stream-storage-recovered',sessionId:session.sessionId,meetingId:session.meetingId});
      return;
    } catch (error) {
      reported=true;
      self.postMessage({type:'stream-storage-warning',sessionId:session.sessionId,meetingId:session.meetingId,message:`辨識音訊暫存失敗，片段會保留並持續重試：${error?.message||'IndexedDB 寫入失敗'}`});
      await new Promise((resolve)=>setTimeout(resolve,delayMs));
      delayMs=Math.min(delayMs*2,15000);
    }
  }
}

function enqueueStreamAudio(data) {
  const liveSession = liveSessions.get(data.sessionId);
  if (!liveSession || liveSession.failed || liveSession.closed) return;
  const samples = data.samples instanceof Float32Array ? data.samples : new Float32Array(data.samples);
  if (!samples.length) return;
  const session = liveSession;
  session.audio = appendFloat32(session.audio, samples);
  session.audioEndMs = Number(data.elapsedMs) || session.audioBaseMs + session.audio.length * 1000 / 16000;
  while (session.audio.length >= STREAM_WINDOW_MS * 16) {
    const audio = session.audio.slice(0, STREAM_WINDOW_MS * 16);
    const startMs = session.audioBaseMs;
    const windowIndex = session.nextWindowIndex++;
    const windowId = `${session.sessionId}:${windowIndex}`;
    const record = { id: windowId, meetingId: session.meetingId, recordingId: session.recordingId, sessionId: session.sessionId, baseOffsetMs:session.baseOffsetMs, windowIndex, startMs, endMs: startMs + STREAM_WINDOW_MS, audio, byteLength: audio.byteLength, status: 'pending', updatedAt: new Date().toISOString() };
    session.queuedForPump = true;
    session.persisting = session.persisting.catch(()=>{}).then(async () => { await persistAsrWindowUntilSaved(session,record); await postAsrQueueStatus(session); void pumpStreamQueue(session); });
    const hop = STREAM_HOP_MS * 16;
    session.audio = session.audio.slice(hop);
    session.audioBaseMs += STREAM_HOP_MS;
  }
}

async function pumpStreamQueue(session) {
  if (!session || session.pumping || session.failed) return;
  if (asrProcessing) { session.queuedForPump = true; return; }
  session.queuedForPump = false;
  asrProcessing = true;
  session.pumping = true;
  try {
    while (!session.failed) {
      await session.persisting;
      const windows = await asrWindowList(session.meetingId);
      const item = windows.find((row) => row.sessionId === session.sessionId && row.status !== 'transcript_saved');
      if (!item) {
        session.queuedForPump = false;
        if(session.closed){self.postMessage({type:'stream-complete',sessionId:session.sessionId,meetingId:session.meetingId,recordingId:session.recordingId,coverageGap:Boolean(session.coverageGap)});liveSessions.delete(session.sessionId);}
        break;
      }
      const stored=await asrWindowGet(item.id);if(!stored)continue;stored.status='processing';stored.updatedAt=new Date().toISOString();await asrWindowPut(stored);
      let segments;
      try { segments = await inferWindow(stored.audio, stored.startMs, stored.endMs, stored.baseOffsetMs??session.baseOffsetMs,stored.windowIndex); }
      catch (error) { stored.status='pending';stored.updatedAt=new Date().toISOString();await asrWindowPut(stored);session.failed=true;self.postMessage({type:'stream-error',sessionId:session.sessionId,meetingId:session.meetingId,recordingId:session.recordingId,message:`辨識失敗，片段保留待重試：${error.message}`});setTimeout(()=>{session.failed=false;void pumpStreamQueue(session);},5000);break; }
      await new Promise((resolve) => {
        let settled=false;
        const finish=()=>{if(settled)return;settled=true;clearTimeout(timeout);resolve();};
        const timeout=setTimeout(()=>{
          if(session.ack?.windowId!==item.id)return;
          session.ack.success=false;
          self.postMessage({type:'stream-error',sessionId:session.sessionId,meetingId:session.meetingId,recordingId:item.recordingId,message:'逐字稿保存確認逾時；辨識片段已保留，稍後會重試。'});
          session.ack.resolve();
        },STREAM_ACK_TIMEOUT_MS);
        session.ack = { windowId:item.id, resolve:finish };
        self.postMessage({ type:'stream-window-result',sessionId:session.sessionId,meetingId:session.meetingId,recordingId:item.recordingId,windowId:item.id,processedThroughMs:item.endMs,segments,coverage:true });
      });
      const saved = session.ack?.success === true;
      stored.status = saved ? 'transcript_saved' : 'pending'; stored.updatedAt = new Date().toISOString(); if(saved)stored.audio=null; await asrWindowPut(stored);
      session.ack = null;
      await postAsrQueueStatus(session);
      if (!saved) { session.failed=true;setTimeout(()=>{session.failed=false;void pumpStreamQueue(session);},1000);break; }
    }
  } catch (error) {
    session.failed = true;
    streamPost('stream-error', {sessionId:session.sessionId,meetingId:session.meetingId,recordingId:session.recordingId,message:`辨識失敗，片段保留待重試：${error?.message || '模型推論失敗'}`});
    setTimeout(()=>{session.failed=false;void pumpStreamQueue(session);},5000);
  } finally {
    session.pumping = false;
    asrProcessing = false;
    for(const queued of liveSessions.values())if(queued.queuedForPump&&!queued.failed){void pumpStreamQueue(queued);break;}
  }
}

async function inferWindow(audio, windowStartMs, observedThroughMs, baseOffsetMs,windowIndex) {
  const signal = inspectSpeechSignal(audio, 16000);
  if (!signal.speechLike) return [];
  const model = await getTranscriber();
  const output = await model(audio, { sampling_rate:16000, language:'chinese', task:'transcribe', return_timestamps:true, chunk_length_s:30, stride_length_s:5 });
  const traditionalize = await getTraditionalizer();
  return (output.chunks||[]).flatMap((chunk) => {
    const text = String(chunk.text||'').trim(), start = Array.isArray(chunk.timestamp) ? Number(chunk.timestamp[0]) : NaN;
    if (!text || !Number.isFinite(start)) return [];
    if(windowIndex>0&&start*1000<STREAM_OVERLAP_MS)return [];
    return [{timestampMs:Math.max(baseOffsetMs,Math.round(windowStartMs+start*1000)),speaker:'未標記',text:traditionalize?traditionalize(text):text}];
  });
}

async function inferStreamWindow(session, audio, windowStartMs, observedThroughMs, flush) {
  if (liveSessions.get(session.sessionId) !== session || session.failed) return;
  const signal = inspectSpeechSignal(audio, 16000);
  if (!signal.speechLike) {
    streamPost('stream-partial', { text: '', observedThroughMs, lagMs: Math.max(0, session.audioEndMs - observedThroughMs) });
    return;
  }
  const model = await getTranscriber();
  const output = await model(audio, {
    sampling_rate: 16000, language: 'chinese', task: 'transcribe', return_timestamps: true,
    chunk_length_s: 30, stride_length_s: 5,
  });
  if (liveSessions.get(session.sessionId) !== session) return;
  const traditionalize = await getTraditionalizer();
  const rawText = String(output.text || (output.chunks || []).map((chunk) => chunk.text || '').join('')).trim();
  streamPost('stream-partial', {
    text: traditionalize ? traditionalize(rawText) : rawText,
    observedThroughMs,
    lagMs: Math.max(0, session.audioEndMs - observedThroughMs),
  });

  const commitBeforeMs = flush ? observedThroughMs : Math.max(session.baseOffsetMs, observedThroughMs - STREAM_OVERLAP_MS);
  const timedChunks = output.chunks || [];
  for (const chunk of timedChunks) {
    const text = String(chunk.text || '').trim();
    const startSec = Array.isArray(chunk.timestamp) ? Number(chunk.timestamp[0]) : NaN;
    const rawEndSec = Array.isArray(chunk.timestamp) ? chunk.timestamp[1] : null;
    // Whisper uses a null end timestamp for the final chunk in some runtimes.
    // Anchor that tail to the audio we just observed instead of treating null as 0.
    const endSec = rawEndSec === null || rawEndSec === undefined
      ? (observedThroughMs - windowStartMs) / 1000
      : Number(rawEndSec);
    const absoluteStart = windowStartMs + startSec * 1000;
    const absoluteEnd = windowStartMs + endSec * 1000;
    if (!text || !Number.isFinite(absoluteStart) || !Number.isFinite(absoluteEnd)) continue;
    if (absoluteEnd > commitBeforeMs || absoluteEnd <= session.committedThroughMs) continue;
    const timestampMs = Math.max(session.baseOffsetMs, Math.round(absoluteStart));
    const convertedText = traditionalize ? traditionalize(text) : text;
    streamPost('stream-segment', { recordingId: session.recordingId, segment: { timestampMs, speaker: '未標記', text: convertedText } });
    session.committedThroughMs = Math.max(session.committedThroughMs, absoluteEnd);
  }
  if (flush && rawText && !timedChunks.length) {
    const timestampMs = Math.max(session.baseOffsetMs, session.committedThroughMs);
    const text = traditionalize ? traditionalize(rawText) : rawText;
    streamPost('stream-segment', { recordingId: session.recordingId, segment: { timestampMs, speaker: '未標記', text } });
    session.committedThroughMs = observedThroughMs;
  }
}

async function stopStreamSession(sessionId) {
  const session = liveSessions.get(sessionId);
  if (!session || session.sessionId !== sessionId) return;
  let audio=session.audio,startMs=session.audioBaseMs;
  if(session.nextWindowIndex>0){const overlap=Math.min(audio.length,STREAM_OVERLAP_MS*16);audio=audio.slice(overlap);startMs+=overlap/16;}
  if (audio.length >= 4000) {
    const index = session.nextWindowIndex++, id = `${session.sessionId}:${index}`;
    session.queuedForPump = true;
    session.persisting = session.persisting.catch(()=>{}).then(async()=>{await persistAsrWindowUntilSaved(session,{id,meetingId:session.meetingId,recordingId:session.recordingId,baseOffsetMs:session.baseOffsetMs,windowIndex:index,startMs,endMs:session.audioEndMs,audio,byteLength:audio.byteLength,status:'pending',updatedAt:new Date().toISOString()});await postAsrQueueStatus(session);});
  }
  session.closed=true;
  try { await session.persisting; } catch {}
  void pumpStreamQueue(session);
}

async function cancelStreamSession(sessionId) {
  const session = liveSessions.get(sessionId);
  if (!session || session.sessionId !== sessionId) return;
  // Keep already persisted windows recoverable; discard only the uncommitted in-memory tail.
  session.audio = new Float32Array(0);
  session.closed = true;
  try { await session.persisting; } catch {}
  void pumpStreamQueue(session);
}

function inspectSpeechSignal(audio, sampleRate = 16000) {
  if (!(audio instanceof Float32Array) || audio.length < sampleRate / 4) return { speechLike: false, reason: '音訊太短或格式不正確。' };
  const frameSize = Math.max(160, Math.round(sampleRate * 0.02));
  const rmsValues = [], crossingRates = [];
  for (let start = 0; start + frameSize <= audio.length; start += frameSize) {
    let energy = 0, crossings = 0, previous = audio[start];
    for (let i = start; i < start + frameSize; i++) {
      const value = audio[i]; energy += value * value;
      if ((value >= 0) !== (previous >= 0)) crossings++;
      previous = value;
    }
    rmsValues.push(Math.sqrt(energy / frameSize));
    crossingRates.push(crossings / frameSize);
  }
  if (!rmsValues.length) return { speechLike: false, reason: '音訊太短。' };
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const rmsMean = mean(rmsValues), zcrMean = mean(crossingRates);
  if (rmsMean < 0.0015) return { speechLike: false, reason: '錄音音量過低或只有靜音。' };
  const rmsCv = Math.sqrt(mean(rmsValues.map(value => (value - rmsMean) ** 2))) / Math.max(rmsMean, 1e-8);
  const zcrStd = Math.sqrt(mean(crossingRates.map(value => (value - zcrMean) ** 2)));
  // A steady single tone has nearly constant frame energy and zero-crossing rate.
  // Require both properties before rejecting, to avoid rejecting ordinary voiced speech.
  if (rmsCv < 0.025 && zcrStd < 0.003 && zcrMean > 0.01 && zcrMean < 0.2) {
    return { speechLike: false, reason: '錄音只有穩定單音，沒有足夠語音特徵。' };
  }
  return { speechLike: true };
}

async function getTraditionalizer() {
  if (!traditionalizerPromise) {
    traditionalizerPromise = import('./vendor/opencc/opencc-js-1.4.2.js')
      .then(() => {
        const OpenCC = globalThis.OpenCC;
        return typeof OpenCC?.Converter === 'function' ? OpenCC.Converter({ from: 'cn', to: 'twp' }) : null;
      })
      .catch(() => null);
  }
  return traditionalizerPromise;
}

async function getTranscriber() {
  if (transcriber) return transcriber;
  self.postMessage({ type: 'progress', message: '首次使用：正在下載並載入 Whisper Large Turbo 本機模型。模型檔約 760 MB（q4），載入時記憶體需求可能更高…' });
  let lastProgressAt = 0;
  const options = {
    dtype: 'q4',
    progress_callback: (progress) => {
      if (progress.status === 'progress' && Number.isFinite(progress.progress)) {
        const now = Date.now();
        if (now - lastProgressAt >= 800) {
          lastProgressAt = now;
          self.postMessage({ type: 'progress', message: '正在下載並載入大型語音模型；初次載入需一些時間…' });
        }
      } else if (progress.status === 'done') {
        self.postMessage({ type: 'progress', message: '語音模型載入完成，準備本機辨識…' });
      }
    },
  };
  if (self.navigator?.gpu) {
    try {
      self.postMessage({ type: 'progress', message: '偵測到 WebGPU，正在啟動 GPU 語音模型…' });
      transcriber = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-large-v3-turbo', { ...options, device: 'webgpu' });
      return transcriber;
    } catch (error) {
      self.postMessage({ type: 'progress', message: 'WebGPU 無法啟動，改用 WASM 本機推論；模型可能需要更多記憶體與時間…' });
    }
  }
  transcriber = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-large-v3-turbo', options);
  return transcriber;
}

self.onmessage = async ({ data }) => {
  if (data?.type === 'stream-start') {
    const session = {
      sessionId: data.sessionId,
      meetingId: data.meetingId,
      recordingId: data.recordingId,
      baseOffsetMs: Math.max(0, Number(data.baseOffsetMs) || 0),
      audioBaseMs: Math.max(0, Number(data.resumeAtMs) || Number(data.baseOffsetMs) || 0),
      audioEndMs: Math.max(0, Number(data.resumeAtMs) || Number(data.baseOffsetMs) || 0),
      audio: new Float32Array(0),
      committedThroughMs: Math.max(0, Number(data.baseOffsetMs) || 0),
      nextWindowIndex: 0,
      persisting: Promise.resolve(),
      coverageGap: Boolean(data.coverageGap),
      pumping: false,
      failed: false,
      queuedForPump: false,
    };
    liveSessions.set(session.sessionId,session);
    void restoreAsrSessions(session.meetingId).catch((error)=>streamPost('stream-error',{sessionId:session.sessionId,meetingId:session.meetingId,message:`辨識佇列載入失敗：${error.message}`}));
    return;
  }
  if (data?.type === 'stream-resume') { try { await restoreAsrSessions(); } catch (error) { self.postMessage({type:'stream-recovery-error',message:`辨識佇列恢復失敗：${error.message}`}); } return; }
  if (data?.type === 'stream-audio') { enqueueStreamAudio(data); return; }
  if (data?.type === 'stream-stop') { await stopStreamSession(data.sessionId); return; }
  if (data?.type === 'stream-cancel') { await cancelStreamSession(data.sessionId); return; }
  if (data?.type === 'stream-window-ack') { const session=liveSessions.get(data.sessionId);if(session?.ack?.windowId===data.windowId){session.ack.success=Boolean(data.success);session.ack.resolve();}return; }
  if (data?.type !== 'transcribe') return;
  try {
    const signal = inspectSpeechSignal(data.audio, 16000);
    if (!signal.speechLike) {
      self.postMessage({ type: 'error', message: `${signal.reason} 為避免產生虛構逐字稿，本次已停止辨識。` });
      return;
    }
    const model = await getTranscriber();
    self.postMessage({ type: 'progress', message: `正在本機解析第 ${data.index + 1}/${data.total} 段錄音…` });
    const output = await model(data.audio, {
      sampling_rate: 16000,
      language: 'chinese',
      task: 'transcribe',
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    self.postMessage({ type: 'progress', message: '正在整理繁體中文逐字稿…' });
    const traditionalize = await getTraditionalizer();
    const traditionalizationApplied = typeof traditionalize === 'function';
    if (!traditionalizationApplied) {
      self.postMessage({ type: 'progress', message: '繁簡轉換模組未能載入；以下保留模型原始文字，請檢查繁體字。' });
    }
    const timedChunks = (output.chunks || []).flatMap((chunk) => {
      const rawText = String(chunk.text || '').trim();
      const text = traditionalize ? traditionalize(rawText) : rawText;
      const start = Array.isArray(chunk.timestamp) ? Number(chunk.timestamp[0]) : NaN;
      return text && Number.isFinite(start) && start >= Number(data.trimBeforeMs || 0) / 1000 ? [{ start, text }] : [];
    });
    // Some model/runtime combinations omit timestamps. Preserve the transcript
    // as a single segment instead of silently placing every chunk at time zero.
    const rawFallbackText = String(output.text || '').trim();
    const fallbackText = traditionalize ? traditionalize(rawFallbackText) : rawFallbackText;
    const chunks = timedChunks.length ? timedChunks : fallbackText ? [{ start: 0, text: fallbackText }] : [];
    self.postMessage({
      type: 'result', chunks, offsetMs: data.offsetMs, index: data.index, total: data.total,
      chunkIndex: data.chunkIndex || 0, chunkCount: data.chunkCount || 1, chunkOffsetMs: data.chunkOffsetMs || 0,
      traditionalizationApplied,
    });
  } catch (error) {
    const detail = error?.message || '未知錯誤';
    self.postMessage({ type: 'error', message: `本機大型模型無法載入或完成辨識：${detail}。請確認網路可連線至 jsDelivr 與 Hugging Face、瀏覽器有足夠可用記憶體；若仍失敗，請重新載入後再試。` });
  }
};
