'use strict';
const $ = (id) => document.getElementById(id);
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 空間不足時略過紀錄 */ } };

let logLines = read('st-log', []);
function log(message) {
  logLines = [...logLines, `${new Date().toLocaleTimeString('zh-TW', { hour12: false })} ${message}`].slice(-200);
  write('st-log', logLines);
  $('log').textContent = logLines.join('\n');
}
$('log').textContent = logLines.join('\n');

// ---------- 離線快取與跨來源隔離 ----------
async function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return log('此瀏覽器不支援離線快取');
  await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;
  // 第一次安裝後重新載入一次，讓快取與多執行緒設定生效。
  if (!window.crossOriginIsolated && !sessionStorage.getItem('st-reloaded')) {
    sessionStorage.setItem('st-reloaded', '1');
    location.reload();
  }
}

// ---------- 逐字稿 ----------
let segments = read('st-transcript', []);
const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function addLine(segment) {
  const row = document.createElement('p');
  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = `${clock(segment.start)} `;
  row.append(meta, segment.text);
  if (segment.check) { row.className = 'check'; row.append('（待確認：疑似自動產生）'); }
  $('transcript').append(row);
}
segments.forEach(addLine);

// ---------- 辨識 worker ----------
const worker = new Worker('worker.js', { type: 'module' });
let fedSeconds = 0, doneSeconds = 0, speechSeconds = 0, computeSeconds = 0;
let flushed = null;
function stats() {
  const rtf = speechSeconds ? (computeSeconds / speechSeconds).toFixed(2) : '—';
  $('stats').textContent = `已收音 ${clock(fedSeconds)}｜待處理 ${Math.max(0, fedSeconds - doneSeconds).toFixed(0)} 秒｜每 1 秒語音需 ${rtf} 秒運算`;
}
worker.onmessage = ({ data }) => {
  if (data.type === 'progress') $('status').textContent = data.message;
  if (data.type === 'ready') {
    $('status').textContent = '模型已載入';
    log(`模型載入 ${data.seconds} 秒，執行緒 ${data.threads}`);
    $('start').disabled = $('file').disabled = false;
  }
  if (data.type === 'position') { doneSeconds = data.seconds; stats(); }
  if (data.type === 'segment') {
    speechSeconds += data.duration;
    computeSeconds += data.compute;
    log(`片段 ${data.duration.toFixed(1)}s，運算 ${data.compute.toFixed(1)}s`);
    if (data.text) {
      const segment = { start: data.start, text: data.text, check: data.check };
      segments.push(segment);
      write('st-transcript', segments);
      addLine(segment);
    }
    stats();
  }
  if (data.type === 'flushed') flushed?.();
  if (data.type === 'error') { $('status').textContent = data.message; log(`錯誤：${data.message}`); $('load').disabled = false; }
};
worker.onerror = (event) => { $('status').textContent = '辨識程序停止'; log(`worker 錯誤：${event.message || '未知'}`); };

$('load').onclick = () => {
  $('load').disabled = true;
  log(`開始載入（crossOriginIsolated=${window.crossOriginIsolated}）`);
  worker.postMessage({ type: 'load', threads: Number($('threads').value) });
};

function resetSession() {
  segments = []; write('st-transcript', segments); $('transcript').textContent = '';
  fedSeconds = doneSeconds = speechSeconds = computeSeconds = 0;
  worker.postMessage({ type: 'reset' });
}
function feed(samples) {
  fedSeconds += samples.length / 16000;
  worker.postMessage({ type: 'audio', samples }, [samples.buffer]);
  stats();
}
function flush() {
  return new Promise((resolve) => { flushed = resolve; worker.postMessage({ type: 'flush' }); });
}

// ---------- 錄音保存（IndexedDB） ----------
let dbPromise;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('speechtest', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('chunks', { autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}
async function store(mode, action) {
  const connection = await db();
  return new Promise((resolve, reject) => {
    const tx = connection.transaction('chunks', mode);
    const request = action(tx.objectStore('chunks'));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// ---------- 錄音 ----------
let active = null;
async function start() {
  $('start').disabled = $('file').disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    await store('readwrite', (s) => s.clear());
    resetSession();
    const context = new AudioContext();
    await context.audioWorklet.addModule('capture-worklet.js');
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, 'capture');
    node.port.onmessage = ({ data }) => feed(data);
    source.connect(node).connect(context.destination);
    await context.resume();

    const recorder = new MediaRecorder(stream);
    let writes = Promise.resolve();
    recorder.ondataavailable = ({ data }) => {
      if (data.size) writes = writes.then(() => store('readwrite', (s) => s.add(data))).catch((error) => log(`錄音保存失敗：${error?.message}`));
    };
    recorder.start(1000);

    const began = Date.now();
    const timer = setInterval(() => write('st-heartbeat', { recording: true, seconds: Math.round((Date.now() - began) / 1000) }), 5000);
    write('st-heartbeat', { recording: true, seconds: 0 });
    let lock = null;
    try { lock = await navigator.wakeLock?.request('screen'); } catch { log('無法保持螢幕開啟'); }
    active = { stream, context, node, recorder, timer, lock, began, writes: () => writes };
    $('stop').disabled = false;
    $('status').textContent = '錄音中';
    log('開始錄音');
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    $('status').textContent = `無法錄音：${error.message}`;
    log(`無法錄音：${error.name} ${error.message}`);
    $('start').disabled = $('file').disabled = false;
  }
}
async function stop() {
  if (!active) return;
  const session = active;
  active = null;
  $('stop').disabled = true;
  $('status').textContent = '整理最後一段';
  clearInterval(session.timer);
  if (session.recorder.state !== 'inactive') {
    const ended = new Promise((resolve) => { session.recorder.onstop = resolve; });
    session.recorder.stop();
    await ended;
  }
  await session.writes();
  session.node.port.onmessage = null;
  session.stream.getTracks().forEach((track) => track.stop());
  await session.context.close();
  session.lock?.release().catch(() => {});
  const seconds = Math.round((Date.now() - session.began) / 1000);
  write('st-heartbeat', { recording: false, seconds });
  write('st-type', session.recorder.mimeType);
  log(`停止錄音，長度 ${seconds} 秒（${session.recorder.mimeType}）`);
  await flush();
  $('status').textContent = '完成';
  $('start').disabled = $('file').disabled = false;
  showRecording();
}
$('start').onclick = start;
$('stop').onclick = stop;

async function recordingFile() {
  const chunks = await store('readonly', (s) => s.getAll());
  if (!chunks.length) return null;
  const type = chunks[0].type || read('st-type', 'audio/mp4');
  const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
  return new File(chunks, `speechtest-recording.${ext}`, { type });
}
let readyFile = null;
async function showRecording() {
  try {
    readyFile = await recordingFile();
    $('recording-info').textContent = readyFile ? `${readyFile.name}，${(readyFile.size / 1048576).toFixed(1)} MB` : '沒有錄音';
  } catch (error) { log(`讀取錄音失敗：${error?.message}`); }
}
$('save').onclick = () => {
  if (!readyFile) return showRecording();
  // iPhone 用分享面板可選「儲存到檔案」；其他瀏覽器直接下載。
  if (navigator.canShare?.({ files: [readyFile] })) {
    navigator.share({ files: [readyFile] }).catch(() => {});
    return;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(readyFile);
  link.download = readyFile.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
};

// ---------- 音檔測試 ----------
$('file').onchange = async () => {
  const file = $('file').files[0];
  if (!file) return;
  $('start').disabled = $('file').disabled = true;
  try {
    const context = new OfflineAudioContext(1, 1, 16000);
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    resetSession();
    const samples = buffer.getChannelData(0);
    log(`音檔測試：${buffer.duration.toFixed(1)} 秒`);
    $('status').textContent = '辨識音檔中';
    for (let i = 0; i < samples.length; i += 16000) feed(samples.slice(i, i + 16000));
    await flush();
    $('status').textContent = '完成';
    log('音檔測試完成');
  } catch (error) {
    $('status').textContent = `無法讀取音檔：${error.message}`;
    log(`音檔錯誤：${error.message}`);
  }
  $('start').disabled = $('file').disabled = false;
};

$('copy').onclick = async () => {
  const report = [navigator.userAgent, `crossOriginIsolated=${window.crossOriginIsolated}`, `standalone=${Boolean(navigator.standalone)}`, $('stats').textContent, ...logLines].join('\n');
  try { await navigator.clipboard.writeText(report); $('status').textContent = '已複製'; }
  catch { $('log').textContent = report; }
};
$('clear').onclick = () => { logLines = []; write('st-log', logLines); $('log').textContent = ''; };

const heartbeat = read('st-heartbeat', null);
if (heartbeat?.recording) {
  log(`⚠️ 上次錄音中頁面被重新載入或關閉（約 ${heartbeat.seconds} 秒時）`);
  write('st-heartbeat', { ...heartbeat, recording: false });
}
showRecording();
setupServiceWorker().catch((error) => log(`離線設定失敗：${error.message}`));
