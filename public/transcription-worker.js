import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;
env.useBrowserCache = true;

let transcriber;
let traditionalizerPromise;
const STREAM_WINDOW_MS = 12000;
const STREAM_OVERLAP_MS = 3000;
const STREAM_HOP_MS = 5000;
let liveSession = null;

function streamPost(type, fields = {}) {
  if (liveSession) self.postMessage({ type, sessionId: liveSession.sessionId, ...fields });
}

function appendFloat32(left, right) {
  const result = new Float32Array(left.length + right.length);
  result.set(left); result.set(right, left.length);
  return result;
}

function enqueueStreamAudio(data) {
  if (!liveSession || data.sessionId !== liveSession.sessionId || liveSession.failed) return;
  const samples = data.samples instanceof Float32Array ? data.samples : new Float32Array(data.samples);
  if (!samples.length) return;
  const session = liveSession;
  session.audio = appendFloat32(session.audio, samples);
  session.audioEndMs = Number(data.elapsedMs) || session.audioBaseMs + session.audio.length * 1000 / 16000;
  if (session.audio.length > STREAM_WINDOW_MS * 16) {
    const dropSamples = session.audio.length - STREAM_WINDOW_MS * 16;
    session.audio = session.audio.slice(dropSamples);
    session.audioBaseMs += dropSamples / 16;
    if (session.audioBaseMs > session.committedThroughMs + STREAM_OVERLAP_MS) session.coverageGap = true;
  }
  if (session.audioEndMs - session.lastInferenceEndMs >= STREAM_HOP_MS) void pumpStreamQueue();
}

async function pumpStreamQueue() {
  const session = liveSession;
  if (!session || session.pumping || session.failed) return;
  session.pumping = true;
  try {
    while (liveSession === session && !session.failed) {
      const observedThroughMs = session.audioEndMs;
      if (observedThroughMs - session.lastInferenceEndMs < STREAM_HOP_MS || session.audio.length < 16000 * 3) break;
      const audio = session.audio.slice();
      const windowStartMs = session.audioBaseMs;
      session.lastInferenceEndMs = observedThroughMs;
      streamPost('stream-progress', { observedThroughMs });
      await inferStreamWindow(session, audio, windowStartMs, observedThroughMs, false);
    }
  } catch (error) {
    if (liveSession === session) {
      session.failed = true;
      streamPost('stream-error', { message: `即時辨識暫停：${error?.message || '模型推論失敗'}。錄音不受影響；會後仍可重新產生逐字稿。` });
    }
  } finally {
    session.pumping = false;
    // Audio may arrive between the loop's final check and this flag reset.
    // Recheck so that edge timing cannot leave the stream idle until the next hop.
    if (liveSession === session && !session.failed && session.audioEndMs - session.lastInferenceEndMs >= STREAM_HOP_MS) {
      void pumpStreamQueue();
    }
  }
}

async function inferStreamWindow(session, audio, windowStartMs, observedThroughMs, flush) {
  if (liveSession !== session || session.failed) return;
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
  if (liveSession !== session) return;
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
  const session = liveSession;
  if (!session || session.sessionId !== sessionId) return;
  while (session.pumping) await new Promise((resolve) => setTimeout(resolve, 40));
  if (!session.failed && session.audio.length >= 4000) {
    try {
      await inferStreamWindow(session, session.audio, session.audioBaseMs, session.audioEndMs, true);
    } catch (error) {
      streamPost('stream-error', { message: `即時逐字稿最後一段未能完成：${error?.message || '推論失敗'}；錄音已保留，可會後重試。` });
    }
  }
  streamPost('stream-complete', { coverageGap: session.coverageGap });
  liveSession = null;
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
    if (liveSession) {
      const oldId = liveSession.sessionId;
      liveSession.failed = true;
      liveSession = null;
      self.postMessage({ type: 'stream-error', sessionId: oldId, message: '上一段即時辨識尚未結束；已切換到新的錄音辨識。' });
    }
    liveSession = {
      sessionId: data.sessionId,
      meetingId: data.meetingId,
      recordingId: data.recordingId,
      baseOffsetMs: Math.max(0, Number(data.baseOffsetMs) || 0),
      audioBaseMs: Math.max(0, Number(data.baseOffsetMs) || 0),
      audioEndMs: Math.max(0, Number(data.baseOffsetMs) || 0),
      audio: new Float32Array(0),
      committedThroughMs: Math.max(0, Number(data.baseOffsetMs) || 0),
      lastInferenceEndMs: Math.max(0, Number(data.baseOffsetMs) || 0),
      coverageGap: false,
      pumping: false,
      failed: false,
    };
    return;
  }
  if (data?.type === 'stream-audio') { enqueueStreamAudio(data); return; }
  if (data?.type === 'stream-stop') { await stopStreamSession(data.sessionId); return; }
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
