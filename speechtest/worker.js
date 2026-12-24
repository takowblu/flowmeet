import { pipeline, env, AutoModel, Tensor } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
import './opencc.js';

env.allowLocalModels = false;
env.useBrowserCache = true;

const RATE = 16000;
const FRAME = 512;
const START = 0.3;          // 人聲門檻刻意偏寬鬆，寧可多辨識也不漏字
const KEEP = 0.15;
const END_FRAMES = 22;      // 約 0.7 秒停頓就可切段
const MIN_FRAMES = 250;     // 但先湊滿約 8 秒：Whisper 對短片段的運算時間幾乎一樣
const LONG_SILENCE = 78;    // 停頓超過約 2.5 秒就不再等
const PRE_FRAMES = 10;
const MIN_SPEECH_FRAMES = 6;
const MAX_FRAMES = 780;     // 約 25 秒
const SUSPECT = /^[(（][^)）]*[)）]$|點贊|訂閱|轉發|打賞|明鏡|獨播劇場|YoYo Television|字幕|Amara|請不吝|感謝觀看|謝謝觀看/i;

const traditional = globalThis.OpenCC?.Converter({ from: 'cn', to: 'twp' }) ?? ((text) => text);
let asr, vad, sr;
let state, pending, preroll, frames, speechFrames, silent, frameIndex, startFrame;

function reset() {
  state = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  pending = new Float32Array(0);
  preroll = [];
  frames = null;
  speechFrames = silent = frameIndex = startFrame = 0;
}

async function load(threads) {
  const began = performance.now();
  env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? threads : 1;
  const progress = (info) => {
    if (info.status === 'progress') self.postMessage({ type: 'progress', message: `下載 ${info.file} ${Math.round(info.progress)}%` });
  };
  sr = new Tensor('int64', [RATE], []);
  vad = await AutoModel.from_pretrained('onnx-community/silero-vad', { config: { model_type: 'custom' }, dtype: 'fp32', progress_callback: progress });
  asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', { dtype: 'q8', device: 'wasm', progress_callback: progress });
  reset();
  self.postMessage({ type: 'ready', seconds: ((performance.now() - began) / 1000).toFixed(1), threads: env.backends.onnx.wasm.numThreads });
}

async function speechProbability(frame) {
  const result = await vad({ input: new Tensor('float32', frame, [1, frame.length]), sr, state });
  state = result.stateN;
  return result.output.data[0];
}

async function transcribe() {
  const segment = frames;
  const first = startFrame;
  const enough = speechFrames >= MIN_SPEECH_FRAMES;
  frames = null;
  speechFrames = silent = 0;
  if (!enough) return;
  const audio = new Float32Array(segment.length * FRAME);
  segment.forEach((frame, i) => audio.set(frame, i * FRAME));
  const began = performance.now();
  const output = await asr(audio, { language: 'chinese', task: 'transcribe' });
  const text = traditional(String(output.text || '').trim());
  self.postMessage({
    type: 'segment', start: (first * FRAME) / RATE, duration: audio.length / RATE,
    compute: (performance.now() - began) / 1000, text, check: SUSPECT.test(text),
  });
}

async function onFrame(frame) {
  const probability = await speechProbability(frame);
  frameIndex += 1;
  if (!frames) {
    preroll.push(frame);
    if (preroll.length > PRE_FRAMES) preroll.shift();
    if (probability >= START) {
      frames = preroll;
      preroll = [];
      startFrame = frameIndex - frames.length;
      speechFrames = 1;
      silent = 0;
    }
    return;
  }
  frames.push(frame);
  if (probability >= KEEP) { speechFrames += 1; silent = 0; } else silent += 1;
  if ((silent >= END_FRAMES && frames.length >= MIN_FRAMES) || silent >= LONG_SILENCE || frames.length >= MAX_FRAMES) await transcribe();
}

async function onAudio(samples) {
  const joined = new Float32Array(pending.length + samples.length);
  joined.set(pending);
  joined.set(samples, pending.length);
  let offset = 0;
  for (; offset + FRAME <= joined.length; offset += FRAME) await onFrame(joined.slice(offset, offset + FRAME));
  pending = joined.slice(offset);
  self.postMessage({ type: 'position', seconds: (frameIndex * FRAME) / RATE });
}

// 所有工作排成一條佇列，避免模型同時執行。
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    if (data.type === 'load') await load(data.threads);
    if (data.type === 'reset') reset();
    if (data.type === 'audio') await onAudio(data.samples);
    if (data.type === 'flush') {
      if (frames) await transcribe();
      self.postMessage({ type: 'position', seconds: (frameIndex * FRAME) / RATE });
      self.postMessage({ type: 'flushed' });
    }
  }).catch((error) => {
    self.postMessage({ type: 'error', message: error?.message || String(error) });
    if (data.type === 'flush') self.postMessage({ type: 'flushed' });
  });
};
