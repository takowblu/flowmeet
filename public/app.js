(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const view = $('#view');
  const modalRoot = $('#modal-root');
  const toastRoot = $('#toast-root');
  const loadTranscriptHeight = () => { try { const value=Number(localStorage.getItem('meetroom:transcript-height')); return Number.isFinite(value)&&value>=100&&value<=650?value:0; } catch { return 0; } };
  const loadAudioInputDevice = () => { try { return localStorage.getItem('meetroom:audio-input-device')||''; } catch { return ''; } };
  const loadAudioInputLabel = () => { try { return localStorage.getItem('meetroom:audio-input-label')||''; } catch { return ''; } };
  const state = { data: null, meeting: null, route: null, stream: null, chunks: [], chunkSequence: 0, chunkPersist: Promise.resolve(), sourceUpload: Promise.resolve(), sourceUploadWarned: false, chunkSaveError: null, pendingAudio: null, sessionRecordingId: null, liveTranscriptionWorker: null, liveAsrProvider: null, liveWorkerProvider: null, liveAsrProviderPromise: null, liveAudioContext: null, liveAudioSource: null, liveAudioNode: null, liveSessionId: null, liveSessions: new Map(), liveSegmentCache: new Map(), asrStorageWarningShown: false, liveDraft: '', liveStatus: '', liveLagMs: 0, unexpectedEndHandled: false, stoppingTracks: false, transcriptionMessage: '', transcriptionBusy: false, transcriptionWorker: null, nativeWhisperAvailable: false, nativeLiveStreamingAvailable: false, startedAt: 0, elapsed: 0, timer: null, saving: false, canContinueRecording: false, audioInputSwitching: false, audioInputStarting: false, transcriptHeightPx: loadTranscriptHeight(), audioInputDeviceId: loadAudioInputDevice(), audioInputLabel: loadAudioInputLabel(), activeAudioInputLabel: '', defaultAudioInputGroupId: '', defaultAudioInputLabel: '', audioInputDevices: [], audioInputsLoaded: false, audioInputError: '', audioInputStatus: '可選擇系統預設、內建或外接麥克風。', filters: { work: 'all', projectWork: 'all' }, workTable: { project:'all',assignee:'all',status:'all',sortKey:'dueDate',sortDirection:'asc' } };

  const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
  function updateAudioInputStatus() { const status=$('#audio-input-status');if(!status)return;status.textContent=state.audioInputError||state.audioInputStatus;status.dataset.kind=state.audioInputError?'error':'info';status.hidden=!state.audioInputError&&state.audioInputStatus==='可選擇系統預設、內建或外接麥克風。'; }
  function audioInputOptionsMarkup() {
    const unavailable=state.audioInputDeviceId&&!state.audioInputDevices.some((device)=>device.deviceId===state.audioInputDeviceId)?`<optgroup label="未連線（無法選擇）"><option value="${escapeHtml(state.audioInputDeviceId)}" disabled selected>${escapeHtml(state.audioInputLabel||'所選麥克風')}（未連線）</option></optgroup>`:'';
    const defaultTarget=(!state.audioInputDeviceId&&state.activeAudioInputLabel)||state.defaultAudioInputLabel;
    const defaultLabel=defaultTarget?`系統預設麥克風（目前：${String(defaultTarget).replace(/^(?:default|系統預設麥克風?)\s*[-:：—–]\s*/i,'')}）`:'系統預設麥克風';
    return `<option value="" ${state.audioInputDeviceId?'':'selected'}>${escapeHtml(defaultLabel)}</option>${state.audioInputDevices.map((device,index)=>`<option value="${escapeHtml(device.deviceId)}" ${device.deviceId===state.audioInputDeviceId?'selected':''}>${escapeHtml(device.label||`麥克風 ${index+1}（名稱授權後顯示）`)}${state.defaultAudioInputGroupId&&device.groupId===state.defaultAudioInputGroupId?'（目前系統預設）':''}</option>`).join('')}${unavailable}`;
  }
  async function refreshAudioInputs() {
    if(!navigator.mediaDevices?.enumerateDevices){state.audioInputStatus='此瀏覽器無法列出麥克風，請使用系統預設裝置。';state.audioInputsLoaded=true;updateAudioInputStatus();return;}
    try {
      const enumerated=await navigator.mediaDevices.enumerateDevices();
      const defaultDevice=enumerated.find((device)=>device.kind==='audioinput'&&device.deviceId==='default');
      state.defaultAudioInputGroupId=defaultDevice?.groupId||'';state.defaultAudioInputLabel=defaultDevice?.label||'';
      const devices=enumerated.filter((device)=>device.kind==='audioinput'&&device.deviceId&&device.deviceId!=='default');
      state.audioInputDevices=devices;
      const selectedDevice=devices.find((device)=>device.deviceId===state.audioInputDeviceId);
      if(selectedDevice&&selectedDevice.label){state.audioInputLabel=selectedDevice.label;try{localStorage.setItem('meetroom:audio-input-label',selectedDevice.label);}catch{}}
      if(state.audioInputDeviceId&&!devices.some((device)=>device.deviceId===state.audioInputDeviceId)){
        const reconnected=state.audioInputLabel&&devices.find((device)=>device.label===state.audioInputLabel);
        if(reconnected){state.audioInputDeviceId=reconnected.deviceId;try{localStorage.setItem('meetroom:audio-input-device',reconnected.deviceId);}catch{}state.audioInputStatus=`已重新連結「${reconnected.label}」。`;}
        else state.audioInputStatus=`「${state.audioInputLabel||'所選麥克風'}」未連線，已停用此選項。請連接裝置後重新掃描，或改選其他麥克風。`;
      } else state.audioInputStatus=devices.length?'可選擇系統預設、內建或外接麥克風。':'瀏覽器尚未列出其他麥克風；可先嘗試系統預設，連接外接設備後再重新掃描。';
      state.audioInputsLoaded=true;
      const select=$('#audio-input-device');if(select){select.innerHTML=audioInputOptionsMarkup();select.value=state.audioInputDeviceId;}
      updateAudioInputStatus();
    } catch {
      state.audioInputStatus='無法列出麥克風；仍可嘗試系統預設裝置。';state.audioInputsLoaded=true;
      updateAudioInputStatus();
    }
  }
  async function openSelectedAudioInput() {
    if(!navigator.mediaDevices?.getUserMedia)throw Object.assign(new Error('此瀏覽器無法啟動麥克風'),{name:'NotSupportedError'});
    const selectedId=state.audioInputDeviceId;
    if(!selectedId)return navigator.mediaDevices.getUserMedia({audio:true});
    let devices=[];
    try{devices=(await navigator.mediaDevices.enumerateDevices()).filter((device)=>device.kind==='audioinput'&&device.deviceId&&device.deviceId!=='default');}catch{}
    let device=devices.find((item)=>item.deviceId===selectedId);
    if(!device&&state.audioInputLabel)device=devices.find((item)=>item.label===state.audioInputLabel);
    if(device&&device.deviceId!==state.audioInputDeviceId){state.audioInputDeviceId=device.deviceId;try{localStorage.setItem('meetroom:audio-input-device',device.deviceId);}catch{}}
    if(!device)throw Object.assign(new Error('找不到所選麥克風，請重新連接後按「重新掃描麥克風」。'),{name:'NotFoundError'});
    state.audioInputLabel=device.label||state.audioInputLabel;
    try{localStorage.setItem('meetroom:audio-input-label',state.audioInputLabel);}catch{}
    return navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:device.deviceId}}});
  }
  function syncAudioInputSelectionFromControl() {
    const select=$('#audio-input-device');if(!select)return;
    state.audioInputDeviceId=select.value;
    const device=state.audioInputDevices.find((item)=>item.deviceId===state.audioInputDeviceId);
    if(device?.label)state.audioInputLabel=device.label;
    try {
      if(state.audioInputDeviceId){localStorage.setItem('meetroom:audio-input-device',state.audioInputDeviceId);if(state.audioInputLabel)localStorage.setItem('meetroom:audio-input-label',state.audioInputLabel);}
      else {localStorage.removeItem('meetroom:audio-input-device');localStorage.removeItem('meetroom:audio-input-label');}
    } catch {}
  }
  async function testAudioInput() {
    const button=$('[data-action="test-audio-input"]');if(button)button.disabled=true;
    state.audioInputError='';state.audioInputStatus='正在測試所選麥克風…';updateAudioInputStatus();
    let stream=null,context=null,source=null,analyser=null;
    try{
      stream=await openSelectedAudioInput();
      const track=stream.getAudioTracks()[0];if(!track)throw new Error('已開啟裝置，但沒有可用的音訊軌。');
      const selectedId=state.audioInputDeviceId,actualId=track.getSettings?.().deviceId;
      if(selectedId&&actualId!==selectedId)throw new Error('瀏覽器開啟的不是所選麥克風，已停止測試，沒有開始錄音。');
      context=new AudioContext();source=context.createMediaStreamSource(stream);analyser=context.createAnalyser();analyser.fftSize=1024;source.connect(analyser);
      const samples=new Float32Array(analyser.fftSize);let peak=0;
      const endAt=Date.now()+1600;
      while(Date.now()<endAt){analyser.getFloatTimeDomainData(samples);for(const sample of samples)peak=Math.max(peak,Math.abs(sample));await new Promise((resolve)=>setTimeout(resolve,100));}
      const label=track.label||state.audioInputLabel||'所選麥克風';
      state.audioInputStatus=`已成功開啟「${label}」；測試音量 ${Math.round(peak*100)}%。未建立錄音。`;
      state.audioInputError='';
    }catch(error){state.audioInputError=error.name==='NotAllowedError'||error.name==='SecurityError'?'麥克風權限未開啟，請檢查瀏覽器與作業系統權限。':error.name==='NotFoundError'||error.name==='OverconstrainedError'?'找不到所選麥克風；請確認外接設備已連接，再重新掃描。':error.name==='NotReadableError'||error.name==='AbortError'?`「${state.audioInputLabel||'所選麥克風'}」無法開啟；請檢查裝置連線或其他程式是否正在使用。`:error.message||'麥克風測試失敗。';}
    finally{stream?.getTracks().forEach((track)=>track.stop());try{source?.disconnect();}catch{}try{await context?.close();}catch{}if(button)button.disabled=false;updateAudioInputStatus();}
  }
  navigator.mediaDevices?.addEventListener?.('devicechange',()=>{void refreshAudioInputs();});
  const dateText = (value) => value ? new Intl.DateTimeFormat('zh-TW', { month:'short', day:'numeric' }).format(new Date(value)) : '未設定';
  const dateTime = (value) => value ? new Intl.DateTimeFormat('zh-TW', { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false }).format(new Date(value)) : '尚未安排';
  const durationText = (ms) => `${String(Math.floor(ms / 60000)).padStart(2,'0')}:${String(Math.floor(ms / 1000) % 60).padStart(2,'0')}`;
  const parseTranscriptTimecode = (value) => {
    const match=String(value||'').trim().match(/^(\d{1,6}):([0-5]\d)$/);
    if(!match)throw new Error('請以分:秒輸入時間碼，例如 03:25。');
    return (Number(match[1])*60+Number(match[2]))*1000;
  };
  const audioExtension = (type) => ({'audio/webm':'webm','audio/ogg':'ogg','audio/mp4':'m4a','audio/mpeg':'mp3','audio/wav':'wav','audio/x-wav':'wav'}[String(type||'').split(';')[0].toLowerCase()]||'audio');
  const safeFileName = (value) => String(value||'會議錄音').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'-').trim().slice(0,100)||'會議錄音';
  function isUnassignedSpeaker(value) { return !String(value||'').trim() || ['未標記','未標示','未分辨','未知發言者'].includes(String(value).trim()); }
  function transcriptSegmentMarkup(segment, editable = true) {
    const speaker=String(segment.speaker||'').trim();
    const speakerMarkup=isUnassignedSpeaker(speaker)?'':`<strong class="transcript-speaker">${escapeHtml(speaker)}</strong>`;
    const candidateBadge=segment.transcriptionSource==='manual-candidate'?'<span class="transcript-source-badge">候選文字・人工採用</span>':'';
    const hasSavedSource=Boolean(segment.recordingId&&state.meeting?.recordings?.some((recording)=>recording.id===segment.recordingId));
    const rerunButton=editable&&segment.id&&hasSavedSource?`<button type="button" class="transcript-edit-button" data-action="rerun-transcript-segment" data-id="${escapeHtml(segment.id)}" aria-label="針對此片段建立重辨識候選" ${state.transcriptionBusy?'disabled':''}>重辨識此段</button>`:'';
    const revisions=Array.isArray(segment.revisions)?segment.revisions:[];
    const history=revisions.length?`<details class="transcript-revision-history"><summary>版本紀錄（${revisions.length}）</summary><ol>${revisions.map((revision)=>`<li><time>${escapeHtml(dateTime(revision.archivedAt))}</time><p>${escapeHtml(revision.text)}</p>${!isUnassignedSpeaker(revision.speaker)?`<span>${escapeHtml(revision.speaker)}</span>`:''}</li>`).join('')}</ol></details>`:'';
    return `<article class="transcript-segment" data-timestamp="${Number(segment.timestampMs)||0}"><span class="transcript-time">${durationText(Number(segment.timestampMs)||0)}</span><div class="transcript-segment-content"><div class="transcript-segment-view"><div class="transcript-segment-line">${candidateBadge}${speakerMarkup}<p class="transcript-text">${escapeHtml(segment.text)}</p></div>${rerunButton}${editable&&segment.id?`<button type="button" class="transcript-edit-button" data-action="edit-transcript-segment" data-id="${escapeHtml(segment.id)}">編輯</button>`:''}</div>${history}${editable&&segment.id?`<form class="transcript-edit-form" data-form="edit-transcript-segment" data-id="${escapeHtml(segment.id)}" hidden><textarea name="text" aria-label="修正逐字稿內容" rows="2" required>${escapeHtml(segment.text)}</textarea><div class="transcript-edit-actions"><input name="speaker" aria-label="發言者" placeholder="發言者（選填）" value="${escapeHtml(isUnassignedSpeaker(speaker)?'':speaker)}"><button class="button button-secondary button-small">儲存修正</button><button type="button" class="button button-quiet button-small" data-action="cancel-transcript-edit">取消</button></div></form>`:''}</div></article>`;
  }
  function fitTranscriptViewport() {
    const panel=$('#transcript-scroll');
    if(!panel)return;
    const card=panel.closest('.meeting-panel');
    const below=[...(card?.querySelectorAll('.transcript-resize-grip,.transcript-ai-actions,.manual-transcript,.recording-footer')||[])].reduce((height,element)=>height+element.getBoundingClientRect().height,0);
    const availableHeight=Math.floor(window.innerHeight-panel.getBoundingClientRect().top-below-30);
    const fitted=state.transcriptHeightPx||Math.max(140,Math.min(500,availableHeight));
    panel.style.maxHeight='650px';
    panel.style.height=`${fitted}px`;
    $('#transcript-resize-grip')?.setAttribute('aria-valuenow',String(fitted));
  }
  function scrollTranscriptToLatest(behavior='auto') {
    const panel=$('#transcript-scroll');
    if(panel)panel.scrollTo({top:panel.scrollHeight,behavior});
  }
  function applyTranscriptHeight(value) {
    const panel=$('#transcript-scroll'),grip=$('#transcript-resize-grip');
    if(!panel||!grip)return;
    const height=Math.max(140,Math.min(650,Number(value)||140));
    panel.style.height=`${height}px`;grip.setAttribute('aria-valuenow',String(height));
    return height;
  }
  function saveTranscriptHeight(value) {
    const height=applyTranscriptHeight(value);
    if(!height)return;
    state.transcriptHeightPx=height;
    try{localStorage.setItem('meetroom:transcript-height',String(height));}catch{}
  }
  let transcriptResize=null;
  document.addEventListener('pointerdown',(event)=>{
    const grip=event.target.closest('#transcript-resize-grip'),panel=$('#transcript-scroll');
    if(!grip||!panel)return;
    transcriptResize={pointerId:event.pointerId,startY:event.clientY,startHeight:panel.getBoundingClientRect().height};
    grip.setPointerCapture?.(event.pointerId);event.preventDefault();
  });
  document.addEventListener('pointermove',(event)=>{
    if(!transcriptResize||event.pointerId!==transcriptResize.pointerId)return;
    applyTranscriptHeight(transcriptResize.startHeight+event.clientY-transcriptResize.startY);
  });
  function finishTranscriptResize(event) {
    if(!transcriptResize||event.pointerId!==transcriptResize.pointerId)return;
    const height=$('#transcript-scroll')?.getBoundingClientRect().height;
    transcriptResize=null;
    if(height)saveTranscriptHeight(height);
  }
  document.addEventListener('pointerup',finishTranscriptResize);
  document.addEventListener('pointercancel',finishTranscriptResize);
  document.addEventListener('keydown',(event)=>{
    if(!event.target.matches('#transcript-resize-grip'))return;
    const panel=$('#transcript-scroll');if(!panel)return;
    const current=panel.getBoundingClientRect().height,large=event.shiftKey?120:36;
    let next;
    if(event.key==='ArrowUp')next=current+large;
    else if(event.key==='ArrowDown')next=current-large;
    else if(event.key==='PageUp')next=current+120;
    else if(event.key==='PageDown')next=current-120;
    else if(event.key==='Home')next=140;
    else if(event.key==='End')next=650;
    else return;
    event.preventDefault();saveTranscriptHeight(next);
  });
  window.addEventListener('resize',()=>requestAnimationFrame(fitTranscriptViewport));
  const currentOffset = () => state.startedAt ? Math.max(0,(Number(state.runOffset)||0)+Date.now()-state.startedAt) : state.elapsed;
  const project = (id) => state.data?.projects.find((item) => item.id === id);
  const meeting = (id) => state.data?.meetings.find((item) => item.id === id);
  const route = () => {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    if (!parts.length || parts[0] === 'home') return { page:'home' };
    if (parts[0] === 'work') return { page:'work' };
    if (parts[0] === 'meetings') return { page:'meetings' };
    if (parts[0] === 'project' && parts[1]) return { page:'project', id:parts[1], tab:parts[2] || 'overview' };
    if (parts[0] === 'meeting' && parts[1]) return { page:'meeting', id:parts[1] };
    return { page:'home' };
  };

  const pagesMode = location.protocol === 'https:' || location.hostname.endsWith('github.io');
  const browserAudioUrls = new Map();
  let idbPromise, recordingDbPromise, ignoreNextHashChange=false;
  const PENDING_CHUNK_WARNING_BYTES = 200 * 1024 * 1024;
  const RECORDING_AUDIO_BITS_PER_SECOND = 96_000;
  function openLocalDB() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve,reject)=>{
      // Opening without a version avoids blocking behind older tabs that still
      // hold the previous database version. Chunk storage has its own DB below.
      const request=indexedDB.open('meetroom-local-v1');
      request.onupgradeneeded=()=>{ const db=request.result; for(const name of ['projects','meetings','segments','captures','tasks','audio']) if(!db.objectStoreNames.contains(name)) db.createObjectStore(name,{keyPath:'id'}); };
      request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>db.close();navigator.storage?.persist?.().catch(()=>{});resolve(db);};
      request.onerror=()=>{idbPromise=null;reject(request.error||new Error('無法開啟瀏覽器資料庫。'));};
      request.onblocked=()=>{idbPromise=null;reject(new Error('瀏覽器資料庫正被其他分頁更新。請關閉舊版會議分頁後重新載入。'));};
    }).catch(error=>{idbPromise=null;throw error;});
    return idbPromise;
  }
  async function openRecordingDB() {
    const local=await openLocalDB();if(local.objectStoreNames.contains('recordingChunks'))return local;
    if(recordingDbPromise)return recordingDbPromise;
    recordingDbPromise=new Promise((resolve,reject)=>{
      const request=indexedDB.open('meetroom-recording-chunks-v1',3);
      request.onupgradeneeded=()=>{const db=request.result;if(!db.objectStoreNames.contains('recordingChunks')){const store=db.createObjectStore('recordingChunks',{keyPath:'id'});store.createIndex('meetingId','meetingId',{unique:false});}const asr=db.objectStoreNames.contains('asrWindows')?request.transaction.objectStore('asrWindows'):db.createObjectStore('asrWindows',{keyPath:'id'});for(const name of ['sessionId','meetingId','status'])if(!asr.indexNames.contains(name))asr.createIndex(name,name,{unique:false});};
      request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>db.close();resolve(db);};
      request.onerror=()=>{recordingDbPromise=null;reject(request.error||new Error('無法開啟錄音暫存資料庫。'));};
      request.onblocked=()=>{recordingDbPromise=null;reject(new Error('錄音暫存資料庫正在更新，請重新載入頁面。'));};
    }).catch(error=>{recordingDbPromise=null;throw error;});
    return recordingDbPromise;
  }
  async function storeAll(name,mode='readonly',work) {
    const db=await openLocalDB();
    return new Promise((resolve,reject)=>{ const tx=db.transaction(name,mode), store=tx.objectStore(name); let result;
      try { result=work(store); } catch(error) { reject(error); return; }
      tx.oncomplete=()=>resolve(result?.result); tx.onerror=()=>reject(tx.error); tx.onabort=()=>reject(tx.error);
    });
  }
  async function localRead(name,key) { const db=await openLocalDB(); return new Promise((resolve,reject)=>{const r=db.transaction(name).objectStore(name).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}); }
  async function localAll(name) { const db=await openLocalDB(); return new Promise((resolve,reject)=>{const r=db.transaction(name).objectStore(name).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}); }
  async function localAllRecordingChunks() { const db=await openRecordingDB();return new Promise((resolve,reject)=>{const r=db.transaction('recordingChunks').objectStore('recordingChunks').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}); }
  async function localRecordingChunks(meetingId) { return (await localAllRecordingChunks()).filter(item=>item.meetingId===meetingId).sort((a,b)=>a.sequence-b.sequence); }
  async function clearLocalRecordingChunks(meetingId) { const chunks=await localRecordingChunks(meetingId);if(!chunks.length)return;const db=await openRecordingDB();await new Promise((resolve,reject)=>{const tx=db.transaction('recordingChunks','readwrite'),store=tx.objectStore('recordingChunks');chunks.forEach(item=>store.delete(item.id));tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('無法清理暫存錄音片段。'));}); }
  async function hasPendingAsrWindows() {
    const db=await openRecordingDB();
    return new Promise((resolve,reject)=>{const request=db.transaction('asrWindows').objectStore('asrWindows').openCursor();request.onsuccess=()=>{const cursor=request.result;if(!cursor){resolve(false);return;}if(cursor.value.status!=='transcript_saved'){resolve(true);return;}cursor.continue();};request.onerror=()=>reject(request.error||new Error('無法檢查待辨識佇列。'));});
  }
  async function clearAsrWindows(meetingIds=null) {
    const ids=meetingIds?new Set(meetingIds):null;if(ids&&!ids.size)return;
    const db=await openRecordingDB();
    await new Promise((resolve,reject)=>{const tx=db.transaction('asrWindows','readwrite'),store=tx.objectStore('asrWindows');
      if(!ids)store.clear();
      else for(const meetingId of ids){const request=store.index('meetingId').openCursor(IDBKeyRange.only(meetingId));request.onsuccess=()=>{const cursor=request.result;if(cursor){cursor.delete();cursor.continue();}};request.onerror=()=>{try{tx.abort();}catch{}};}
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error('無法清理待辨識音訊。'));tx.onabort=()=>reject(tx.error||new Error('清理待辨識音訊已中止。'));
    });
  }
  function stopLiveTranscriptionWorker() {
    state.liveAsrProvider?.close();state.liveAsrProvider=null;state.liveWorkerProvider?.close();state.liveWorkerProvider=null;state.liveAsrProviderPromise=null;state.liveTranscriptionWorker?.terminate();state.liveTranscriptionWorker=null;state.liveSessions.clear();state.liveSessionId=null;
  }
  async function localDeleteProject(projectId) {
    const project=await localRead('projects',projectId);if(!project)throw new Error('找不到這個專案。');
    const meetings=(await localAll('meetings')).filter((item)=>item.projectId===projectId),meetingIds=new Set(meetings.map((item)=>item.id));
    const [segments,captures,tasks,audio,chunks]=await Promise.all([localAll('segments'),localAll('captures'),localAll('tasks'),localAll('audio'),localAllRecordingChunks()]);
    const related={segments:segments.filter((item)=>meetingIds.has(item.meetingId)),captures:captures.filter((item)=>meetingIds.has(item.meetingId)),tasks:tasks.filter((item)=>item.projectId===projectId),audio:audio.filter((item)=>meetingIds.has(item.meetingId)||meetingIds.has(item.id)),recordingChunks:chunks.filter((item)=>meetingIds.has(item.meetingId))};
    const db=await openLocalDB(),stores=['projects','meetings','segments','captures','tasks','audio'];
    await new Promise((resolve,reject)=>{const tx=db.transaction(stores,'readwrite');tx.objectStore('projects').delete(projectId);for(const item of meetings)tx.objectStore('meetings').delete(item.id);for(const name of ['segments','captures','tasks','audio'])for(const item of related[name])tx.objectStore(name).delete(item.id);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error('刪除專案資料失敗。'));tx.onabort=()=>reject(tx.error||new Error('刪除專案資料已中止。'));});
    const chunkDb=await openRecordingDB();await new Promise((resolve,reject)=>{const tx=chunkDb.transaction('recordingChunks','readwrite');for(const item of related.recordingChunks)tx.objectStore('recordingChunks').delete(item.id);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
    await clearAsrWindows([...meetingIds]);
    for(const item of related.audio)replaceAudioObjectURL(item.id);for(const meeting of meetings){try{localStorage.removeItem(transcriptionMarkerKey(meeting.id));}catch{}}
    return {deleted:true,projectId};
  }
  async function persistRecordingChunk(meetingId,blob,sequence,timestampMs,sessionOffsetMs=0) {
    const db=await openRecordingDB();
    await new Promise((resolve,reject)=>{const tx=db.transaction('recordingChunks','readwrite');tx.objectStore('recordingChunks').put({id:`${meetingId}:${sequence}`,meetingId,sequence,timestampMs,sessionOffsetMs,blob});tx.oncomplete=resolve;tx.onerror=(event)=>reject(event.target.error||tx.error);tx.onabort=()=>reject(tx.error||new Error('錄音片段保存失敗。'));});
    if(!pagesMode){state.sourceUpload=state.sourceUpload.then(()=>uploadSpooledChunk(meetingId,sequence));}
  }
  async function uploadRecordingChunk(item) {
    const {meetingId,sequence}=item;
    await api(`/api/meetings/${meetingId}/audio-chunks`,{method:'POST',headers:{'content-type':item.blob.type||'application/octet-stream','x-audio-chunk-index':String(sequence),'x-recording-offset-ms':String(item.sessionOffsetMs||0),'x-recording-timestamp-ms':String(item.timestampMs||0)},body:item.blob});
  }
  async function uploadSpooledChunk(meetingId,sequence) {
    const id=`${meetingId}:${sequence}`,item=await localReadRecordingChunk(id);if(!item)return;
    let delayMs=1000;
    while(true){
      try{
        await uploadRecordingChunk(item);
        await deleteLocalRecordingChunk(id);return;
      }catch(error){if(!state.sourceUploadWarned){toast(`錄音片段已先保存到本機佇列，正在重試上傳：${error.message}`,true);state.sourceUploadWarned=true;}await new Promise((resolve)=>setTimeout(resolve,delayMs));delayMs=Math.min(delayMs*2,15000);}
    }
  }
  async function localReadRecordingChunk(id){const db=await openRecordingDB();return new Promise((resolve,reject)=>{const r=db.transaction('recordingChunks').objectStore('recordingChunks').get(id);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
  async function deleteLocalRecordingChunk(id){const db=await openRecordingDB();await new Promise((resolve,reject)=>{const tx=db.transaction('recordingChunks','readwrite');tx.objectStore('recordingChunks').delete(id);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
  const localPut=async(name,value)=>{ const db=await openLocalDB(); return new Promise((resolve,reject)=>{const tx=db.transaction(name,'readwrite');tx.objectStore(name).put(value);tx.oncomplete=()=>resolve(value);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('資料保存失敗。'));}).catch(error=>{if(error?.name==='QuotaExceededError')throw new Error('瀏覽器儲存空間不足。請先匯出備份或移除不需要的錄音後再試。');throw error;}); };
  const localDelete=async(name,key)=>{const db=await openLocalDB();return new Promise((resolve,reject)=>{const tx=db.transaction(name,'readwrite');tx.objectStore(name).delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});};
  async function updateLocalCapture(captureId,body) {
    const db=await openLocalDB();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['captures','meetings','projects','tasks'],'readwrite');
      let result,abortReason;
      const abort=(message)=>{abortReason=new Error(message);try{tx.abort();}catch{reject(abortReason);}};
      const captures=tx.objectStore('captures'),meetings=tx.objectStore('meetings'),projects=tx.objectStore('projects'),tasks=tx.objectStore('tasks');
      const request=captures.get(captureId);
      request.onsuccess=()=>{
        const capture=request.result;if(!capture){abort('找不到這項會議結論。');return;}
        const meetingRequest=meetings.get(capture.meetingId);
        meetingRequest.onsuccess=()=>{
          const meeting=meetingRequest.result;if(!meeting){abort('找不到來源會議。');return;}
          const projectRequest=projects.get(meeting.projectId);
          projectRequest.onsuccess=()=>{
            const parentProject=projectRequest.result;
            if(!parentProject||['completed','archived'].includes(parentProject.status)){abort('專案已封存，會議結論不能再修改。');return;}
            const text=body.text===undefined?capture.text:String(body.text||'').trim();
            if(!text||text.length>5000){abort('結論內容不可空白，且不可超過 5,000 字。');return;}
            const assignee=body.assignee===undefined?capture.assignee:(String(body.assignee||'').trim().slice(0,120)||null);
            const dueDate=body.dueDate===undefined?capture.dueDate:(body.dueDate||null);
            const stamp=new Date().toISOString();
            Object.assign(capture,{text,assignee,dueDate,updatedAt:stamp});captures.put(capture);result=capture;
            if(capture.taskId){const taskRequest=tasks.get(capture.taskId);taskRequest.onsuccess=()=>{const task=taskRequest.result;if(task){Object.assign(task,{title:text,assignee,dueDate,updatedAt:stamp});tasks.put(task);}};}
          };
        };
      };
      tx.oncomplete=()=>resolve({capture:result});
      tx.onabort=()=>reject(abortReason||tx.error||new Error('會議結論更新失敗。'));
      tx.onerror=()=>reject(tx.error||new Error('會議結論更新失敗。'));
    });
  }
  async function confirmLocalCapture(captureId,body) {
    const db=await openLocalDB();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['captures','meetings','tasks'],'readwrite');
      let result, abortReason;
      const abort=(message)=>{abortReason=new Error(message);try{tx.abort();}catch{reject(abortReason);}};
      const captures=tx.objectStore('captures'), tasks=tx.objectStore('tasks');
      const request=captures.get(captureId);
      request.onsuccess=()=>{
        const capture=request.result;
        if(!capture){abort('找不到這項會議結論。');return;}
        if(capture.status==='confirmed'){
          if(capture.taskId){const taskRequest=tasks.get(capture.taskId);taskRequest.onsuccess=()=>{result={capture,task:taskRequest.result||null};};}
          else result={capture,task:null};
          return;
        }
        if(capture.status!=='pending'){abort('這項內容已略過，無法再確認。');return;}
        Object.assign(capture,{assignee:body.assignee||null,dueDate:body.dueDate||null,status:'confirmed',updatedAt:new Date().toISOString()});
        if(capture.type!=='action'){captures.put(capture);result={capture,task:null};return;}
        const meetingRequest=tx.objectStore('meetings').get(capture.meetingId);
        meetingRequest.onsuccess=()=>{
          const meeting=meetingRequest.result;
          if(!meeting){abort('找不到來源會議，無法建立專案工作。');return;}
          const task={id:crypto.randomUUID(),projectId:meeting.projectId,meetingId:meeting.id,sourceCaptureId:capture.id,sourceTimestampMs:capture.timestampMs,title:capture.text,description:'',assignee:capture.assignee,dueDate:capture.dueDate,status:'todo',createdAt:new Date().toISOString()};
          capture.taskId=task.id;
          tasks.put(task);captures.put(capture);result={capture,task};
        };
      };
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(abortReason||tx.error||new Error('資料保存失敗。'));
      tx.onerror=()=>reject(tx.error||new Error('資料保存失敗。'));
    });
  }
  function audioObjectURL(id,blob) { const existing=browserAudioUrls.get(id); if(existing)return existing; const url=URL.createObjectURL(blob); browserAudioUrls.set(id,url); return url; }
  function replaceAudioObjectURL(id) { const existing=browserAudioUrls.get(id); if(existing)URL.revokeObjectURL(existing); browserAudioUrls.delete(id); }
  window.addEventListener('pagehide',()=>{ for(const url of browserAudioUrls.values())URL.revokeObjectURL(url); browserAudioUrls.clear(); });
  window.addEventListener('beforeunload',(event)=>{if(state.recorder||state.pendingAudio||state.chunks.length){event.preventDefault();event.returnValue='';}});
  const parseBody=(options)=>{try{return JSON.parse(options.body||'{}')}catch{return {}}};
  async function localBootstrap() {
    let projects=await localAll('projects');
    if(!projects.length) {
      const p={id:crypto.randomUUID(),name:'我的第一個專案',description:'建立專案，開始把會議結論接成可追蹤的工作。',status:'active',createdAt:new Date().toISOString()};
      await localPut('projects',p); projects=[p];
    }
    const meetings=await localAll('meetings'), tasks=await localAll('tasks'), captures=await localAll('captures');
    return {workspace:{name:'我的工作區'},projects:projects.map(p=>({...p,openTasks:tasks.filter(t=>t.projectId===p.id&&t.status!=='done').length,totalTasks:tasks.filter(t=>t.projectId===p.id).length})),meetings,tasks,captures};
  }
  async function localApi(path,options={}) {
    const method=options.method||'GET', body=parseBody(options), uuid=()=>crypto.randomUUID();
    if(path==='/api/bootstrap') return localBootstrap();
    if(method==='POST'&&path==='/api/projects'){const project={id:uuid(),name:body.name,description:body.description||'',status:'active',createdAt:new Date().toISOString()};await localPut('projects',project);return {project};}
    if(method==='POST'&&path==='/api/meetings'){const meeting={id:uuid(),projectId:body.projectId,title:body.title,agenda:body.agenda||'',participants:body.participants||[],status:'scheduled',startsAt:new Date().toISOString(),createdAt:new Date().toISOString()};await localPut('meetings',meeting);return {meeting};}
    let m=path.match(/^\/api\/projects\/([^/]+)$/); if(method==='PATCH'&&m){const project=await localRead('projects',m[1]);if(!project)throw new Error('找不到這個專案。');Object.assign(project,body,{updatedAt:new Date().toISOString()});await localPut('projects',project);return {project};}
    if(method==='DELETE'&&m)return localDeleteProject(m[1]);
    m=path.match(/^\/api\/meetings\/([^/]+)$/);
    if(method==='GET'&&m){const meeting=await localRead('meetings',m[1]);if(!meeting)throw new Error('找不到這場會議。');const [segments,captures]=await Promise.all([localAll('segments'),localAll('captures')]);meeting.segments=segments.filter(x=>x.meetingId===meeting.id).sort((a,b)=>a.timestampMs-b.timestampMs);meeting.captures=captures.filter(x=>x.meetingId===meeting.id);meeting.transcriptionCandidates=meeting.transcriptionCandidates||[];meeting.recordings=[];meeting.audio=null;meeting.audioDetailsLoading=true;meeting.recordingChunks=meeting.status==='live'?await localRecordingChunks(meeting.id):[];return {meeting};}
    if(method==='PATCH'&&m){const meeting=await localRead('meetings',m[1]);if(!meeting)throw new Error('找不到這場會議。');Object.assign(meeting,body,{updatedAt:new Date().toISOString()});if(body.status==='completed'||body.status==='review')meeting.endsAt=new Date().toISOString();else if(body.status==='live')meeting.endsAt=null;await localPut('meetings',meeting);return {meeting};}
    m=path.match(/^\/api\/segments\/([^/]+)$/); if(method==='PATCH'&&m){const segment=await localRead('segments',m[1]);if(!segment)throw new Error('找不到這段逐字稿。');const text=String(body.text||'').trim();if(!text)throw new Error('逐字稿內容不可空白。');if(text.length>20000)throw new Error('逐字稿內容不可超過 20,000 字。');const speaker=String(body.speaker||'').trim().slice(0,120)||'未標記',updatedAt=new Date().toISOString();if(segment.text!==text||segment.speaker!==speaker){segment.revisions=[...(Array.isArray(segment.revisions)?segment.revisions:[]),{id:crypto.randomUUID(),timestampMs:segment.timestampMs||0,speaker:segment.speaker||'未標記',text:segment.text,transcriptionSource:segment.transcriptionSource||null,recordingId:segment.recordingId||null,archivedAt:updatedAt}];}Object.assign(segment,{text,speaker,updatedAt});await localPut('segments',segment);return {segment};}
    m=path.match(/^\/api\/meetings\/([^/]+)\/transcription-candidates\/([^/]+)\/adopt$/);if(method==='POST'&&m){const [,meetingId,candidateId]=m,meeting=await localRead('meetings',meetingId);if(!meeting)throw new Error('找不到這場會議。');const candidate=(meeting.transcriptionCandidates||[]).find((item)=>item.id===candidateId),segmentIndex=Number(body.segmentIndex),source=candidate?.segments?.[segmentIndex];if(!source||!Number.isInteger(segmentIndex)||segmentIndex<0)throw new Error('找不到這段候選文字。');if(source.adoptedSegmentId){const existing=await localRead('segments',source.adoptedSegmentId);if(existing)return {segment:existing};}const segment={id:uuid(),meetingId,timestampMs:source.timestampMs,speaker:source.speaker||'未標記',text:source.text,transcriptionSource:'manual-candidate',recordingId:candidate.recordingId,createdAt:new Date().toISOString(),revisions:[]};await localPut('segments',segment);source.adoptedSegmentId=segment.id;await localPut('meetings',meeting);return {segment};}
    m=path.match(/^\/api\/meetings\/([^/]+)\/(segments|captures|audio|finish|transcription-candidates)$/);
    if(m){const [,meetingId,kind]=m;
      if(kind==='transcription-candidates'&&method==='POST'){
        const meeting=await localRead('meetings',meetingId);if(!meeting)throw new Error('找不到這場會議。');
        const recording=await localRead('audio',body.recordingId);if(!recording||recording.meetingId!==meetingId)throw new Error('找不到這場會議的來源錄音。');
        const sourceSegmentId=body.sourceSegmentId==null?null:String(body.sourceSegmentId).trim();
        if(sourceSegmentId){const source=await localRead('segments',sourceSegmentId);if(sourceSegmentId.length>120||!source||source.meetingId!==meetingId||source.recordingId!==recording.id)throw new Error('所選逐字稿片段不屬於這段錄音。');}
        if(!Array.isArray(body.segments)||!body.segments.length||body.segments.length>500)throw new Error('候選逐字稿必須包含 1 到 500 段。');
        const segments=body.segments.map((item)=>{const text=String(item?.text||'').trim(),timestampMs=Number(item?.timestampMs);if(!text||text.length>20000||!Number.isFinite(timestampMs)||timestampMs<(recording.offsetMs||0)||(recording.durationMs>0&&timestampMs>(recording.offsetMs||0)+recording.durationMs))throw new Error('候選逐字稿內容或時間碼無效。');return {timestampMs,speaker:String(item.speaker||'').trim().slice(0,120)||'未標記',text};});
        const candidate={id:uuid(),meetingId,recordingId:recording.id,sourceSegmentId:sourceSegmentId||null,segments,createdAt:new Date().toISOString()};meeting.transcriptionCandidates=[...(meeting.transcriptionCandidates||[]),candidate];await localPut('meetings',meeting);return {candidate};
      }
      if(kind==='segments'&&method==='POST'){const segment={id:uuid(),meetingId,...body,createdAt:new Date().toISOString()};await localPut('segments',segment);return {segment};}
      if(kind==='captures'&&method==='POST'){const capture={id:uuid(),meetingId,...body,status:'pending',createdAt:new Date().toISOString()};await localPut('captures',capture);return {capture};}
      if(kind==='audio'&&method==='POST'){const blob=options.body,headers=options.headers||{},id=headers['x-recording-id']||uuid(),offsetMs=Number(headers['x-recording-offset-ms'])||0,durationMs=Number(headers['x-recording-duration-ms'])||0,existing=await localRead('audio',id);if(existing&&existing.meetingId!==meetingId)throw new Error('Recording id is already in use.');const item=existing||{id,meetingId,blob,offsetMs,durationMs,createdAt:new Date().toISOString()};if(!existing)await localPut('audio',item);await clearLocalRecordingChunks(meetingId);return {recording:{id,url:audioObjectURL(id,item.blob),bytes:item.blob.size,type:item.blob.type,offsetMs,durationMs,createdAt:item.createdAt}};}
      if(kind==='finish'&&method==='POST'){const meeting=await localRead('meetings',meetingId);Object.assign(meeting,{status:'review',endsAt:new Date().toISOString()});await localPut('meetings',meeting);return {meeting};}
    }
    m=path.match(/^\/api\/captures\/([^/]+)(?:\/(confirm|reject))?$/);if(m){let capture=await localRead('captures',m[1]);if(!capture)throw new Error('找不到這項會議結論。');if(method==='PATCH')return updateLocalCapture(m[1],body);if(method==='POST'&&m[2]==='reject'){capture.status='rejected';await localPut('captures',capture);return {capture};}if(method==='POST'&&m[2]==='confirm')return confirmLocalCapture(m[1],body);}
    m=path.match(/^\/api\/tasks(?:\/([^/]+))?$/);if(m){if(method==='POST'){const task={id:uuid(),...body,status:'todo'};await localPut('tasks',task);return {task};}if(method==='PATCH'){const task=await localRead('tasks',m[1]);Object.assign(task,body);await localPut('tasks',task);return {task};}}
    throw new Error('這項操作目前無法完成。');
  }
  async function api(path, options = {}) {
    if(pagesMode) return localApi(path,options);
    const sessionToken = sessionStorage.getItem('flowmeet.localSessionToken') || '';
    const response = await fetch(path, { ...options, headers: { ...(options.body instanceof Blob ? {} : { 'content-type':'application/json' }), ...(sessionToken ? { authorization:`Bearer ${sessionToken}` } : {}), ...(options.headers || {}) } });
    const contentType = response.headers.get('content-type') || '';
    const body = contentType.includes('application/json') ? await response.json() : await response.blob();
    if (!response.ok) throw new Error(body?.error?.message || '目前無法完成操作，請稍後再試。');
    return body;
  }
  async function decodeRecording(blob) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) throw new Error('此瀏覽器無法解碼錄音；請用最新版本的 Chrome、Edge 或 Safari。');
    const context = new Audio();
    try {
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      const sourceRate = decoded.sampleRate, targetRate = 16000;
      const length = Math.ceil(decoded.length * targetRate / sourceRate), mono = new Float32Array(length);
      for (let channel=0; channel<decoded.numberOfChannels; channel++) {
        const data=decoded.getChannelData(channel);
        for(let i=0;i<length;i++){const pos=i*sourceRate/targetRate,left=Math.floor(pos),fraction=pos-left;mono[i]+=((data[left]||0)*(1-fraction)+(data[Math.min(left+1,data.length-1)]||0)*fraction)/decoded.numberOfChannels;}
      }
      return { audio:mono, durationMs:decoded.duration*1000 };
    } finally { await context.close(); }
  }
  function rerunWavBase64(audio) {
    const wav=new Uint8Array(44+audio.length*2),view=new DataView(wav.buffer),write=(offset,value)=>{for(let i=0;i<value.length;i++)wav[offset+i]=value.charCodeAt(i);};
    write(0,'RIFF');view.setUint32(4,wav.length-8,true);write(8,'WAVE');write(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);write(36,'data');view.setUint32(40,audio.length*2,true);
    for(let i=0;i<audio.length;i++)view.setInt16(44+i*2,Math.max(-32768,Math.min(32767,Math.round(audio[i]*32767))),true);
    let binary='';const block=0x8000;for(let start=0;start<wav.length;start+=block)binary+=String.fromCharCode(...wav.subarray(start,Math.min(start+block,wav.length)));
    return btoa(binary);
  }
  async function rerunSelectedSegmentNative(meetingId,recording,segment) {
    const token=sessionStorage.getItem('flowmeet.localSessionToken')||'';
    const response=await fetch(recording.url,{headers:token?{authorization:`Bearer ${token}`}:{}});
    if(!response.ok)throw new Error('無法讀取來源錄音檔。');
    const decoded=await decodeRecording(await response.blob());
    const rerunWindow=window.FlowmeetTranscriptionRerunWindow?.calculateRerunWindow({recording,segment,segments:state.meeting?.segments||[],audioDurationMs:decoded.durationMs,sampleRate:16000});
    if(!rerunWindow)throw new Error('單段重辨識功能尚未載入。');
    const cropped=window.FlowmeetTranscriptionRerunWindow.sliceRerunAudio(decoded.audio,rerunWindow);
    const result=await api(`/api/meetings/${meetingId}/recordings/${encodeURIComponent(recording.id)}/segments/${encodeURIComponent(segment.id)}/rerun-native`,{method:'POST',body:json({cropStartMs:rerunWindow.startMs,audioWavBase64:rerunWavBase64(cropped),language:'zh',terms:window.FlowmeetTranscriptionTerms?.readTerms(localStorage,state.meeting?.projectId)||[]})});
    return result;
  }
  const TRANSCRIPTION_CHUNK_SECONDS = 180;
  const TRANSCRIPTION_OVERLAP_SECONDS = 5;
  async function readRecordingDurationMs(item) {
    const known=Number(item.durationMs);
    if(Number.isFinite(known)&&known>0)return known;
    if(!item.url)throw new Error('無法讀取錄音長度，為避免記憶體不足，本次不會開始辨識。');
    const audio=document.createElement('audio'); audio.preload='metadata'; audio.src=item.url;
    try {
      await new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(new Error('讀取錄音長度逾時，請重新載入後再試。')),15000);
        audio.onloadedmetadata=()=>{clearTimeout(timeout);resolve();};
        audio.onerror=()=>{clearTimeout(timeout);reject(new Error('無法讀取錄音長度，請確認錄音檔仍可播放。'));};
      });
      const durationMs=audio.duration*1000;
      if(!Number.isFinite(durationMs)||durationMs<=0)throw new Error('無法讀取錄音長度，為避免記憶體不足，本次不會開始辨識。');
      return durationMs;
    } finally { audio.removeAttribute('src'); audio.load(); }
  }
  function transcriptionMarkerKey(meetingId) { return `meetroom:local-whisper:completed:${meetingId}`; }
  function readTranscriptionMarkers(meetingId) {
    try { const value=JSON.parse(localStorage.getItem(transcriptionMarkerKey(meetingId))||'[]');return new Set(Array.isArray(value)?value.filter((id)=>typeof id==='string'):[]); }
    catch { return new Set(); }
  }
  function saveTranscriptionMarker(meetingId, recordingId) {
    try { const done=readTranscriptionMarkers(meetingId);done.add(String(recordingId));localStorage.setItem(transcriptionMarkerKey(meetingId),JSON.stringify([...done]));return true; }
    catch { return false; }
  }
  async function transcribeMeetingRecordings(candidateRecordingId=null,targetSegmentId=null) {
    if(state.transcriptionBusy||!state.meeting)return;
    const selectedSegment=targetSegmentId?(state.meeting.segments||[]).find((segment)=>segment.id===targetSegmentId):null;
    if(targetSegmentId&&!selectedSegment){toast('找不到要重辨識的逐字稿片段。',true);return;}
    if(selectedSegment&&(!selectedSegment.recordingId||!state.meeting.recordings?.some((item)=>item.id===selectedSegment.recordingId))){toast('找不到這段逐字稿對應的已保存錄音。',true);return;}
    if(selectedSegment&&candidateRecordingId&&candidateRecordingId!==selectedSegment.recordingId){toast('逐字稿片段和來源錄音不一致。',true);return;}
    candidateRecordingId=selectedSegment?.recordingId||candidateRecordingId;
    const meetingId=state.meeting.id, done=readTranscriptionMarkers(state.meeting.id), rerunAsCandidate=Boolean(candidateRecordingId), recordings=[...(state.meeting.recordings||[])].filter((item)=>rerunAsCandidate?item.id===candidateRecordingId:!done.has(item.id)).sort((a,b)=>(a.offsetMs||0)-(b.offsetMs||0));
    if(!recordings.length){toast(rerunAsCandidate?'找不到這段錄音，請重新載入會議。':'這場會議的錄音都已解析完成。',true);return;}
    const candidateSegments=[];
    state.transcriptionBusy=true;state.transcriptionMessage=selectedSegment?'正在重新辨識所選片段…':rerunAsCandidate?'正在重新辨識錄音並建立候選…':'準備本機辨識…';renderMeeting(state.route);
    if(!state.transcriptionBusy||state.meeting?.id!==meetingId)return;
    let nativeRerunError='';
    if(selectedSegment&&state.nativeWhisperAvailable&&!pagesMode){
      try{
        state.transcriptionMessage='使用原生 Whisper 重新辨識所選片段…';renderMeeting(state.route);
        const result=await rerunSelectedSegmentNative(meetingId,recordings[0],selectedSegment);
        if(state.meeting?.id!==meetingId)return;
        state.meeting.transcriptionCandidates=[...(state.meeting.transcriptionCandidates||[]),result.candidate];
        state.transcriptionBusy=false;state.transcriptionMessage='';state.data=null;await render();
        toast(result.backend==='cpu-fallback'?'原生 GPU 初始化失敗；已改用本機 CPU 建立候選。原逐字稿保留。':'已用原生 Whisper 保存所選片段候選；原逐字稿與錄音未變更。');return;
      }catch(error){nativeRerunError=error.message||'原生辨識失敗';}
    }
    state.transcriptionMessage='準備本機語音模型…';renderMeeting(state.route);
    let worker;
    try { worker=new Worker('./transcription-worker.js?v=20261219-large3',{type:'module'}); } catch(error) { state.transcriptionBusy=false;state.transcriptionMessage='';toast(`無法啟動本機辨識：${error.message||'瀏覽器不支援背景工作程序。'}`,true);await render();return; }
    state.transcriptionWorker=worker;
    let traditionalizationFailed=false;
    worker.onmessage=async(event)=>{
      const message=event.data;
      if(message.type==='progress'){state.transcriptionMessage=message.message;const node=$('#transcription-progress');if(node)node.textContent=message.message;return;}
      if(message.type==='error'){state.transcriptionBusy=false;state.transcriptionWorker=null;state.decodedTranscriptionAudio=null;worker.terminate();state.transcriptionMessage='';toast(`逐字稿辨識失敗：${message.message}`,true);await render();return;}
      if(message.type==='result'){
        if(message.traditionalizationApplied===false)traditionalizationFailed=true;
        try {
          const current=state.meeting; if(!current||current.id!==meetingId)return;
          const recording=recordings[message.index], results=message.chunks.filter((item)=>item.text?.trim());
          for(const item of results){
            const timestampMs=message.offsetMs+Math.round((message.chunkOffsetMs||0)+item.start*1000), text=item.text.trim();
            if(rerunAsCandidate){candidateSegments.push({timestampMs,speaker:'未標記',text});continue;}
            const duplicate=state.meeting.segments.some((saved)=>saved.transcriptionSource==='local-whisper'&&saved.recordingId===recording.id&&saved.timestampMs===timestampMs&&saved.text?.trim()===text);
            if(duplicate)continue;
            const segment=await api(`/api/meetings/${meetingId}/segments`,{method:'POST',body:json({timestampMs,speaker:'未標記',text,transcriptionSource:'local-whisper',recordingId:recording.id})});if(state.meeting?.id===meetingId)state.meeting.segments.push(segment.segment);
          }
          if(message.chunkIndex+1<message.chunkCount){processChunk(message.index,message.chunkIndex+1);return;}
          const markerSaved=rerunAsCandidate?true:saveTranscriptionMarker(meetingId,recording.id);
          state.transcriptionMessage=`已完成第 ${message.index+1}/${recordings.length} 段錄音辨識`;
          state.decodedTranscriptionAudio=null;
          if(message.index+1<recordings.length){processRecording(message.index+1);return;}
          if(rerunAsCandidate){if(!candidateSegments.length)throw new Error('這段錄音沒有產生可供比對的候選文字；原逐字稿和錄音都未變更。');const result=await api(`/api/meetings/${meetingId}/transcription-candidates`,{method:'POST',body:json({recordingId:recording.id,sourceSegmentId:selectedSegment?.id,segments:candidateSegments})});state.meeting.transcriptionCandidates=[...(state.meeting.transcriptionCandidates||[]),result.candidate];}
          state.transcriptionBusy=false;state.transcriptionWorker=null;worker.terminate();state.transcriptionMessage='';await render();if(rerunAsCandidate)toast(`${selectedSegment&&nativeRerunError?`原生 Whisper 未完成（${nativeRerunError}），已改用本機 Web Whisper。`:''}${selectedSegment?'已保存所選片段的重辨識候選；原逐字稿與錄音未變更。請比對後再決定是否採用。':'已保存重辨識候選；原逐字稿與錄音未被覆蓋。請展開候選逐段比對，再手動編輯要採用的文字。'}`,Boolean(selectedSegment&&nativeRerunError));else if(!markerSaved)toast('瀏覽器未允許保存辨識完成標記；若重試，已保存的同段文字會略過，無語音結果的錄音則可能再次辨識。',true);if(traditionalizationFailed)toast('逐字稿已保存，但繁體轉換未能載入；請校對文字，確認後可直接編輯。',true);else if(!rerunAsCandidate&&!state.meeting.segments.some((s)=>s.recordingId===recording.id&&s.transcriptionSource==='local-whisper'))toast('這段錄音沒有足夠清楚的人聲；請確認麥克風收音，或手動補登逐字稿。',true);
        } catch(error){state.transcriptionBusy=false;state.transcriptionWorker=null;state.decodedTranscriptionAudio=null;worker.terminate();toast(`逐字稿保存失敗：${error.message}`,true);await render();}
      }
    };
    worker.onerror=async(event)=>{state.transcriptionBusy=false;state.transcriptionWorker=null;state.decodedTranscriptionAudio=null;worker.terminate();toast(`本機辨識程序無法啟動：${event.message||'請重新載入頁面後再試。'}`,true);await render();};
    const processRecording=async(index)=>{
      try{
        const item=recordings[index];state.transcriptionMessage=`正在解碼第 ${index+1}/${recordings.length} 段錄音…`;const node=$('#transcription-progress');if(node)node.textContent=state.transcriptionMessage;
        const sessionToken=sessionStorage.getItem('flowmeet.localSessionToken')||'';const blob=await fetch(item.url,{headers:sessionToken?{authorization:`Bearer ${sessionToken}`}:{}}).then((response)=>{if(!response.ok)throw new Error('無法讀取錄音檔。');return response.blob();});
        if(!blob.size)throw new Error(`第 ${index+1} 段錄音是空檔（0 bytes），沒有可辨識的音訊資料。`);
        const decoded=await decodeRecording(blob);
        if(selectedSegment){
          const rerunWindow=window.FlowmeetTranscriptionRerunWindow?.calculateRerunWindow({recording:item,segment:selectedSegment,segments:state.meeting.segments||[],audioDurationMs:decoded.audio.length/16000*1000,sampleRate:16000});
          if(!rerunWindow)throw new Error('單段重辨識功能尚未載入，請重新載入會議頁面。');
          const cropped=window.FlowmeetTranscriptionRerunWindow.sliceRerunAudio(decoded.audio,rerunWindow);
          state.decodedTranscriptionAudio=cropped;
          processChunk(index,0,cropped,Math.ceil(cropped.length/(TRANSCRIPTION_CHUNK_SECONDS*16000)),(Number(item.offsetMs)||0)+rerunWindow.startMs);
          return;
        }
        state.decodedTranscriptionAudio=decoded.audio;
        const chunkCount=Math.ceil(decoded.audio.length/(TRANSCRIPTION_CHUNK_SECONDS*16000));
        processChunk(index,0,decoded.audio,chunkCount,Number(item.offsetMs)||0);
      }catch(error){state.transcriptionBusy=false;state.transcriptionWorker=null;state.decodedTranscriptionAudio=null;worker.terminate();toast(`錄音解析失敗：${error.message}`,true);await render();}
    };
    const processChunk=(index,chunkIndex,audioBuffer,knownChunkCount,baseOffset)=>{
      try {
        const item=recordings[index];
        audioBuffer ||= state.decodedTranscriptionAudio;
        knownChunkCount ||= Math.ceil(audioBuffer.length/(TRANSCRIPTION_CHUNK_SECONDS*16000));
        baseOffset ??= Number(item.offsetMs)||0;
        const maxSamples=TRANSCRIPTION_CHUNK_SECONDS*16000, overlapSamples=TRANSCRIPTION_OVERLAP_SECONDS*16000;
        const start=chunkIndex===0?0:chunkIndex*maxSamples-overlapSamples, end=Math.min(audioBuffer.length,(chunkIndex+1)*maxSamples);
        const chunk=audioBuffer.slice(start,end); state.transcriptionMessage=`辨識錄音 ${index+1}/${recordings.length} · 區段 ${chunkIndex+1}/${knownChunkCount}`;const node=$('#transcription-progress');if(node)node.textContent=state.transcriptionMessage;
        worker.postMessage({type:'transcribe',audio:chunk,offsetMs:baseOffset,index,total:recordings.length,chunkIndex,chunkCount:knownChunkCount,chunkOffsetMs:start/16,trimBeforeMs:chunkIndex?TRANSCRIPTION_OVERLAP_SECONDS*1000:0},[chunk.buffer]);
      } catch(error){state.transcriptionBusy=false;state.transcriptionWorker=null;worker.terminate();state.decodedTranscriptionAudio=null;toast(`錄音解析失敗：${error.message}`,true);render();}
    };
    await processRecording(0);
  }
  async function transcribeNativeRecordings() {
    if(state.transcriptionBusy||!state.meeting)return;
    if(!state.nativeWhisperAvailable){toast('原生 Whisper 尚未設定 CLI 與模型。可直接使用下方「產生逐字稿」的本機 Web Whisper。',true);return;}
    const meetingId=state.meeting.id,recordings=[...(state.meeting.recordings||[])];
    if(!recordings.length){toast('原生辨識已完成。');return;}
    state.transcriptionBusy=true;let cpuFallbackUsed=false;
    try{
      for(let index=0;index<recordings.length;index++){
        if(state.meeting?.id!==meetingId)break;
        state.transcriptionMessage=`原生本機辨識 ${index+1}/${recordings.length}…`;renderMeeting(state.route);
        const result=await api(`/api/meetings/${meetingId}/recordings/${encodeURIComponent(recordings[index].id)}/transcribe`,{method:'POST',body:json({language:'zh',terms:window.FlowmeetTranscriptionTerms?.readTerms(localStorage,state.meeting.projectId)||[]})});
        cpuFallbackUsed ||= result.backend==='cpu-fallback';
        if(state.meeting?.id!==meetingId)return;
        const existing=new Set(state.meeting.segments.map(item=>item.id));
        state.meeting.segments.push(...result.segments.filter(item=>!existing.has(item.id)));
      }
      toast(cpuFallbackUsed?'原生 GPU 初始化失敗；已改用本機 CPU 完成辨識。':'原生本機辨識完成。');
    }catch(error){toast(`原生辨識未完成：${error.message}。原有錄音和逐字稿仍保留。`,true);}
    finally{state.transcriptionBusy=false;state.transcriptionMessage='';if(state.meeting?.id===meetingId){state.data=null;await render();}}
  }
  function chooseExportAudio() {
    return new Promise((resolve)=>{
      modalRoot.innerHTML=`<div class="modal-backdrop" data-action="close-modal"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="export-audio-title"><header class="modal-head"><div><h2 id="export-audio-title">匯出錄音</h2><p>錄音會另存為 ZIP，不會塞進 JSON。</p></div><button class="modal-close" type="button" data-export-choice="cancel" aria-label="關閉">×</button></header><div class="modal-body"><p class="modal-message">需要攜帶錄音時，請選擇「包含錄音」。匯出會下載 JSON 資料和一份錄音 ZIP。</p></div><footer class="modal-footer"><button type="button" class="button button-secondary" data-export-choice="cancel">取消</button><button type="button" class="button button-secondary" data-export-choice="no">只匯出資料</button><button type="button" class="button button-primary" data-export-choice="yes">包含錄音 ZIP</button></footer></section></div>`;
      const finish=(value)=>{modalRoot.removeEventListener('click',onClick);modalRoot.innerHTML='';resolve(value);};
      const onClick=(event)=>{const choice=event.target.closest('[data-export-choice]')?.dataset.exportChoice;if(choice==='yes')finish(true);else if(choice==='no')finish(false);else if(choice==='cancel'||event.target.classList.contains('modal-backdrop'))finish(null);};
      modalRoot.addEventListener('click',onClick);
    });
  }
  function zipCrc32(bytes) { let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0; }
  function zipU16(view,offset,value){view.setUint16(offset,value,true);} function zipU32(view,offset,value){view.setUint32(offset,value>>>0,true);}
  async function makeZip(files) {
    const encoder=new TextEncoder(),parts=[],central=[];let offset=0;
    for(const file of files){const name=encoder.encode(file.name),bytes=new Uint8Array(await file.blob.arrayBuffer()),crc=zipCrc32(bytes),local=new Uint8Array(30+name.length),lv=new DataView(local.buffer);
      zipU32(lv,0,0x04034b50);zipU16(lv,4,20);zipU16(lv,6,0x0800);zipU16(lv,8,0);zipU32(lv,14,crc);zipU32(lv,18,bytes.length);zipU32(lv,22,bytes.length);zipU16(lv,26,name.length);local.set(name,30);parts.push(local,bytes);
      const entry=new Uint8Array(46+name.length),cv=new DataView(entry.buffer);zipU32(cv,0,0x02014b50);zipU16(cv,4,20);zipU16(cv,6,20);zipU16(cv,8,0x0800);zipU16(cv,10,0);zipU32(cv,16,crc);zipU32(cv,20,bytes.length);zipU32(cv,24,bytes.length);zipU16(cv,28,name.length);zipU32(cv,42,offset);entry.set(name,46);central.push(entry);offset+=local.length+bytes.length;
    }
    const centralSize=central.reduce((sum,item)=>sum+item.length,0),end=new Uint8Array(22),ev=new DataView(end.buffer);zipU32(ev,0,0x06054b50);zipU16(ev,8,files.length);zipU16(ev,10,files.length);zipU32(ev,12,centralSize);zipU32(ev,16,offset);return new Blob([...parts,...central,end],{type:'application/zip'});
  }
  function downloadBlob(blob,filename){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
  async function recordingZipFiles(audio,chunks){const files=[],manifest={format:'meetroom-recordings',version:1,recordings:[],chunks:[]};
    for(let i=0;i<audio.length;i++){const item=audio[i],ext=audioExtension(item.blob?.type),name=`recordings/${safeFileName(item.meetingId)}-${String(i+1).padStart(3,'0')}.${ext}`;files.push({name,blob:item.blob});manifest.recordings.push({file:name,id:item.id,meetingId:item.meetingId,offsetMs:item.offsetMs||0,durationMs:item.durationMs||0,createdAt:item.createdAt||'',type:item.blob?.type||'application/octet-stream'});}
    for(const item of chunks){const ext=audioExtension(item.blob?.type),name=`chunks/${safeFileName(item.meetingId)}-${String(item.sequence).padStart(6,'0')}.${ext}`;files.push({name,blob:item.blob});manifest.chunks.push({file:name,id:item.id,meetingId:item.meetingId,sequence:item.sequence,timestampMs:item.timestampMs,sessionOffsetMs:item.sessionOffsetMs||0,type:item.blob?.type||'application/octet-stream'});}
    files.unshift({name:'manifest.json',blob:new Blob([JSON.stringify(manifest,null,2)],{type:'application/json'})});return {files,manifest};
  }
  // Failed writes and all later chunks form an ordered, memory-only tail.
  // Keep it separate from IndexedDB cleanup until the recording is saved.
  async function chunksForExport() {
    const stored=await localAllRecordingChunks();
    return stored.concat(state.chunks);
  }
  async function exportBackup() {
    if(!pagesMode){toast('本機版資料位於 data/ 資料夾。',true);return;}
    try {
      const includeAudio=await chooseExportAudio();if(includeAudio===null)return;
      await state.chunkPersist;
      const names=['projects','meetings','segments','captures','tasks'];
      const data={};for(const name of names)data[name]=await localAll(name);
      const audio=await localAll('audio');
      const recordingChunks=await chunksForExport();
      const date=new Date().toISOString().slice(0,10),archive=includeAudio?await recordingZipFiles(audio,recordingChunks):null;
      const payload={format:'meetroom-backup',version:1,exportedAt:new Date().toISOString(),data,audio:[],recordingChunks:[],recordingArchive:archive?.manifest||null};
      downloadBlob(new Blob([JSON.stringify(payload)],{type:'application/json'}),`meetroom-backup-${date}.json`);
      if(archive)downloadBlob(await makeZip(archive.files),`meetroom-recordings-${date}.zip`);
      toast(includeAudio?'備份資料與錄音 ZIP 已下載。':'備份資料已下載（未包含錄音）。');
    } catch(error){toast(`備份失敗：${error.message}`,true);}
  }
  async function exportScopedData(kind,id) {
    if(!pagesMode){toast('單項匯出目前只支援 GitHub Pages 版。',true);return;}
    try {
      const includeAudio=await chooseExportAudio();if(includeAudio===null)return;
      await state.chunkPersist;
      const [projects,meetings,segments,captures,tasks,audio,recordingChunks]=await Promise.all([localAll('projects'),localAll('meetings'),localAll('segments'),localAll('captures'),localAll('tasks'),localAll('audio'),chunksForExport()]);
      const project=kind==='project'?projects.find((item)=>item.id===id):projects.find((item)=>item.id===meetings.find((item)=>item.id===id)?.projectId);
      const selectedMeeting=kind==='meeting'?meetings.find((item)=>item.id===id):null;
      if(kind==='project'&&!project)throw new Error('找不到這個專案。');
      if(kind==='meeting'&&!selectedMeeting)throw new Error('找不到這場會議。');
      const scopedMeetings=kind==='meeting'?[selectedMeeting]:meetings.filter((item)=>item.projectId===id);
      const meetingIds=new Set(scopedMeetings.map((item)=>item.id));
      const scoped={segments:segments.filter((item)=>meetingIds.has(item.meetingId)),captures:captures.filter((item)=>meetingIds.has(item.meetingId)),tasks:tasks.filter((item)=>kind==='meeting'?item.meetingId===id:item.projectId===id)};
      const scopedAudio=audio.filter((item)=>meetingIds.has(item.meetingId)||meetingIds.has(item.id));
      const scopedChunks=recordingChunks.filter((item)=>meetingIds.has(item.meetingId));
      const archive=includeAudio?await recordingZipFiles(scopedAudio,scopedChunks):null;
      const payload={format:'meetroom-export',version:1,exportType:kind,exportedAt:new Date().toISOString(),project:project||null,meeting:selectedMeeting||null,data:{meetings:scopedMeetings,...scoped},audio:[],recordingChunks:[],recordingArchive:archive?.manifest||null};
      const title=kind==='project'?project.name:selectedMeeting.title,date=new Date().toISOString().slice(0,10),stem=`meetroom-${kind==='project'?'project':'meeting'}-${safeFileName(title)}-${date}`;
      downloadBlob(new Blob([JSON.stringify(payload)],{type:'application/json'}),`${stem}.json`);if(archive)downloadBlob(await makeZip(archive.files),`${stem}-錄音.zip`);toast(includeAudio?`${kind==='project'?'專案':'會議'}資料與錄音 ZIP 已匯出。`:`${kind==='project'?'專案':'會議'}資料已匯出（未包含錄音）。`);
    } catch(error){toast(`匯出失敗：${error.message}`,true);}
  }
  const exportMeeting=(id)=>exportScopedData('meeting',id);
  const exportProject=(id)=>exportScopedData('project',id);
  async function restoreBackup(file) {
    if(!pagesMode||!file)return;
    let payload;
    try{payload=JSON.parse(await file.text());}catch{throw new Error('備份檔不是有效的 JSON。');}
    if(typeof window.FlowmeetBackupValidation?.validateBackupPayload!=='function')throw new Error('備份驗證模組尚未載入，請重新載入頁面後再試。');
    window.FlowmeetBackupValidation.validateBackupPayload(payload);
    const names=['projects','meetings','segments','captures','tasks'];
    for(const name of names)if(!Array.isArray(payload.data[name]))throw new Error(`備份缺少 ${name} 資料。`);
    if((Array.isArray(payload.audio)&&payload.audio.length)||(Array.isArray(payload.recordingChunks)&&payload.recordingChunks.length))throw new Error('此備份含舊式內嵌錄音格式，無法以目前的 ZIP 匯出格式還原。');
    if(payload.recordingArchive)throw new Error('這份資料附有獨立錄音 ZIP；目前還原功能尚不支援匯入 ZIP，原有資料未變更。');
    if(!confirm('還原會取代此瀏覽器裡現有的專案、會議、逐字稿、工作與錄音。這份 JSON 不含錄音，還原後錄音會清空；請先確認另有保存錄音 ZIP。確定要取代嗎？'))return;
    stopLiveTranscriptionWorker();
    const audio=[];
    const recordingChunks=[];
    const db=await openLocalDB(),stores=[...names,'audio'];
    await new Promise((resolve,reject)=>{
      const tx=db.transaction(stores,'readwrite');
      for(const name of names){const store=tx.objectStore(name);store.clear();for(const item of payload.data[name])store.put(item);}
      const audioStore=tx.objectStore('audio');audioStore.clear();for(const item of audio)audioStore.put(item);
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error('無法還原備份。'));tx.onabort=()=>reject(tx.error||new Error('還原已中止。'));
    });
    const chunkDb=await openRecordingDB();await new Promise((resolve,reject)=>{const tx=chunkDb.transaction('recordingChunks','readwrite'),store=tx.objectStore('recordingChunks');store.clear();for(const item of recordingChunks)store.put(item);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error('無法還原錄音片段。'));tx.onabort=()=>reject(tx.error||new Error('還原錄音片段已中止。'));});
    await clearAsrWindows();state.liveSegmentCache.clear();
    for(const url of browserAudioUrls.values())URL.revokeObjectURL(url);browserAudioUrls.clear();state.data=null;state.meeting=null;await render();toast('備份已還原。');
  }
  const json = (value) => JSON.stringify(value);
  async function refresh() {
    state.data = await api('/api/bootstrap');
    if(pagesMode){$('#backup-actions').hidden=false;const persisted=await navigator.storage?.persisted?.().catch(()=>false);$('#storage-note').textContent=persisted?'此瀏覽器保存資料 · 已啟用保留':'此瀏覽器保存資料 · 請匯出備份';}
    $('#nav-task-count').textContent = state.data.tasks.filter((task) => task.status !== 'done').length;
    const nav = $('#sidebar-projects');
    nav.innerHTML = state.data.projects.map((item) => `<a class="nav-item ${state.route?.page === 'project' && state.route.id === item.id ? 'is-active':''}" href="#project/${item.id}" data-nav="project" data-id="${item.id}"><span class="project-nav-mark" style="--project-color:${item.status === 'completed' ? '#90aaa0':'#78a99a'}"></span><span class="project-nav-name">${escapeHtml(item.name)}</span></a>`).join('');
  }
  function toast(message, error = false) {
    const node = document.createElement('div'); node.className = `toast${error ? ' error':''}`; node.innerHTML = `<span class="toast-icon">${error ? '!':'✓'}</span><span>${escapeHtml(message)}</span>`; toastRoot.append(node); setTimeout(() => node.remove(), 3600);
  }
  function pageHeader(eyebrow, title, subtitle, actions = '') {
    return `<header class="page-header"><div><p class="eyebrow">${eyebrow}</p><h1 class="page-title">${title}</h1><p class="page-subtitle">${subtitle}</p></div><div class="header-actions">${actions}</div></header>`;
  }
  function button(action, label, primary = false, extra = '') { return `<button class="button ${primary?'button-primary':'button-secondary'}" type="button" data-action="${action}" ${extra}>${label}</button>`; }
  function taskMarkup(task, compact = false) {
    const source = meeting(task.meetingId);
    return `<div class="task-row ${task.status === 'done'?'is-done':''}"><button class="task-check ${task.status === 'done'?'is-done':''}" aria-label="${task.status === 'done'?'標記未完成':'標記完成'}" data-action="toggle-task" data-id="${task.id}" data-status="${task.status}">${task.status === 'done'?'✓':''}</button><div class="task-copy"><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.assignee || '未指派')} <span>·</span> ${task.dueDate ? `期限 ${dateText(task.dueDate)}`:'未設定期限'}</small></div><span class="status-pill ${task.status === 'done'?'status-done':task.status === 'in_progress'?'status-active':'status-planning'}">${task.status === 'done'?'已完成':task.status === 'in_progress'?'進行中':'待處理'}</span><button class="source-link" data-action="edit-task" data-id="${task.id}">編輯</button>${!compact && task.meetingId ? `<button class="source-link" data-action="open-meeting" data-id="${task.meetingId}" data-at="${task.sourceTimestampMs || 0}" title="${source ? escapeHtml(source.title):'查看來源會議'}">↗ 來源</button>`:''}</div>`;
  }
  function taskFilterMarkup(tasks,scope,selected) {
    const filters=[['all','全部',tasks.length],['in_progress','進行中',tasks.filter((t)=>t.status==='in_progress').length],['todo','待處理',tasks.filter((t)=>t.status==='todo').length],['done','已完成',tasks.filter((t)=>t.status==='done').length]];
    return `<div class="filter-row">${filters.map(([key,label,count])=>`<button type="button" class="filter-chip ${selected===key?'is-active':''}" data-action="set-task-filter" data-scope="${scope}" data-filter="${key}" aria-pressed="${selected===key}">${label} ${count}</button>`).join('')}</div>`;
  }
  const filterTasks=(tasks,key)=>key==='all'?tasks:tasks.filter((task)=>task.status===key);
  function projectCard(item) {
    const open = item.openTasks || 0, total = item.totalTasks || 0, percent = total ? Math.round(((total-open)/total)*100) : 0;
    return `<article class="project-card" role="button" tabindex="0" data-action="open-project" data-id="${item.id}"><div class="project-card-top"><span class="project-color"></span><span class="status-pill ${item.status==='active'?'status-active':item.status==='completed'?'status-done':'status-planning'}">${item.status==='active'?'進行中':item.status==='completed'?'已完成':'暫停'}</span></div><div class="project-heading"><h3>${escapeHtml(item.name)}</h3><p>${escapeHtml(item.description || '尚未新增專案說明。')}</p></div><div class="project-progress"><div class="progress-track"><span class="progress-fill" style="width:${percent}%"></span></div><small>${open} 項待完成 <span>${total ? `${percent}% 完成`:'開始建立工作'}</span></small></div><div class="project-card-bottom"><span>${item.totalTasks || 0} 項工作</span><span class="arrow-link">開啟專案　→</span></div></article>`;
  }
  function meetingRow(item) {
    const p = project(item.projectId), label = item.status === 'live' ? '錄音中' : item.status === 'review' ? '待整理' : item.status === 'completed' ? '已完成' : '已安排';
    return `<div class="meeting-row" role="button" tabindex="0" data-action="open-meeting" data-id="${item.id}"><span class="date-tile"><strong>${new Date(item.startsAt).getDate()}</strong><small>${new Intl.DateTimeFormat('zh-TW',{month:'short'}).format(new Date(item.startsAt))}</small></span><span class="meeting-row-main"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(p?.name || '未分類專案')} · ${item.participants?.length || 0} 位參與者</small></span><span class="meeting-time">${dateTime(item.startsAt)}</span><span class="meeting-status status-pill ${item.status==='live'?'is-live':item.status==='review'?'warning':item.status==='completed'?'status-done':'status-planning'}">${label}</span><span class="meeting-row-end">→</span></div>`;
  }
  function captureCard(item, review = false) {
    const type = item.type === 'action' ? '待辦' : item.type === 'decision' ? '決議' : '風險';
    const status = item.status === 'confirmed' ? '已確認' : item.status === 'rejected' ? '已略過' : '待確認';
    const hasTask = item.taskId || state.data.tasks.some((task) => task.sourceCaptureId === item.id);
    const canEdit=!['completed','archived'].includes(project(state.meeting?.projectId)?.status);
    const actions=[];
    if(item.status==='pending'&&review){actions.push(`<button class="button button-primary button-small" data-action="confirm-capture" data-id="${item.id}">確認${item.type==='action'?'並加入工作':'內容'}</button>`,`<button class="button button-quiet button-small" data-action="reject-capture" data-id="${item.id}">略過</button>`);}
    if(canEdit)actions.push(`<button class="button button-quiet button-small" data-action="edit-capture" data-id="${item.id}">編輯</button>`);
    const details=`<div class="capture-hint">${hasTask?'<span>↗ 已加入專案工作</span>':item.assignee?`負責人：${escapeHtml(item.assignee)}`:'會議內容'}${item.dueDate?`　·　${dateText(item.dueDate)}`:''}</div>`;
    return `<article class="capture-card ${item.status==='confirmed'?'capture-confirmed':''}"><div class="capture-card-top"><span class="capture-kind ${item.type}">${type}</span><span class="capture-meta">${durationText(item.timestampMs || 0)} · ${escapeHtml(item.speaker || '未標記')}</span><span class="capture-label">${status}</span></div><p class="capture-text">${escapeHtml(item.text)}</p>${actions.length?`<div class="capture-actions">${actions.join('')}</div>`:details}</article>`;
  }
  function renderHome() {
    const data = state.data, openTasks = data.tasks.filter((task) => task.status !== 'done'), pending = data.captures.filter((item) => item.status === 'pending'), recent = [...data.meetings].sort((a,b) => new Date(b.startsAt)-new Date(a.startsAt)).slice(0,4);
    const firstRunGuide=data.meetings.length?'':`<section class="first-run-guide surface-card" aria-label="第一次使用"><strong>從一場會議開始</strong><ol><li>建立或選擇專案，讓會議有明確歸屬。</li><li>開始錄音，也可在右側即時記下決議與待辦。</li><li>保存錄音後產生本機逐字稿，確認待辦再加入專案工作。</li></ol><p>資料保存在此瀏覽器，請定期匯出備份；首次辨識需連網下載約 760 MB 的 Whisper Large Turbo q4 模型。</p></section>`;
    view.innerHTML = `<div class="page">${pageHeader('工作區總覽','今天要從哪場會議開始？','讓會議的討論，接上專案的下一步。',button('new-meeting','＋ 開始一場會議',true))}<section class="home-hero"><div class="hero-copy"><p class="hero-overline">MEETINGS INTO MOMENTUM</p><h2>每場會議，都有清楚的下一步。</h2><p>錄下討論、整理決議，讓確認過的待辦自然進入專案追蹤。</p><button class="button button-primary hero-action" data-action="new-meeting">＋ 開始一場會議</button></div><div class="hero-orbit" aria-hidden="true"><span class="orbit orbit-one"></span><span class="orbit orbit-two"></span><span class="orbit-core">✳</span></div></section>${firstRunGuide}<section class="stats-grid"><article class="stat-card"><span class="stat-icon teal">▦</span><div><strong class="stat-number">${data.projects.filter((x)=>x.status==='active').length}</strong><span class="stat-label">進行中專案</span></div></article><article class="stat-card"><span class="stat-icon amber">◷</span><div><strong class="stat-number">${pending.length}</strong><span class="stat-label">待整理結論</span></div></article><article class="stat-card"><span class="stat-icon blue">✓</span><div><strong class="stat-number">${openTasks.length}</strong><span class="stat-label">進行中的工作</span></div></article></section><div class="content-grid"><section><div class="section-head"><div><p class="eyebrow">PROJECTS</p><h2 class="section-title">你的專案</h2></div><button class="text-link" data-action="new-project">＋ 新增專案</button></div><div class="project-grid">${data.projects.length?data.projects.map(projectCard).join(''):`<div class="empty-state"><span class="empty-illustration">◇</span><strong>建立第一個專案</strong><p>從專案開始，把會議和工作放在同一個脈絡裡。</p><button class="button button-primary" data-action="new-project">新增專案</button></div>`}</div></section><section class="stack"><div class="surface-card"><div class="panel-head"><div><p class="eyebrow">NEEDS REVIEW</p><h2 class="section-title">會議待整理</h2></div><span class="review-count">${pending.length}</span></div>${pending.length?`<div class="review-card">${pending.slice(0,3).map((item)=>`<button class="review-item" data-action="open-meeting" data-id="${item.meetingId}"><span class="capture-kind ${item.type}">${item.type==='action'?'待辦':item.type==='decision'?'決議':'風險'}</span><span>${escapeHtml(item.text)}</span><small>檢視會議 →</small></button>`).join('')}</div>`:`<div class="review-empty"><span>✓</span><p>目前沒有待整理結論</p><small>會議中的待辦與決議會出現在這裡</small></div>`}</div><div class="surface-card"><div class="panel-head"><div><p class="eyebrow">UP NEXT</p><h2 class="section-title">最近會議</h2></div><a class="text-link" href="#meetings">全部會議 →</a></div><div class="meeting-list">${recent.length?recent.map(meetingRow).join(''):`<div class="review-empty"><p>還沒有安排會議</p></div>`}</div></div></section></div><section class="surface-card task-list-home"><div class="panel-head"><div><p class="eyebrow">KEEP THINGS MOVING</p><h2 class="section-title">接下來的工作</h2></div><a href="#work" class="text-link">查看所有工作 →</a></div><div class="task-list">${openTasks.slice(0,5).map((task)=>taskMarkup(task)).join('') || `<div class="review-empty"><p>專案工作會顯示在這裡</p></div>`}</div></section></div>`;
  }
  function renderProject(r) {
    const item = project(r.id); if (!item) { view.innerHTML = `<div class="page">${pageHeader('專案','找不到這個專案','此專案可能已不存在。')}</div>`; return; }
    const tasks = state.data.tasks.filter((task)=>task.projectId===item.id), meetings = state.data.meetings.filter((m)=>m.projectId===item.id).sort((a,b)=>new Date(b.startsAt)-new Date(a.startsAt));
    const tabs = [['overview','概覽'],['work','工作'],['meetings','會議']];
    const actions = button('new-meeting','＋ 新增會議',true,`data-project-id="${item.id}"`) + button('new-task','＋ 新增工作',false,`data-project-id="${item.id}"`) + button('export-project','↓ 匯出專案',false,`data-project-id="${item.id}"`);
    let content = '';
    if (r.tab==='work') { const selected=state.filters.projectWork, visible=filterTasks(tasks,selected); content = `<section class="surface-card"><div class="toolbar">${taskFilterMarkup(tasks,'projectWork',selected)}<button class="button button-primary button-small" data-action="new-task" data-project-id="${item.id}">＋ 新增工作</button></div><div class="task-list">${visible.length?visible.map((task)=>taskMarkup(task)).join(''):`<div class="empty-state"><span class="empty-illustration">${tasks.length?'⌕':'✓'}</span><strong>${tasks.length?'沒有符合篩選的工作':'還沒有專案工作'}</strong><p>${tasks.length?'請切換篩選條件查看其他工作。':'可從會議待辦建立，也可直接新增工作。'}</p>${tasks.length?'':`<button class="button button-primary" data-action="new-task" data-project-id="${item.id}">新增工作</button>`}</div>`}</div></section>`; }
    else if (r.tab==='meetings') content = `<section class="surface-card meeting-list-full"><div class="toolbar"><p class="section-title">專案會議 <span class="review-count">${meetings.length}</span></p><button class="button button-primary button-small" data-action="new-meeting" data-project-id="${item.id}">＋ 新增會議</button></div>${meetings.length?meetings.map(meetingRow).join(''):`<div class="empty-state"><span class="empty-illustration">◷</span><strong>安排第一場專案會議</strong><p>會議記錄會保留在這個專案裡。</p><button class="button button-primary" data-action="new-meeting" data-project-id="${item.id}">新增會議</button></div>`}</section>`;
    else content = `<div class="project-summary surface-card"><div class="summary-main"><span class="project-color"></span><div><span class="status-pill ${item.status==='active'?'status-active':item.status==='completed'?'status-done':'status-planning'}">${item.status==='active'?'進行中':item.status==='completed'?'已完成':'暫停'}</span><p>${escapeHtml(item.description || '為這個專案新增一段說明。')}</p></div></div><div class="summary-number"><strong>${tasks.filter(x=>x.status!=='done').length}</strong><small>待完成工作</small></div><div class="summary-number"><strong>${meetings.length}</strong><small>場專案會議</small></div></div><div class="content-grid project-content-grid"><section class="surface-card"><div class="panel-head"><h2 class="section-title">最近工作</h2><a class="text-link" href="#project/${item.id}/work">全部工作 →</a></div><div class="task-list">${tasks.slice(0,4).map((task)=>taskMarkup(task)).join('') || `<div class="review-empty"><p>此專案還沒有工作</p></div>`}</div></section><section class="surface-card"><div class="panel-head"><h2 class="section-title">最近會議</h2><a class="text-link" href="#project/${item.id}/meetings">全部會議 →</a></div><div class="meeting-list">${meetings.slice(0,4).map(meetingRow).join('') || `<div class="review-empty"><p>此專案還沒有會議</p></div>`}</div></section></div>`;
    view.innerHTML = `<div class="page project-page">${pageHeader('PROJECT · 專案',escapeHtml(item.name),escapeHtml(item.description || '把會議結論接成專案下一步。'),actions+button('edit-project','編輯專案'))}<nav class="tab-bar" aria-label="專案內容">${tabs.map(([tab,label])=>`<a class="tab-button ${r.tab===tab?'is-active':''}" href="#project/${item.id}/${tab}">${label}</a>`).join('')}</nav>${content}</div>`;
  }
  function renderWork() {
    const tasks = state.data.tasks;
    const selected=state.filters.work, table=state.workTable;
    const projectName=(task)=>project(task.projectId)?.name||'—';
    const owners=[...new Set(tasks.map((task)=>task.assignee||'未指派'))].sort((a,b)=>a.localeCompare(b,'zh-TW'));
    const projects=[...state.data.projects].sort((a,b)=>a.name.localeCompare(b.name,'zh-TW'));
    const direction=table.sortDirection==='asc'?1:-1;
    const sortValue=(task)=>({title:task.title||'',project:projectName(task),assignee:task.assignee||'未指派',status:task.status==='todo'?0:task.status==='in_progress'?1:2,dueDate:task.dueDate||'9999-12-31'}[table.sortKey]);
    const visible=tasks.filter((task)=>(selected==='all'||task.status===selected)&&(table.project==='all'||task.projectId===table.project)&&(table.assignee==='all'||(task.assignee||'未指派')===table.assignee)&&(table.status==='all'||task.status===table.status)).sort((a,b)=>{const av=sortValue(a),bv=sortValue(b);const cmp=typeof av==='number'?av-bv:String(av).localeCompare(String(bv),'zh-TW',{numeric:true});return cmp*direction||String(a.title||'').localeCompare(String(b.title||''),'zh-TW');});
    const sortHeader=(key,label)=>`<button type="button" class="table-sort ${table.sortKey===key?'is-active':''}" data-action="set-work-sort" data-sort="${key}" aria-label="依${label}排序" aria-pressed="${table.sortKey===key}">${label}<span aria-hidden="true">${table.sortKey===key?(table.sortDirection==='asc'?'↑':'↓'):'↕'}</span></button>`;
    const filterHeader=(key,label,options,value)=>`<label class="table-filter"><span class="sr-only">篩選${label}</span><select data-work-filter="${key}" aria-label="篩選${label}"><option value="all">全部${label}</option>${options.map((option)=>{const optionValue=Array.isArray(option)?option[0]:option,optionLabel=Array.isArray(option)?option[1]:option;return `<option value="${escapeHtml(optionValue)}" ${value===optionValue?'selected':''}>${escapeHtml(optionLabel)}</option>`;}).join('')}</select></label>`;
    view.innerHTML = `<div class="page">${pageHeader('PROJECT WORK','所有工作','跨專案掌握每一項承諾與進度。',button('new-task','＋ 新增工作',true))}<section class="surface-card"><div class="toolbar">${taskFilterMarkup(tasks,'work',selected)}</div><div class="task-table"><div class="table-head"><div>${sortHeader('title','工作項目')}</div><div>${sortHeader('project','專案')}${filterHeader('project','專案',projects.map((item)=>[item.id,item.name]),table.project)}</div><div>${sortHeader('assignee','負責人')}${filterHeader('assignee','負責人',owners,table.assignee)}</div><div>${sortHeader('status','狀態')}${filterHeader('status','狀態',[['todo','待處理'],['in_progress','進行中'],['done','已完成']],table.status)}</div><div>${sortHeader('dueDate','期限')}</div></div>${visible.length?visible.map((task)=>`<div class="table-row"><span class="table-task-title"><button class="task-check ${task.status==='done'?'is-done':''}" data-action="toggle-task" data-id="${task.id}" data-status="${task.status}">${task.status==='done'?'✓':''}</button><span><strong>${escapeHtml(task.title)}</strong>${task.meetingId?`<small><button class="text-link" data-action="open-meeting" data-id="${task.meetingId}" data-at="${task.sourceTimestampMs || 0}">來自會議 ${task.sourceTimestampMs!=null?`· ${durationText(task.sourceTimestampMs)}`:''} →</button></small>`:''}</span></span><span class="table-project"><button class="text-link" data-action="open-project" data-id="${task.projectId}">${escapeHtml(projectName(task))}</button></span><span class="table-owner">${escapeHtml(task.assignee || '未指派')}</span><span><select class="table-status-select" data-action="task-status" data-id="${task.id}" aria-label="工作狀態"><option value="todo" ${task.status==='todo'?'selected':''}>待處理</option><option value="in_progress" ${task.status==='in_progress'?'selected':''}>進行中</option><option value="done" ${task.status==='done'?'selected':''}>已完成</option></select></span><span class="table-date ${task.dueDate && task.dueDate < new Date().toISOString().slice(0,10) && task.status!=='done'?'is-overdue':''}">${dateText(task.dueDate)}</span></div>`).join(''):`<div class="table-empty"><span class="empty-illustration">${tasks.length?'⌕':'✓'}</span><strong>${tasks.length?'沒有符合條件的工作':'工作清單從這裡開始'}</strong><p>${tasks.length?'調整表頭排序或篩選條件。':'新增工作，或從會議確認待辦。'}</p>${tasks.length?'':`<button class="button button-primary" data-action="new-task">新增工作</button>`}</div>`}</div></section></div>`;
  }
  function renderMeetings() {
    const meetings = [...state.data.meetings].sort((a,b)=>new Date(b.startsAt)-new Date(a.startsAt));
    view.innerHTML = `<div class="page">${pageHeader('MEETINGS','會議記錄','所有專案的討論、決議與後續工作。',button('new-meeting','＋ 新增會議',true))}<section class="surface-card meeting-list-full"><div class="meeting-list-heading"><span>會議</span><span>所屬專案</span><span>時間</span><span>狀態</span><span></span></div>${meetings.map(meetingRow).join('') || `<div class="empty-state"><span class="empty-illustration">◷</span><strong>安排第一場會議</strong><p>從會議開始，將討論與專案工作連在一起。</p><button class="button button-primary" data-action="new-meeting">新增會議</button></div>`}</section></div>`;
  }
  function renderMeeting(r) {
    const m = state.meeting;
    if (!m) { view.innerHTML = `<div class="page"><div class="loading-state"><span class="loading-spinner"></span><span>正在載入會議…</span></div></div>`; return; }
    if(m.status!=='live'){state.elapsed=Math.max(0,...(m.recordings||[]).map((recording)=>(Number(recording.offsetMs)||0)+(Number(recording.durationMs)||0)));state.startedAt=0;}
    if(!state.audioInputDeviceId){const savedDevice=loadAudioInputDevice();if(savedDevice){state.audioInputDeviceId=savedDevice;state.audioInputLabel=loadAudioInputLabel();}}
    const p = project(m.projectId), isReview = m.status==='review' || m.status==='completed', pending = m.captures.filter((c)=>c.status==='pending');
    if(state.transcriptionMeetingId!==m.id){state.transcriptionMeetingId=m.id;state.transcriptionMessage='';}
    const hasSavedRecording=!!(m.recordings?.length||m.audio);
    const transcriptionTerms=FlowmeetTranscriptionTerms.readTerms(localStorage,m.projectId);
    const recorderPaused=m.status==='live'&&state.recorder?.state==='paused', recorderActive=m.status==='live'&&state.recorder?.state==='recording', saveFailed=m.status==='live'&&!!state.pendingAudio, canContinue=m.status==='live'&&!state.recorder&&!state.pendingAudio&&state.canContinueRecording, interrupted=m.status==='live'&&!state.recorder&&!state.pendingAudio&&!canContinue, interruptedChunks=m.recordingChunks||[], interruptedCount=pagesMode?interruptedChunks.length:Number(m.audioRecovery?.chunks||0);
    const actions = (m.status==='scheduled' ? button('start-recording','● 開始錄音',true)+button('finish-text-meeting','以文字記錄完成') : m.status==='live' ? saveFailed ? button('retry-save-recording','重試保存此段',true)+button('finish-meeting','保存後結束會議') : interrupted ? button('recover-recording',interruptedCount?'保存已錄片段並進入整理':'錄音中斷，進入會後整理',true) : recorderPaused ? button('resume-recording','▶ 繼續錄音',true)+button('finish-meeting','保存片段並結束會議') : recorderActive ? button('pause-recording','Ⅱ 暫停錄音')+button('save-recording-segment','保存此段，稍後續錄')+button('finish-meeting','結束會議並保存') : canContinue ? button('continue-recording','● 開始下一段錄音',true)+button('finish-meeting','結束會議') : '' : m.status==='review' ? button('start-recording','＋ 新增錄音',true)+button('complete-meeting','完成整理',false,pending.length?'disabled':'') : m.status==='completed' ? button('start-recording','＋ 新增錄音',true) : '') + button('export-meeting','↓ 匯出會議');
    const recordState = saveFailed ? '錄音尚未保存' : recorderPaused ? '錄音已暫停' : interrupted ? '錄音已中斷' : recorderActive ? '錄音進行中' : canContinue ? '等待下一段錄音' : m.status==='live' ? '會議進行中' : m.status==='review' ? '會後整理' : m.status==='completed' ? '已完成' : '準備開始';
    const hasUnassignedSpeaker=m.segments.some((seg)=>isUnassignedSpeaker(seg.speaker));
    const segmentMarkup = m.segments.map((seg)=>transcriptSegmentMarkup(seg,m.status!=='completed')).join('');
    const savedRecordings=m.recordings?.length?m.recordings:(m.audio?[m.audio]:[]);
    const recordingsMarkup = savedRecordings.map((item,index)=>{const filename=`${safeFileName(m.title)}-錄音${String(index+1).padStart(2,'0')}.${audioExtension(item.type)}`;return `<div class="recording-item"><span>錄音 ${index+1} · ${durationText(item.durationMs||0)} · ${(item.bytes/1024/1024).toFixed(1)} MB</span><span class="recording-actions"><a class="text-link" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">播放 ↗</a><a class="text-link" href="${escapeHtml(item.url)}" download="${escapeHtml(filename)}" aria-label="下載錄音 ${index+1}">下載 ↓</a><button type="button" class="text-link" data-action="rerun-recording-candidate" data-recording-id="${escapeHtml(item.id)}" ${state.transcriptionBusy?'disabled':''}>重辨識候選</button></span></div>`;}).join('');
    const candidateMarkup=(m.transcriptionCandidates||[]).length?`<details class="transcription-candidate-list"><summary>重辨識候選（${m.transcriptionCandidates.length}）</summary><p>候選不會覆蓋原逐字稿，也不會自動配對片段。請逐行比對；採用會新增一行並保留原片段。片段重辨識由使用者選取，不代表模型信心判定。</p>${m.transcriptionCandidates.map((candidate,index)=>`<details class="transcription-candidate"><summary>候選 ${index+1} · 錄音 ${escapeHtml(savedRecordings.findIndex((item)=>item.id===candidate.recordingId)+1||'未知')}${candidate.sourceSegmentId?' · 指定片段重辨識':''} · ${escapeHtml(dateTime(candidate.createdAt))}</summary><ol>${candidate.segments.map((segment,segmentIndex)=>`<li><time>${escapeHtml(durationText(segment.timestampMs||0))}</time><span>${escapeHtml(segment.text)}</span>${segment.adoptedSegmentId?'<small>已加入逐字稿（人工採用）</small>':`<button type="button" class="text-link" data-action="adopt-transcript-candidate" data-candidate-id="${escapeHtml(candidate.id)}" data-segment-index="${segmentIndex}">加入逐字稿</button>`}</li>`).join('')}</ol></details>`).join('')}</details>`:'';
    const recordedDuration=savedRecordings.reduce((total,item)=>total+(Number(item.durationMs)||0),0);
    const streamPending=[...state.liveSessions.values()].some((session)=>session.meetingId===m.id&&!session.finalized);
    const liveSttEnabled=loadLiveSttPreference(localStorage);
    const liveTranscriptMarkup=(m.status==='live'||streamPending)?`<div class="transcript-live" aria-live="polite"><div class="transcript-live-head"><strong>即時字幕</strong><span id="live-transcription-status">${escapeHtml(state.liveStatus||(liveSttEnabled?'載入模型…':'已關閉；錄音仍會保存，會後可手動產生逐字稿。'))}</span></div>${liveSttEnabled?`<p id="transcript-live-draft">${escapeHtml(state.liveDraft||'等待語音…')}</p>`:''}</div>`:'';
    const transcriptStatus=state.transcriptionMessage||(m.status==='live'?(liveSttEnabled?'即時字幕辨識中。':'只錄音；會後仍可手動產生逐字稿。'):hasSavedRecording&&!m.segments.length?'錄音已保存，尚未產生逐字稿。':'可錄音、補登逐字稿或記錄結論。');
    const captures = m.captures.map((item)=>captureCard(item,isReview)).join('');
    view.innerHTML = `<div class="page meeting-page">
      <div class="breadcrumb"><a href="#project/${m.projectId}">${escapeHtml(p?.name||'專案')}</a><span>／</span><a href="#meetings">會議</a></div>
      <header class="meeting-hero surface-card"><div class="meeting-hero-copy"><span class="status-pill ${m.status==='live'?'is-live':m.status==='review'?'warning':m.status==='completed'?'status-done':'status-planning'}">${recordState}</span><h1>${escapeHtml(m.title)}</h1><p>${dateTime(m.startsAt)}　·　${escapeHtml(p?.name||'')}　·　${m.participants?.length||0} 位參與者</p>${!recorderActive&&!recorderPaused&&!saveFailed&&!interrupted?`<section class="live-stt-choice" aria-label="即時逐字稿設定"><label for="live-stt-enabled"><input id="live-stt-enabled" type="checkbox" ${liveSttEnabled?'checked':''}><span><strong>啟用即時逐字稿</strong><small>使用本機模型，會增加裝置負擔。</small></span></label><details class="live-stt-details"><summary>首次使用需下載約 760 MB</summary><p>模型會在此裝置執行。關閉即時逐字稿時只錄音；會後仍可手動產生逐字稿。</p></details></section>`:''}</div><div class="header-actions">${actions}</div></header>
      <section class="meeting-agenda surface-card"><strong>專案辨識詞彙</strong><label class="field"><span class="sr-only">每行一個專有名詞或術語</span><textarea id="transcription-terms" maxlength="12000" placeholder="每行一個專有名詞或術語">${escapeHtml(transcriptionTerms.join('\n'))}</textarea></label><button type="button" class="button button-secondary" data-action="save-transcription-terms">儲存詞彙</button><p class="muted-copy">詞彙只保存在此裝置。瀏覽器 Whisper 不支援提示；選用原生 Whisper 時會以本機提示詞協助術語辨識，但不保證結果。</p></section>
      ${m.agenda?`<section class="meeting-agenda surface-card"><strong>會議議程</strong><p>${escapeHtml(m.agenda).replace(/\n/g,'<br>')}</p></section>`:''}
      ${isReview&&pending.length?`<div class="meeting-review-banner"><div><strong>還有 ${pending.length} 項內容待確認</strong><p>確認待辦後，工作會加入專案追蹤清單。</p></div></div>`:''}
      <div class="recording-toolbar ${recorderActive?'is-recording':''}">
        <div class="recording-left"><span class="recording-pill ${recorderActive?'is-live':recorderPaused?'is-paused':''}"><i class="record-dot"></i>${saveFailed?'錄音尚未保存':interrupted?'錄音已中斷':recorderPaused?'錄音已暫停':recorderActive?'錄音中':canContinue?'等待下一段錄音':m.status==='scheduled'?'尚未錄音':m.status==='review'?'錄音已保存':'錄音已封存'}</span><strong class="record-timer" id="record-timer">${durationText(interrupted?(interruptedChunks.at(-1)?.timestampMs||0):(state.elapsed||recordedDuration))}</strong><span class="transcription-state" id="transcription-state">${state.chunkSaveError?escapeHtml(state.chunkSaveError):saveFailed?'此段錄音未能上傳；重試保存前請勿開始下一段。':recorderPaused?'錄音已暫停；按「繼續錄音」即可接續同一段。':interrupted?`頁面重新載入，錄音已中斷；已保存 ${interruptedCount} 個片段。`:canContinue?'上一段已保存；可開始下一段或結束會議。':transcriptStatus}</span></div>
        <span class="record-helper">${saveFailed?'重試成功後才可續錄或結束會議。':recorderPaused?'暫停期間不計入錄音時間。':interrupted?'已保存的錄音段與逐字稿仍保留，可進入會後整理。':m.status==='live'?'可暫停、保存一段後續錄，或結束會議。':'逐字稿會依錄音時間排序。'}</span>
        <div class="recording-device-control"><label for="audio-input-device">麥克風</label><div class="recording-device-row"><select id="audio-input-device" aria-label="選擇錄音麥克風" ${state.audioInputSwitching||state.audioInputStarting?'disabled':''}>${audioInputOptionsMarkup()}</select><button type="button" class="recording-device-refresh" data-action="refresh-audio-inputs" aria-label="重新掃描麥克風" title="重新掃描麥克風" ${recorderActive||recorderPaused||state.audioInputSwitching||state.audioInputStarting?'disabled':''}>↻</button><button type="button" class="recording-device-refresh recording-device-test" data-action="test-audio-input" aria-label="測試所選麥克風" title="短暫測試，不會保存音訊" ${recorderActive||recorderPaused||state.audioInputSwitching||state.audioInputStarting?'disabled':''}>測試</button></div><small id="audio-input-status" data-kind="${state.audioInputError?'error':'info'}" role="status" ${state.audioInputError||(recorderActive||recorderPaused)&&state.activeAudioInputLabel||state.audioInputSwitching||state.audioInputStarting?'':'hidden'}>${escapeHtml(state.audioInputError?state.audioInputError:state.audioInputStarting?'正在啟動所選麥克風…':state.audioInputSwitching?'正在保存目前片段並切換麥克風…':(recorderActive||recorderPaused)&&state.activeAudioInputLabel?`錄音實際使用：「${state.activeAudioInputLabel}」。`:state.audioInputStatus)}</small></div>
      </div>
      ${interrupted?`<div class="meeting-review-banner"><div><strong>這場會議的錄音工作階段已中斷</strong><p>${interruptedCount?`${pagesMode?'瀏覽器':'本機'}已保存 ${interruptedCount} 個錄音片段。`:m.recordings?.length?'之前保存的錄音段和逐字稿仍保留。':'沒有已保存的錄音片段；既有逐字稿仍保留。'}</p></div></div>`:''}
      <div class="privacy-notice"><span class="privacy-icon">ⓘ</span><span>錄音保存在此裝置。啟用即時或會後本機辨識時，語音模型在此裝置執行；音訊不會上傳。請定期匯出備份。</span></div>
      <div class="meeting-columns">
        <section class="meeting-panel surface-card"><div class="panel-head"><div><p class="eyebrow">MEETING TRANSCRIPT</p><h2 class="section-title">逐字稿 <span id="transcript-count" class="review-count">${m.segments.length}</span></h2><span class="transcript-speaker-note" id="transcript-speaker-note" ${hasUnassignedSpeaker?'':'hidden'}>發言者尚未區分</span></div><span class="meeting-meta">${m.status==='live'?'錄音中':'會議內容'}</span></div>
          <div class="transcript-scroll" id="transcript-scroll"><div class="transcript-body">${segmentMarkup||`<div class="transcript-empty"><span>◌</span><strong>目前沒有逐字稿</strong><p>可在下方補登逐字稿。</p></div>`}<div id="transcript-live-results"></div></div>${liveTranscriptMarkup}</div>
          <div class="transcript-resize-grip" id="transcript-resize-grip" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="逐字稿高度調整分隔條；向下拖曳可放大，向上拖曳可縮小" aria-valuemin="140" aria-valuemax="650" aria-valuenow="${state.transcriptHeightPx||500}" aria-controls="transcript-scroll" title="向下拖曳放大，向上拖曳縮小"><span aria-hidden="true"></span></div>
          ${hasSavedRecording&&m.status!=='live'&&!streamPending?`<div class="transcript-ai-actions">${button(state.transcriptionBusy?'cancel-transcription':'transcribe-recordings',state.transcriptionBusy?'取消辨識':m.segments.length?'✦ 追加本機辨識':'✦ 產生逐字稿',!m.segments.length,state.transcriptionBusy?'':'')}${state.nativeWhisperAvailable?button('transcribe-native','原生 Whisper（本機）',false,state.transcriptionBusy?'disabled':''):!pagesMode?'<span class="transcript-engine-note">原生 CLI 為選用設定；目前可用本機 Web Whisper</span>':''}<span>${escapeHtml(transcriptStatus)}</span></div>`:''}
          ${m.status==='completed'?'':`<form class="manual-transcript" data-form="manual-transcript"><textarea name="text" aria-label="補登逐字稿" rows="3" placeholder="貼上或補登一段逐字稿…" required></textarea><div class="manual-transcript-timecode"><label for="manual-transcript-timecode">時間碼（分:秒）</label><input id="manual-transcript-timecode" name="timecode" type="text" inputmode="numeric" pattern="[0-9]{1,6}:[0-5][0-9]" maxlength="9" value="${durationText(currentOffset())}" aria-describedby="manual-transcript-timecode-hint" required><small id="manual-transcript-timecode-hint">預設目前會議時間，可手動調整；例如 03:25</small></div><small class="manual-transcript-hint">Enter 送出 · Shift+Enter 換行</small><div class="manual-transcript-bottom"><input name="speaker" aria-label="發言者" placeholder="發言者（選填）"><button class="button button-secondary button-small">新增逐字稿</button></div></form>`}
          ${recordingsMarkup?`<details class="recording-footer recording-collection"><summary><strong>錄音檔</strong><span>${savedRecordings.length} 段 · 共 ${durationText(recordedDuration)}</span></summary><div class="recording-list">${recordingsMarkup}</div>${candidateMarkup}</details>`:`<div class="recording-footer"><span>${m.audio?`錄音檔已保存 · ${(m.audio.bytes/1024/1024).toFixed(1)} MB`:m.audioDetailsLoading?'正在載入已保存錄音…':'尚未保存錄音'}</span></div>`}
        </section>
        <section class="meeting-panel surface-card"><div class="panel-head"><div><p class="eyebrow">DECISIONS & ACTIONS</p><h2 class="section-title">會議結論 <span class="review-count">${pending.length} 待確認</span></h2></div></div>
          ${m.status==='live'||m.status==='scheduled'?`<form class="capture-form" data-form="capture"><label class="capture-type-row"><span>快速記錄</span><select name="type" aria-label="結論類型"><option value="action">待辦</option><option value="decision">決議</option><option value="risk">風險</option></select></label><textarea name="text" rows="3" placeholder="記下待辦、決議或需要留意的事項…" required></textarea><div class="capture-form-bottom"><span class="capture-hint">會後可再檢視、編輯與確認。</span><button class="button button-primary button-small">＋ 加入記錄</button></div></form>`:''}
          <div class="capture-list">${captures||`<div class="review-empty"><span>✳</span><p>會議中記下的結論會顯示在這裡</p></div>`}</div>
        </section>
      </div>
    </div>`;
    updateAudioInputStatus();
    fitTranscriptViewport();
    const audioSelect=$('#audio-input-device');if(audioSelect)audioSelect.value=state.audioInputDeviceId;
    if(!state.audioInputsLoaded)void refreshAudioInputs();
    const jumpAt = sessionStorage.getItem('meeting-jump-at');
    if (jumpAt !== null) { sessionStorage.removeItem('meeting-jump-at'); const rows = $$('.transcript-segment',view); const target = rows.reduce((best,row)=>Math.abs(Number(row.dataset.timestamp)-Number(jumpAt)) < Math.abs(Number(best?.dataset.timestamp ?? Infinity)-Number(jumpAt)) ? row : best,null); if(target) { target.scrollIntoView({block:'center',behavior:'smooth'}); target.classList.add('is-source-target'); setTimeout(()=>target.classList.remove('is-source-target'),2400); } } else scrollTranscriptToLatest();
    if (recorderActive) startTimer(); else stopTimer();
  }
  const audioHydratingMeetings=new Set();
  async function hydrateMeetingAudio(meetingId) {
    if(!pagesMode||audioHydratingMeetings.has(meetingId))return;
    audioHydratingMeetings.add(meetingId);
    try {
      const items=(await localAll('audio')).filter(item=>item.meetingId===meetingId||item.id===meetingId).sort((a,b)=>(a.offsetMs||0)-(b.offsetMs||0));
      if(state.meeting?.id!==meetingId)return;
      state.meeting.recordings=items.map(item=>({id:item.id,url:audioObjectURL(item.id,item.blob),bytes:item.blob.size,type:item.blob.type,offsetMs:item.offsetMs||0,durationMs:item.durationMs||0,createdAt:item.createdAt||''}));
      state.meeting.audio=state.meeting.recordings.at(-1)||null;state.meeting.audioDetailsLoading=false;
      if(state.route?.page==='meeting'&&state.route.id===meetingId)renderMeeting(state.route);
    } catch(error) {
      if(state.meeting?.id===meetingId){state.meeting.audioDetailsLoading=false;state.meeting.audioDetailsError=error.message;if(state.route?.page==='meeting'&&state.route.id===meetingId)renderMeeting(state.route);}
    } finally {audioHydratingMeetings.delete(meetingId);}
  }
  async function render() {
    state.route = route();
    $$('.nav-item[data-nav]').forEach((el)=>el.classList.toggle('is-active',el.dataset.nav===state.route.page || (el.dataset.nav==='project' && state.route.page==='project' && el.dataset.id===state.route.id)));
    view.setAttribute('aria-busy','true');
    view.innerHTML=`<div class="page"><div class="loading-state"><span class="loading-spinner"></span><span>${state.route.page==='meeting'?'正在開啟會議工作區…':'正在載入工作區…'}</span></div></div>`;
    try {
      if (!state.data) await refresh();
      if (state.route.page==='meeting') { const result = await api(`/api/meetings/${encodeURIComponent(state.route.id)}`); state.meeting = result.meeting; renderMeeting(state.route);void hydrateMeetingAudio(state.meeting.id); }
      else { if(state.meeting?.status!=='live') state.meeting = null; if(state.route.page==='project') renderProject(state.route); else if(state.route.page==='work') renderWork(); else if(state.route.page==='meetings') renderMeetings(); else renderHome(); }
      if(state.meeting?.status==='live' && state.route.page!=='meeting') {
        const banner=document.createElement('div'); banner.className='live-session-banner';
        banner.innerHTML=`<span class="record-dot"></span><strong>會議錄音進行中</strong><span>${escapeHtml(state.meeting.title)}</span><button class="button button-primary button-small" data-action="return-live">返回會議工作區</button>`;
        view.prepend(banner);
      }
    } catch (error) { view.innerHTML = `<div class="page"><div class="error-state"><span class="error-icon">!</span><h1>工作區暫時無法載入</h1><p>${escapeHtml(error.message)}</p><button class="button button-primary" data-action="retry">重新載入</button></div></div>`; }
    finally { view.setAttribute('aria-busy','false'); }
  }
  async function navigateTo(hash) {
    const destination=hash.startsWith('#')?hash:`#${hash}`;
    if(state.meeting?.status==='live') {
      const liveMeetingId=state.meeting.id;
      const allowNavigation=window.FlowmeetMeetingNavigationGuard?.allowLiveMeetingNavigation;
      if(typeof allowNavigation!=='function')throw new Error('錄音導覽保護模組尚未載入，請重新載入頁面後再試。');
      const allowed=await allowNavigation({
        meetingId:liveMeetingId,
        status:state.meeting.status,
        destinationHash:destination,
        confirmLeave:()=>confirm('會議錄音仍在進行。要結束並保存錄音後離開嗎？'),
        finish:finishMeeting,
        isSaved:()=>{
          const savedMeeting=state.data?.meetings.find((meeting)=>meeting.id===liveMeetingId);
          return !state.recorder&&!state.pendingAudio&&!state.chunks.length&&!state.chunkSaveError&&savedMeeting&&savedMeeting.status!=='live';
        },
      });
      if(!allowed) {
        toast('錄音尚未成功保存，請留在會議工作區並重試保存。',true);
        const liveHash=`#meeting/${liveMeetingId}`;
        if(location.hash!==liveHash){ignoreNextHashChange=true;location.hash=liveHash;}
        await render();
        return false;
      }
    }
    if(location.hash!==destination){ignoreNextHashChange=true;location.hash=destination;}
    await render();
    return true;
  }
  function openModal(title, subtitle, content, submitLabel = '儲存', kind = '') {
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header class="modal-head"><div><h2 id="modal-title">${title}</h2><p>${subtitle}</p></div><button class="modal-close" type="button" data-action="close-modal" aria-label="關閉">×</button></header><form data-form="modal" data-modal-kind="${kind}"><div class="modal-body">${content}</div><footer class="modal-footer"><button type="button" class="button button-secondary" data-action="close-modal">取消</button><button type="submit" class="button button-primary">${submitLabel}</button></footer></form></section></div>`;
    $('[name="name"]',modalRoot)?.focus();
  }
  function newProjectModal() {
    openModal('新增專案','建立專案工作區，集中管理相關會議與工作。',`<label class="field"><span>專案名稱</span><input name="name" maxlength="120" placeholder="例如：品牌網站改版" required></label><label class="field"><span>專案說明</span><textarea name="description" maxlength="1000" placeholder="簡短說明目標或範圍…"></textarea></label>`, '儲存', 'project');
  }
  function editProjectModal(item) {
    openModal('編輯專案','更新專案名稱、說明與目前狀態。',`<label class="field"><span>專案名稱</span><input name="name" maxlength="120" required value="${escapeHtml(item.name)}"></label><label class="field"><span>專案說明</span><textarea name="description" maxlength="1000">${escapeHtml(item.description||'')}</textarea></label><label class="field"><span>專案狀態</span><select name="status"><option value="active" ${item.status==='active'?'selected':''}>進行中</option><option value="paused" ${item.status==='paused'?'selected':''}>已暫停</option><option value="completed" ${item.status==='completed'?'selected':''}>已完成</option></select></label><div class="modal-message warning">刪除專案會一併移除其中的會議、錄音、逐字稿與工作，且無法復原。</div><button type="button" class="button button-danger button-small" data-action="delete-project" data-id="${item.id}">刪除專案</button><input type="hidden" name="projectId" value="${item.id}">`,'儲存修改','project-edit');
  }
  function newMeetingModal(projectId = '') {
    const selectedProjectId=projectId||state.data.projects[0]?.id||'';
    const options = state.data.projects.map((p)=>`<option value="${p.id}" ${selectedProjectId===p.id?'selected':''}>${escapeHtml(p.name)}</option>`).join('');
    const d=new Date(), pad=(value)=>String(value).padStart(2,'0'), datePrefix=`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const titleForProject=(id)=>`${datePrefix}${state.data.projects.find((p)=>p.id===id)?.name?` ${state.data.projects.find((p)=>p.id===id).name}`:''}`;
    const defaultTitle=titleForProject(selectedProjectId);
    openModal('建立會議','會議會保存在所選專案下，結論可轉成專案工作。',`${state.data.projects.length?`<label class="field"><span>所屬專案</span><select name="projectId" required>${options}</select></label>`:`<div class="modal-message warning">先建立一個專案，再安排會議。</div>`}<label class="field"><span>會議名稱</span><input name="title" maxlength="160" value="${escapeHtml(defaultTitle)}" required><small>預設為建立日期時間（精確到分鐘）與所屬專案名稱，可直接修改。</small></label><label class="field"><span>議程／討論重點</span><textarea name="agenda" maxlength="5000" placeholder="每個主題一行"></textarea></label><label class="field"><span>參與者</span><input name="participants" placeholder="以逗號分隔姓名"></label>`, '建立會議', 'meeting');
    const titleInput=$('[name="title"]',modalRoot), projectSelect=$('[name="projectId"]',modalRoot);
    if(titleInput&&projectSelect){titleInput.dataset.userEdited='false';titleInput.addEventListener('input',()=>{titleInput.dataset.userEdited='true';},{once:true});projectSelect.addEventListener('change',()=>{if(titleInput.dataset.userEdited!=='true')titleInput.value=titleForProject(projectSelect.value);});}
    if (!state.data.projects.length) $('[data-form="modal"] button[type="submit"]',modalRoot).disabled = true;
  }
  function newTaskModal(projectId = '') {
    if (!state.data.projects.length) { toast('請先建立專案，再新增工作。', true); return newProjectModal(); }
    const options = state.data.projects.map((p)=>`<option value="${p.id}" ${projectId===p.id?'selected':''}>${escapeHtml(p.name)}</option>`).join('');
    openModal('新增專案工作','將工作直接加入專案追蹤清單。',`<label class="field"><span>工作名稱</span><input name="title" maxlength="300" required placeholder="描述要完成的事情"></label><label class="field"><span>所屬專案</span><select name="projectId" required>${options}</select></label><label class="field"><span>工作說明</span><textarea name="description" placeholder="可選"></textarea></label><div class="field-row"><label class="field"><span>負責人</span><input name="assignee" placeholder="尚未指派"></label><label class="field"><span>期限</span><input name="dueDate" type="date"></label></div>`, '儲存', 'task');
  }
  function editTaskModal(task) {
    openModal('編輯工作','更新負責人、期限或追蹤狀態。',`<label class="field"><span>工作名稱</span><input name="title" maxlength="300" required value="${escapeHtml(task.title)}"></label><div class="field-row"><label class="field"><span>負責人</span><input name="assignee" value="${escapeHtml(task.assignee || '')}" placeholder="尚未指派"></label><label class="field"><span>期限</span><input name="dueDate" type="date" value="${escapeHtml(task.dueDate || '')}"></label></div><label class="field"><span>工作狀態</span><select name="status"><option value="todo" ${task.status==='todo'?'selected':''}>待處理</option><option value="in_progress" ${task.status==='in_progress'?'selected':''}>進行中</option><option value="done" ${task.status==='done'?'selected':''}>已完成</option></select></label><input type="hidden" name="taskId" value="${task.id}">`,'儲存修改','task-edit');
  }
  function editCaptureModal(item) {
    openModal('編輯會議結論','專案封存前可修改內容與追蹤資訊。',`<label class="field"><span>內容</span><textarea name="text" required>${escapeHtml(item.text)}</textarea></label><div class="field-row"><label class="field"><span>負責人</span><input name="assignee" value="${escapeHtml(item.assignee || '')}" placeholder="尚未指派"></label><label class="field"><span>期限</span><input name="dueDate" type="date" value="${escapeHtml(item.dueDate || '')}"></label></div><input type="hidden" name="captureId" value="${item.id}">`,'儲存修改','capture');
  }
  function startTimer() {
    if (!state.startedAt) state.startedAt = Date.now();
    clearInterval(state.timer); state.timer = setInterval(()=>{ state.elapsed=currentOffset(); const timer=$('#record-timer'); if(timer) timer.textContent=durationText(state.elapsed); },500);
  }
  function stopTimer() { clearInterval(state.timer); state.timer = null; }
  function stopStreamTracks(stream=state.stream) { if(!stream)return;state.stoppingTracks=true;stream.getTracks().forEach((track)=>track.stop());if(state.stream===stream){state.stream=null;state.activeAudioInputLabel='';if(state.audioInputStatus.startsWith('錄音實際使用'))state.audioInputStatus='可選擇系統預設、內建或外接麥克風。';}queueMicrotask(()=>{state.stoppingTracks=false;}); }
  function updateLiveTranscriptStatus() {
    const draft=$('#transcript-live-draft'),status=$('#live-transcription-status');
    if(draft)draft.textContent=state.liveDraft||'等待語音…';
    if(status)status.textContent=state.liveStatus||'載入模型…';
    scrollTranscriptToLatest();
  }
  function finalizeLiveSession(session) {
    if(!session||!session.completeReceived||session.pendingWrites>0||session.finalized)return;
    session.finalized=true;
    if(!session.hadError&&!session.coverageGap&&session.savedCount>0)saveTranscriptionMarker(session.meetingId,session.recordingId);
    if(state.liveSessionId===session.sessionId){state.liveDraft='';state.liveLagMs=0;state.liveSessionId=null;}
    state.liveStatus=session.hadError?liveSttFailureMessage('transcription'):session.coverageGap?'即時字幕可能有缺漏；錄音已保存，會後可產生完整逐字稿。':session.savedCount?'即時逐字稿已更新。':'沒有辨識到文字；錄音已保存，會後可重試或補登逐字稿。';
    state.liveSessions.delete(session.sessionId);
    updateLiveTranscriptStatus();
    if(state.meeting?.id===session.meetingId&&state.route?.page==='meeting')renderMeeting(state.route);
  }
  async function saveLiveTranscriptSegment(session,recordingId,segment) {
    const text=String(segment?.text||'').trim(),timestampMs=Math.max(0,Math.round(Number(segment?.timestampMs)||0));
    if(!text||!session||session.recordingId!==recordingId)return;
    let segmentCache=state.liveSegmentCache.get(session.meetingId);
    if(!segmentCache){
      segmentCache=(async()=>{
        if(state.meeting?.id===session.meetingId)return [...(state.meeting.segments||[])];
        try{return (await api(`/api/meetings/${encodeURIComponent(session.meetingId)}`)).meeting.segments||[];}catch{return [];}
      })();state.liveSegmentCache.set(session.meetingId,segmentCache);
    }
    const savedSegments=await segmentCache;
    const duplicate=savedSegments.some((saved)=>saved.transcriptionSource==='local-whisper'&&saved.recordingId===recordingId&&saved.timestampMs===timestampMs&&saved.text?.trim()===text);
    if(duplicate){session.savedCount++;return;}
    const result=await api(`/api/meetings/${session.meetingId}/segments`,{method:'POST',body:json({timestampMs,speaker:segment.speaker||'未標記',text,transcriptionSource:'local-whisper',recordingId})});
    savedSegments.push(result.segment);
    session.savedCount++;
    if(state.meeting?.id===session.meetingId){
      state.meeting.segments.push(result.segment);
      state.meeting.segments.sort((a,b)=>a.timestampMs-b.timestampMs);
      $('#transcript-empty-state')?.remove();
      $('#transcript-live-results')?.insertAdjacentHTML('beforeend',transcriptSegmentMarkup(result.segment));
      scrollTranscriptToLatest('smooth');
      if(isUnassignedSpeaker(segment.speaker)){const note=$('#transcript-speaker-note');if(note){note.textContent='發言者尚未區分';note.hidden=false;}}
      const count=$('#transcript-count');if(count)count.textContent=String(state.meeting.segments.length);
    }
  }
  function handleLiveTranscriptionMessage(message) {
    if(message.type==='progress'){state.liveStatus=/下載|載入|WebGPU|WASM/.test(message.message||'')?'載入模型…':'準備辨識…';updateLiveTranscriptStatus();return;}
    let session=state.liveSessions.get(message.sessionId);
    if(!session&&message.meetingId&&['stream-window-result','stream-complete','stream-error','stream-storage-warning','stream-storage-recovered'].includes(message.type)){
      session={sessionId:message.sessionId,meetingId:message.meetingId,recordingId:message.recordingId,pendingWrites:0,savedCount:0,hadError:false,completeReceived:false,finalized:false,recordingStopped:true};
      state.liveSessions.set(message.sessionId,session);
    }
    if(message.type==='stream-recovery-error'){console.warn('Live transcription queue recovery failed',message.message);toast(liveSttFailureMessage('recovery'),true);return;}
    if(message.type==='stream-storage-warning'){
      if(!state.asrStorageWarningShown){console.warn('Live transcription storage warning',message.message);toast(liveSttFailureMessage('storage'),true);state.asrStorageWarningShown=true;}
      if(session){session.storageRetrying=true;state.liveStatus=liveSttFailureMessage('storage');updateLiveTranscriptStatus();}return;
    }
    if(message.type==='stream-storage-recovered'){state.asrStorageWarningShown=false;if(session){session.storageRetrying=false;state.liveStatus='辨識中';updateLiveTranscriptStatus();}return;}
    if(message.type==='stream-queue-status'){
      const warning=Number(message.unprocessedBytes)>PENDING_CHUNK_WARNING_BYTES;
      if(warning&&!state.asrQueueWarned){toast('待語音辨識的錄音檔已超過 200 MB；錄音會繼續，辨識佇列會在背景處理。',true);state.asrQueueWarned=true;}
      if(!warning)state.asrQueueWarned=false;
      if(session){session.unprocessedBytes=Number(message.unprocessedBytes)||0;state.liveStatus=warning?'辨識佇列超過 200 MB，背景處理中':'辨識中';updateLiveTranscriptStatus();}
      return;
    }
    if(!session)return;
    if(message.type==='stream-progress'){state.liveStatus='辨識中';updateLiveTranscriptStatus();return;}
    if(message.type==='stream-partial'){
      if(message.text)state.liveDraft=String(message.text);state.liveLagMs=Math.max(0,Number(message.lagMs)||0);
      state.liveStatus=state.liveLagMs>8000?`落後約 ${Math.round(state.liveLagMs/1000)} 秒`:'已更新';updateLiveTranscriptStatus();return;
    }
    if(message.type==='stream-error'){
      session.hadError=true;if(message.native)session.completeReceived=true;state.liveStatus=liveSttFailureMessage('transcription');updateLiveTranscriptStatus();if(message.native)finalizeLiveSession(session);return;
    }
    if(message.type==='stream-segment'){
      session.pendingWrites++;
      void saveLiveTranscriptSegment(session,message.recordingId,message.segment).catch((error)=>{console.warn('Live transcript segment save failed',error);session.hadError=true;state.liveStatus=liveSttFailureMessage('save');updateLiveTranscriptStatus();}).finally(()=>{session.pendingWrites--;finalizeLiveSession(session);});
      return;
    }
    if(message.type==='stream-window-result'){
      session.pendingWrites++;
      void (async()=>{
        try{
          for(const segment of message.segments||[])await saveLiveTranscriptSegment(session,message.recordingId,segment);
          session.hadError=false;
          (message.native?state.liveAsrProvider:state.liveWorkerProvider)?.acknowledgeWindow({sessionId:session.sessionId,windowId:message.windowId,success:true});
        }catch(error){console.warn('Live transcript window save failed',error);session.hadError=true;state.liveStatus=liveSttFailureMessage('save');(message.native?state.liveAsrProvider:state.liveWorkerProvider)?.acknowledgeWindow({sessionId:session.sessionId,windowId:message.windowId,success:false});updateLiveTranscriptStatus();}
        finally{session.pendingWrites--;}
      })();
      return;
    }
    if(message.type==='stream-complete'){
      session.coverageGap=Boolean(message.coverageGap);session.completeReceived=true;finalizeLiveSession(session);
    }
  }
  async function ensureLiveAsrProvider() {
    if(state.nativeLiveStreamingAvailable){
      if(state.liveAsrProvider?.isNative)return state.liveAsrProvider;
      if(state.liveAsrProviderPromise)return state.liveAsrProviderPromise;
      state.liveAsrProviderPromise=window.FlowmeetLiveAsr.createNativeOrWorkerProvider({
        createNativeProvider:()=>window.FlowmeetLiveAsr.createNativeProvider({onMessage:handleLiveTranscriptionMessage}),
        createWorkerProvider:ensureWorkerLiveAsrProvider,
        onNativeFailure:(error)=>{state.nativeLiveStreamingAvailable=false;console.warn('Native live ASR setup failed; using browser transcription.',error);}
      }).then((provider)=>{state.liveAsrProvider=provider;state.liveAsrProviderPromise=null;return provider;}).catch((error)=>{state.liveAsrProviderPromise=null;throw error;});
      return state.liveAsrProviderPromise;
    }
    if(state.liveAsrProvider)return state.liveAsrProvider;
    return ensureWorkerLiveAsrProvider();
  }
  function ensureWorkerLiveAsrProvider() {
    if(state.liveWorkerProvider)return state.liveWorkerProvider;
    const worker=new Worker('./transcription-worker.js?v=20261221-asr-resume1',{type:'module'});
    const provider=window.FlowmeetLiveAsr.createWorkerProvider(worker);
    worker.onmessage=({data})=>handleLiveTranscriptionMessage(data||{});
    worker.onerror=(event)=>{
      const activeSession=state.liveAsrProvider===provider&&state.liveSessionId?state.liveSessions.get(state.liveSessionId):null;
      for(const session of [...state.liveSessions.values()])if(session!==activeSession){session.hadError=true;session.completeReceived=true;finalizeLiveSession(session);}
      console.warn('Live transcription worker failed',event.message);provider.close();if(state.liveAsrProvider===provider)state.liveAsrProvider=null;state.liveWorkerProvider=null;state.liveTranscriptionWorker=null;worker.terminate();state.liveStatus=liveSttFailureMessage('transcription');updateLiveTranscriptStatus();
      setTimeout(async()=>{
        const replacement=ensureWorkerLiveAsrProvider();
        if(activeSession&&state.liveSessions.has(activeSession.sessionId)){
          activeSession.hadError=false;activeSession.coverageGap=true;
          replacement.start({sessionId:activeSession.sessionId,meetingId:activeSession.meetingId,recordingId:activeSession.recordingId,baseOffsetMs:Number(state.sessionOffset)||0,resumeAtMs:currentOffset(),coverageGap:true});
        }else replacement.resumePending();
      },2000);
    };
    state.liveTranscriptionWorker=worker;state.liveWorkerProvider=provider;if(!state.nativeLiveStreamingAvailable)state.liveAsrProvider=provider;return provider;
  }
  async function resumePendingAsr() {
    if(!loadLiveSttPreference(localStorage))return;
    try{if(await hasPendingAsrWindows())ensureWorkerLiveAsrProvider().resumePending();}
    catch(error){console.warn('Live transcription recovery queue could not be read',error);toast(liveSttFailureMessage('recovery'),true);}
  }
  async function startLiveTranscriptionCapture(recordingId) {
    if(!state.stream||!recordingId){state.liveStatus=liveSttFailureMessage('startup');updateLiveTranscriptStatus();return false;}
    if(!window.AudioWorkletNode||!window.AudioContext){state.liveStatus=liveSttFailureMessage('unsupported');updateLiveTranscriptStatus();return false;}
    let session=state.liveSessionId?state.liveSessions.get(state.liveSessionId):null;
    if(session?.hadError){state.liveStatus=liveSttFailureMessage('transcription');updateLiveTranscriptStatus();return false;}
    if(!session){
      let provider;
      try{provider=await ensureLiveAsrProvider();}
      catch(error){console.warn('Live ASR provider unavailable; recording continues without live transcription.',error);state.liveStatus=liveSttFailureMessage('startup');updateLiveTranscriptStatus();return false;}
      const sessionId=crypto.randomUUID();
      session={sessionId,meetingId:state.meeting.id,recordingId,pendingWrites:0,savedCount:0,hadError:false,completeReceived:false,finalized:false};
      state.liveSessions.set(sessionId,session);state.liveSessionId=sessionId;state.liveDraft='';state.liveStatus='載入模型…';
      const terms=window.FlowmeetTranscriptionTerms?.readTerms(localStorage,state.meeting.projectId)||[];
      try{await provider.start({sessionId,meetingId:session.meetingId,recordingId,baseOffsetMs:Number(state.sessionOffset)||0,resumeAtMs:session.resumeAtMs,terms});}catch(error){session.hadError=true;session.completeReceived=true;state.liveStatus=liveSttFailureMessage('startup');updateLiveTranscriptStatus();console.warn('Live ASR provider could not start',error);finalizeLiveSession(session);return false;}
    }
    let context;
    try{
      context=new AudioContext({sampleRate:16000,latencyHint:'interactive'});
      await context.audioWorklet.addModule('./streaming-audio-worklet.js?v=20261219-stream1');
      const source=context.createMediaStreamSource(state.stream);
      const node=new AudioWorkletNode(context,'streaming-audio-processor',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1});
      const captureBaseElapsedMs=Math.max(0,currentOffset()-(Number(state.sessionOffset)||0));
      node.port.onmessage=({data})=>{
        if(data?.type==='pcm'&&state.liveAsrProvider&&state.liveSessions.has(session.sessionId)){
          state.liveAsrProvider.pushAudio({sessionId:session.sessionId,samples:new Float32Array(data.samples),sampleRate:16000,elapsedMs:(Number(state.sessionOffset)||0)+captureBaseElapsedMs+(Number(data.elapsedMs)||0)});
        }
      };
      source.connect(node);node.connect(context.destination);await context.resume();
      state.liveAudioContext=context;state.liveAudioSource=source;state.liveAudioNode=node;state.liveStatus='收音中';updateLiveTranscriptStatus();return true;
    }catch(error){
      console.warn('Live transcription capture could not start',error);
      try{await context?.close();}catch{}
      session.hadError=true;state.liveStatus=liveSttFailureMessage('startup');updateLiveTranscriptStatus();
      if(session.sessionId===state.liveSessionId){state.liveAsrProvider?.cancel(session.sessionId);}
      return false;
    }
  }
  async function stopLiveAudioCapture(finishSession=false) {
    const node=state.liveAudioNode,source=state.liveAudioSource,context=state.liveAudioContext,sessionId=state.liveSessionId;
    state.liveAudioNode=null;state.liveAudioSource=null;state.liveAudioContext=null;
    if(node){
      try{
        await new Promise((resolve)=>{let done=false;const finish=()=>{if(done)return;done=true;clearTimeout(timeout);node.port.removeEventListener('message',onMessage);resolve();};const onMessage=({data})=>{if(data?.type==='flushed')finish();};const timeout=setTimeout(finish,1200);node.port.addEventListener('message',onMessage);node.port.postMessage({type:'flush'});});
      }catch{}
      try{node.disconnect();}catch{}
    }
    try{source?.disconnect();}catch{}
    try{await context?.close();}catch{}
    if(finishSession&&sessionId&&state.liveAsrProvider){try{await state.liveAsrProvider.stop(sessionId);}catch(error){console.warn('Live ASR session did not stop cleanly',error);const session=state.liveSessions.get(sessionId);if(session){session.hadError=true;session.completeReceived=true;finalizeLiveSession(session);}}const session=state.liveSessions.get(sessionId);if(session)session.recordingStopped=true;state.liveSessionId=null;}
  }
  async function handleUnexpectedRecordingEnd(recorder,message) {
    if(state.recorder!==recorder||state.unexpectedEndHandled||state.stoppingTracks)return;
    state.unexpectedEndHandled=true;state.elapsed=currentOffset();state.startedAt=0;stopTimer();
    if(recorder.state!=='inactive')await new Promise((resolve)=>{recorder.addEventListener('stop',resolve,{once:true});try{recorder.stop();}catch{resolve();}});
    await stopLiveAudioCapture(true);stopStreamTracks();
    await state.chunkPersist.catch(()=>{});
    if(state.chunks.length) {
      try {
        await saveRecordingSegment();
        toast(`${message}。已保存中斷前的錄音。`,true);
      } catch {
        renderMeeting(state.route);
        toast(`${message}。${state.chunkSaveError}`,true);
      }
      return;
    }
    state.recorder=null;state.canContinueRecording=false;
    state.audioInputStatus='麥克風連線中斷。';
    if(state.meeting?.status==='live')renderMeeting(state.route);
    toast(`${message}。已盡力保存目前錄音片段，可按「保存已錄片段並進入整理」恢復。`,true);
  }
  async function persistRecordingChunkUntilSaved(meetingId,blob,sequence,timestampMs,sessionOffsetMs) {
    if(!state.chunkSaveError) {
      for(let attempt=0;attempt<3;attempt++) {
        try {
          await persistRecordingChunk(meetingId,blob,sequence,timestampMs,sessionOffsetMs);
          return;
        } catch(error) {
          const full=error?.name==='QuotaExceededError';
          if(!full&&attempt<2) {
            await new Promise(resolve=>setTimeout(resolve,1000*2**attempt));
            continue;
          }
          const reason=full?'瀏覽器儲存空間不足':'錄音片段寫入失敗';
          const action=pagesMode?'請儘快停止錄音，匯出含錄音的備份並騰出空間後重試。':'請儘快停止錄音並確認本機服務可用，再重試保存。';
          state.chunkSaveError=`${reason}，部分錄音只在記憶體中，請勿關閉或重新整理頁面。${action}`;
          const label=$('#transcription-state');
          if(label)label.textContent=state.chunkSaveError;
          toast(state.chunkSaveError,true);
          break;
        }
      }
    }
    state.chunks.push({id:`${meetingId}:${sequence}`,meetingId,blob,sequence,timestampMs,sessionOffsetMs});
  }
  async function startRecordingSession() {
    const m=state.meeting; if(!m||state.audioInputStarting)return false;
    if(state.pendingAudio||state.chunks.length){toast('請先保存尚未寫入的錄音。',true);return false;}
    syncAudioInputSelectionFromControl();state.audioInputStarting=true;const deviceSelect=$('#audio-input-device');if(deviceSelect)deviceSelect.disabled=true;
    let preferredInputId=state.audioInputDeviceId,preferredInputLabel=state.audioInputLabel;
    const previousStatus=m.status;let reopenedMeeting=false;
    const savedSpool=pagesMode?[]:await localRecordingChunks(m.id), serverNext=pagesMode?0:Number(m.audioRecovery?.chunks||0), spoolNext=savedSpool.reduce((next,item)=>Math.max(next,Number(item.sequence)+1),0);
    state.chunks=[];state.chunkSequence=Math.max(serverNext,spoolNext);state.chunkPersist=Promise.resolve();state.sourceUpload=Promise.resolve();for(const item of savedSpool.sort((a,b)=>a.sequence-b.sequence))state.sourceUpload=state.sourceUpload.then(()=>uploadSpooledChunk(m.id,item.sequence));state.chunkSaveError=null;state.pendingChunkBytes=0;state.chunkBacklogWarned=false;state.sessionOffset=state.elapsed;state.runOffset=state.elapsed;
    try {
      if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('此瀏覽器不支援錄音');
      if(pagesMode) await clearLocalRecordingChunks(m.id);
      state.stream = await openSelectedAudioInput();
      const activeTrack=state.stream.getAudioTracks()[0];
      if(!activeTrack)throw new Error('麥克風已開啟，但沒有可用的音訊軌。');
      const actualDeviceId=activeTrack.getSettings?.().deviceId;
      if(state.audioInputDeviceId&&actualDeviceId!==state.audioInputDeviceId)throw new Error('瀏覽器開啟的裝置與選擇不符，已停止錄音。請重新選擇麥克風後再試。');
      state.activeAudioInputLabel=activeTrack.label||state.audioInputLabel||(state.audioInputDeviceId?'所選麥克風':'系統預設麥克風');
      state.audioInputStatus='可選擇系統預設、內建或外接麥克風。';
      preferredInputId=state.audioInputDeviceId||preferredInputId;preferredInputLabel=state.audioInputLabel||preferredInputLabel;
      state.audioInputError='';void refreshAudioInputs();
      const type = ['audio/webm;codecs=opus','audio/webm','audio/mp4'].find((t)=>window.MediaRecorder && MediaRecorder.isTypeSupported(t));
      state.recorder = new MediaRecorder(state.stream, { ...(type?{mimeType:type}:{}), audioBitsPerSecond:RECORDING_AUDIO_BITS_PER_SECOND });
      const actualBitrate=Number(state.recorder.audioBitsPerSecond)||0;
      if(actualBitrate&&actualBitrate<RECORDING_AUDIO_BITS_PER_SECOND*0.75)toast(`瀏覽器實際錄音位元率為 ${Math.round(actualBitrate/1000)} kbps，低於要求的 96 kbps。`,true);
      state.sessionRecordingId=crypto.randomUUID();
      if(previousStatus!=='live') { await api(`/api/meetings/${m.id}`,{method:'PATCH',body:json({status:'live'})});m.status='live';m.endsAt=null;reopenedMeeting=true; }
      state.unexpectedEndHandled=false;
      state.stream.getAudioTracks().forEach((track)=>track.addEventListener('ended',()=>handleUnexpectedRecordingEnd(state.recorder,'麥克風連線中斷'),{once:true}));
      state.recorder.ondataavailable = (event)=>{ if(event.data?.size) { const sequence=state.chunkSequence++, timestampMs=currentOffset(); state.chunkPersist=state.chunkPersist.then(()=>persistRecordingChunkUntilSaved(m.id,event.data,sequence,timestampMs,state.sessionOffset)); } };
      state.recorder.onerror=()=>handleUnexpectedRecordingEnd(state.recorder,'錄音程序意外中止');
      state.recorder.start(1000); state.canContinueRecording=false; state.startedAt=Date.now(); startTimer();
      await startLiveTranscriptionIfEnabled(loadLiveSttPreference(localStorage),state.sessionRecordingId,startLiveTranscriptionCapture);
    } catch (error) {
      state.audioInputStarting=false;
      await stopLiveAudioCapture(true);state.sessionRecordingId=null;
      if(reopenedMeeting) { try { await api(`/api/meetings/${m.id}`,{method:'PATCH',body:json({status:previousStatus})});m.status=previousStatus; } catch {} }
      stopStreamTracks(); state.recorder=null;state.activeAudioInputLabel='';
      state.startedAt=0;state.canContinueRecording=m.status==='live';
      if(preferredInputId){state.audioInputDeviceId=preferredInputId;state.audioInputLabel=preferredInputLabel;try{localStorage.setItem('meetroom:audio-input-device',preferredInputId);if(preferredInputLabel)localStorage.setItem('meetroom:audio-input-label',preferredInputLabel);}catch{}}
      const selectedDevice=state.audioInputDeviceId;
      const unavailableSelected=!!selectedDevice&&(error.name==='NotFoundError'||error.name==='OverconstrainedError');
      if(unavailableSelected){state.audioInputError='所選麥克風目前不可用，已保留您的裝置選擇。請確認外接設備已連接，再按「重新掃描麥克風」。';}
      else if(error.name==='NotAllowedError'||error.name==='SecurityError')state.audioInputError='瀏覽器或作業系統未允許麥克風。請檢查網站權限與系統「麥克風」輸入權限。';
      else if(error.name==='NotFoundError')state.audioInputError='找不到麥克風。請連接或啟用內建／外接收音設備，再按「重新掃描」。';
      else if(error.name==='NotReadableError'||error.name==='AbortError'||error.name==='TrackStartError')state.audioInputError='已找到麥克風但無法開啟。請確認系統輸入來源、關閉其他使用麥克風的程式，再重試。';
      else state.audioInputError=error.message||'麥克風啟動失敗。請檢查裝置連線及瀏覽器、作業系統的麥克風設定。';
      const message=error.message==='此瀏覽器不支援錄音'?'此瀏覽器不支援錄音。可貼上逐字稿、記錄結論，或換用支援錄音的瀏覽器。':state.audioInputError;
      toast(message,true);
      await render(); return false;
    }
    state.audioInputStarting=false;
    if(m.status==='scheduled')await api(`/api/meetings/${m.id}`,{method:'PATCH',body:json({status:'live'})});
    state.canContinueRecording=false;await refresh();await render();return true;
  }
  async function beginMeeting() {
    const m=state.meeting;if(!m)return;
    if(m.status!=='live'){state.elapsed=Math.max(0,...(m.recordings||[]).map((recording)=>(Number(recording.offsetMs)||0)+(Number(recording.durationMs)||0)));state.startedAt=0;}
    await startRecordingSession();
  }
  async function saveRecordingSegment() {
    if(state.segmentSave)return state.segmentSave;
    state.segmentSave=stopAndSaveSegment();
    try { return await state.segmentSave; }
    finally { state.segmentSave=null; }
  }
  async function stopAndSaveSegment() {
    if(!state.meeting||!state.recorder)return false;
    const recorder=state.recorder,offsetMs=Number(state.sessionOffset)||0,durationMs=Math.max(0,currentOffset()-offsetMs);
    if(recorder.state!=='inactive')await new Promise((resolve)=>{recorder.onstop=resolve;try{recorder.stop();}catch{resolve();}});
    await state.chunkPersist;
    if(!pagesMode)await state.sourceUpload;
    await stopLiveAudioCapture(true);
    const meetingId=state.chunks[0]?.meetingId||state.meeting.id;
    const savedChunks=pagesMode?(await localRecordingChunks(meetingId)).concat(state.chunks):[];
    const blob=savedChunks.length?new Blob(savedChunks.map((item)=>item.blob),{type:recorder.mimeType||'audio/webm'}):null;
    stopStreamTracks();state.recorder=null;stopTimer();state.startedAt=0;state.elapsed=offsetMs+durationMs;
    if(blob?.size)state.pendingAudio={meetingId,id:state.sessionRecordingId||crypto.randomUUID(),blob,offsetMs,durationMs};
    else if(!pagesMode&&state.chunkSequence)state.pendingAudio={meetingId,id:state.sessionRecordingId||crypto.randomUUID(),offsetMs,durationMs,commitChunks:true};
    state.sessionRecordingId=null;
    if(state.pendingAudio)await uploadPendingRecording();
    const savedRecording=!!blob?.size||(!pagesMode&&state.chunkSequence>0);
    state.canContinueRecording=true;await refresh();await render();return savedRecording;
  }
  async function changeActiveAudioInput() {
    if(state.audioInputSwitching||!state.recorder)return;
    const resumeRecording=state.recorder.state==='recording';
    const selectedLabel=state.audioInputDeviceId?(state.audioInputDevices.find((device)=>device.deviceId===state.audioInputDeviceId)?.label||state.audioInputLabel||'所選麥克風'):'系統預設麥克風';
    state.audioInputSwitching=true;state.audioInputError='';updateAudioInputStatus();const select=$('#audio-input-device');if(select)select.disabled=true;
    try {
      await saveRecordingSegment();
      if(resumeRecording){const resumed=await startRecordingSession();if(resumed)toast(`已切換並繼續使用「${state.activeAudioInputLabel||selectedLabel}」。`);}
      else toast(`目前錄音片段已保存；按「開始下一段錄音」後會使用「${selectedLabel}」。`);
    } catch(error) { toast(`切換麥克風失敗：${error.message}。目前已保存的錄音仍保留。`,true); }
    finally { state.audioInputSwitching=false;const currentSelect=$('#audio-input-device');if(currentSelect)currentSelect.disabled=false;updateAudioInputStatus(); }
  }
  async function uploadPendingRecording() {
    if(!state.pendingAudio||!state.meeting)return false;
    const pending=state.pendingAudio;
    if(pending.meetingId!==state.meeting.id)throw new Error('請返回原會議保存錄音。');
    if(pending.upload)return pending.upload;
    pending.upload=savePendingAudio(pending);
    try { return await pending.upload; }
    finally { pending.upload=null; }
  }
  async function savePendingAudio(pending) {
    if(pending.commitChunks) {
      // The server requires contiguous indices. Retry only the unacknowledged
      // suffix, including when the commit response itself is lost.
      while(state.chunks.length) {
        await uploadRecordingChunk(state.chunks[0]);
        state.chunks.shift();
      }
      await api(`/api/meetings/${pending.meetingId}/audio-chunks/commit`,{method:'POST',headers:{'x-recording-id':pending.id,'x-recording-offset-ms':String(pending.offsetMs),'x-recording-duration-ms':String(pending.durationMs)}});
    } else await api(`/api/meetings/${pending.meetingId}/audio`,{method:'POST',headers:{'content-type':pending.blob.type||'audio/webm','x-recording-id':pending.id,'x-recording-offset-ms':String(pending.offsetMs),'x-recording-duration-ms':String(pending.durationMs)},body:pending.blob});
    if(state.pendingAudio===pending) {
      state.pendingAudio=null;
      state.chunks=[];
      state.chunkSaveError=null;
    }
    return true;
  }
  function recorderTransition(recorder,method,eventName,expectedState) {
    if(recorder.state===expectedState)return Promise.resolve(true);
    return new Promise((resolve)=>{
      let settled=false;
      const finish=()=>{if(settled)return;settled=true;clearTimeout(timeout);recorder.removeEventListener(eventName,finish);resolve(recorder.state===expectedState);};
      const timeout=setTimeout(finish,1200);
      recorder.addEventListener(eventName,finish,{once:true});
      try{recorder[method]();}catch{finish();}
    });
  }
  async function pauseRecording() {
    if(state.recorder?.state!=='recording')return;
    state.elapsed=currentOffset();state.startedAt=0;stopTimer();
    if(!await recorderTransition(state.recorder,'pause','pause','paused')){state.runOffset=state.elapsed;state.startedAt=Date.now();startTimer();toast('瀏覽器未能暫停錄音，錄音仍在繼續。',true);return;}
    await stopLiveAudioCapture(false);
    renderMeeting(state.route);
  }
  async function resumeRecording() {
    if(state.recorder?.state!=='paused')return;
    state.runOffset=state.elapsed;state.startedAt=Date.now();
    if(!await recorderTransition(state.recorder,'resume','resume','recording')){state.startedAt=0;stopTimer();toast('瀏覽器未能繼續錄音，請再試一次或保存目前片段。',true);return;}
    await startLiveTranscriptionIfEnabled(loadLiveSttPreference(localStorage),state.sessionRecordingId,startLiveTranscriptionCapture);
    startTimer();renderMeeting(state.route);
  }
  async function finishMeeting() {
    if(state.saving) return; state.saving=true; stopTimer();
    try {
      const saved=state.recorder?await saveRecordingSegment():false;
      if(state.pendingAudio)await uploadPendingRecording();
      await api(`/api/meetings/${state.meeting.id}/finish`,{method:'POST',body:json({})});
      state.startedAt=0;state.canContinueRecording=false;toast(saved?'錄音已保存，請整理逐字稿與會議結論。':'會議已結束，請整理逐字稿與會議結論。');
      await refresh(); await render();
    } catch(error) { if(state.meeting)renderMeeting(state.route);toast(`結束會議時發生問題：${error.message}。錄音仍保留，可重試保存。`,true); }
    finally { state.saving=false; }
  }
  async function recoverInterruptedRecording() {
    if(!state.meeting||state.meeting.status!=='live')return;
    const chunks=pagesMode?await localRecordingChunks(state.meeting.id):[];
    const recoveredCount=pagesMode?chunks.length:Number(state.meeting.audioRecovery?.chunks||0);
    if(pagesMode&&chunks.length) {
      const ordered=[...chunks].sort((a,b)=>a.sequence-b.sequence), first=ordered[0], last=ordered.at(-1);
      const offsetMs=Math.max(0,Number(first.sessionOffsetMs)||0), lastAt=Math.max(offsetMs,Number(last.timestampMs)||offsetMs);
      // Chunks are emitted by MediaRecorder with a 1 s timeslice. Estimate the
      // final chunk interval from the previous timestamps to avoid truncation.
      const previous=ordered.at(-2), previousAt=Number(previous?.timestampMs);
      const finalInterval=Number.isFinite(previousAt)&&lastAt>previousAt?lastAt-previousAt:1000;
      const durationMs=Math.max(0,lastAt-offsetMs+Math.min(finalInterval,1500));
      const blob=new Blob(ordered.map((item)=>item.blob),{type:first.blob?.type||'audio/webm'});
      if(!blob.size)throw new Error('找不到可恢復的錄音片段，原始片段仍保留。');
      // Deterministic for the same saved chunk set, so retrying after a lost
      // response replays the original upload instead of creating another file.
      const recordingId=`recovery-${state.meeting.id}-${first.sequence}-${last.sequence}-${Number(first.timestampMs)||0}-${lastAt}`;
      await api(`/api/meetings/${state.meeting.id}/audio`,{method:'POST',headers:{'content-type':blob.type||'audio/webm','x-recording-id':recordingId,'x-recording-offset-ms':String(offsetMs),'x-recording-duration-ms':String(durationMs)},body:blob});
      await clearLocalRecordingChunks(state.meeting.id);
    }
    await api(`/api/meetings/${state.meeting.id}/finish`,{method:'POST',body:json({})});
    state.data=null;state.meeting=null;await render();toast(recoveredCount?'中斷前已保存的錄音片段已合併，請整理會議結論。':'已進入會後整理；沒有可恢復的錄音片段，既有逐字稿仍保留。');
  }
  async function handleAction(action, target) {
    const id=target.dataset.id;
    if(action==='save-transcription-terms') {
      const field=$('#transcription-terms');
      const terms=FlowmeetTranscriptionTerms.normalizeTerms(field?.value||'');
      if(!FlowmeetTranscriptionTerms.writeTerms(localStorage,state.meeting?.projectId,terms)){toast('無法在此瀏覽器保存詞彙。',true);return;}
      renderMeeting(state.route);toast('專案辨識詞彙已保存。');
      return;
    }
    if(action==='export-backup') { await exportBackup(); return; }
    if(action==='import-backup') { $('#backup-file').click(); return; }
    if(action==='retry') { state.data=null; await render(); return; }
    if(action==='refresh-audio-inputs') { state.audioInputError='';await refreshAudioInputs();return; }
    if(action==='test-audio-input') { await testAudioInput();return; }
    if(action==='transcribe-recordings') { await transcribeMeetingRecordings(); return; }
    if(action==='transcribe-native') { await transcribeNativeRecordings(); return; }
    if(action==='rerun-recording-candidate') { await transcribeMeetingRecordings(target.dataset.recordingId); return; }
    if(action==='rerun-transcript-segment') { await transcribeMeetingRecordings(null,target.dataset.id); return; }
    if(action==='adopt-transcript-candidate') { const meetingId=state.meeting?.id,candidateId=target.dataset.candidateId,segmentIndex=Number(target.dataset.segmentIndex);if(!meetingId||!candidateId||!Number.isInteger(segmentIndex))return;const result=await api(`/api/meetings/${meetingId}/transcription-candidates/${candidateId}/adopt`,{method:'POST',body:json({segmentIndex})});if(state.meeting?.id===meetingId){if(!state.meeting.segments.some((segment)=>segment.id===result.segment.id))state.meeting.segments.push(result.segment);const candidate=state.meeting.transcriptionCandidates?.find((item)=>item.id===candidateId);if(candidate?.segments?.[segmentIndex])candidate.segments[segmentIndex].adoptedSegmentId=result.segment.id;renderMeeting(state.route);}toast('候選文字已新增到逐字稿；原片段保留。');return; }
    if(action==='cancel-transcription') { state.transcriptionWorker?.terminate();state.transcriptionWorker=null;state.decodedTranscriptionAudio=null;state.transcriptionBusy=false;state.transcriptionMessage='';await render();toast('已取消逐字稿辨識。');return; }
    if(action==='toggle-menu') { $('.sidebar').classList.toggle('is-open'); return; }
    if(action==='return-live') { await navigateTo(`#meeting/${state.meeting.id}`); return; }
    if(action==='close-modal') { if(target.classList.contains('modal-backdrop') && target!==target.closest('.modal-card') || target.classList.contains('modal-close') || target.closest('[data-action="close-modal"]')) modalRoot.innerHTML=''; return; }
    if(action==='new-project') return newProjectModal();
    if(action==='edit-project') return editProjectModal(project(id)||project(state.route?.id));
    if(action==='export-project') return exportProject(target.dataset.projectId||state.route?.id);
    if(action==='export-meeting') return exportMeeting(state.meeting?.id||id);
    if(action==='delete-project') {
      const item=project(id)||project(state.route?.id);if(!item)throw new Error('找不到這個專案。');
      if(!confirm(`確定刪除「${item.name}」？這會一併永久刪除其中的會議、錄音、逐字稿與工作，無法復原。請先匯出備份。`))return;
      if(state.meeting?.status==='live'&&!await navigateTo('#home'))return;
      const meetings=(state.data?.meetings||[]).filter((meeting)=>meeting.projectId===item.id),meetingIds=meetings.map((meeting)=>meeting.id);
      stopLiveTranscriptionWorker();
      try{await api(`/api/projects/${item.id}`,{method:'DELETE'});await clearAsrWindows(meetingIds);}
      catch(error){void resumePendingAsr();throw error;}
      state.liveSegmentCache.clear();
      for(const meeting of meetings){for(const recording of meeting.recordings||[])replaceAudioObjectURL(recording.id);if(meeting.audio?.id)replaceAudioObjectURL(meeting.audio.id);localStorage.removeItem(transcriptionMarkerKey(meeting.id));}
      modalRoot.innerHTML='';state.data=null;state.meeting=null;await navigateTo('#home');void resumePendingAsr();toast('專案及其會議、錄音與工作已刪除。');return;
    }
    if(action==='set-task-filter') { const scope=target.dataset.scope, filter=target.dataset.filter; if(['all','todo','in_progress','done'].includes(filter)&&['work','projectWork'].includes(scope)){state.filters[scope]=filter;await render();} return; }
    if(action==='set-work-sort') { const key=target.dataset.sort;if(['title','project','assignee','status','dueDate'].includes(key)){if(state.workTable.sortKey===key)state.workTable.sortDirection=state.workTable.sortDirection==='asc'?'desc':'asc';else{state.workTable.sortKey=key;state.workTable.sortDirection='asc';}await render();}return; }
    if(action==='new-meeting') return newMeetingModal(target.dataset.projectId || (state.route?.page==='project'?state.route.id:''));
    if(action==='new-task') return newTaskModal(target.dataset.projectId || (state.route?.page==='project'?state.route.id:''));
    if(action==='open-project') { await navigateTo(`#project/${id}`); return; }
    if(action==='open-meeting') { if(target.dataset.at) sessionStorage.setItem('meeting-jump-at',target.dataset.at); const opened=await navigateTo(`#meeting/${id}`);if(!opened&&target.dataset.at)sessionStorage.removeItem('meeting-jump-at');return; }
    if(action==='edit-transcript-segment') { const row=target.closest('.transcript-segment');if(!row)return;$('.transcript-segment-view',row).hidden=true;const form=$('.transcript-edit-form',row);form.hidden=false;$('textarea[name="text"]',form)?.focus();return; }
    if(action==='cancel-transcript-edit') { const row=target.closest('.transcript-segment');if(!row)return;$('.transcript-edit-form',row).hidden=true;$('.transcript-segment-view',row).hidden=false;return; }
    if(action==='start-recording') { await beginMeeting(); return; }
    if(action==='retry-save-recording') { try{await uploadPendingRecording();state.canContinueRecording=true;await refresh();await render();toast('錄音片段已保存，可繼續錄音。');}catch(error){renderMeeting(state.route);toast(`錄音片段保存失敗：${error.message}。此段錄音仍保留，可再次重試。`,true);}return; }
    if(action==='continue-recording') { await startRecordingSession(); return; }
    if(action==='pause-recording') { await pauseRecording(); return; }
    if(action==='resume-recording') { await resumeRecording(); return; }
    if(action==='save-recording-segment') { try { await saveRecordingSegment(); toast('這段錄音已保存；會議仍在進行。'); } catch(error) { renderMeeting(state.route);toast(`保存錄音片段失敗：${error.message}。此段錄音仍保留，可再次重試。`,true); } return; }
    if(action==='finish-meeting') { await finishMeeting(); return; }
    if(action==='finish-text-meeting') { await api(`/api/meetings/${state.meeting.id}/finish`,{method:'POST',body:json({})});state.data=null;state.meeting=null;await render();toast('已進入會後整理；此會議以手動逐字稿與結論記錄。');return; }
    if(action==='recover-recording') { await recoverInterruptedRecording(); return; }
    if(action==='complete-meeting') { await api(`/api/meetings/${state.meeting.id}`,{method:'PATCH',body:json({status:'completed'})}); state.data=null; await render(); toast('會議整理完成；之後仍可補錄音訊。'); return; }
    if(action==='confirm-capture') { const item=state.meeting.captures.find((c)=>c.id===id); const result=await api(`/api/captures/${id}/confirm`,{method:'POST',body:json({assignee:item.assignee,dueDate:item.dueDate})}); if(result.task) toast('待辦已加入專案工作'); state.data=null; await render(); return; }
    if(action==='reject-capture') { await api(`/api/captures/${id}/reject`,{method:'POST',body:json({})}); state.data=null; await render(); toast('已略過這項建議'); return; }
    if(action==='edit-capture') { const item=state.meeting.captures.find((c)=>c.id===id); return editCaptureModal(item); }
    if(action==='edit-task') { const task=state.data.tasks.find((t)=>t.id===id); return editTaskModal(task); }
    if(action==='toggle-task') { const task=state.data.tasks.find((t)=>t.id===id); const status=task.status==='done'?'todo':'done'; await api(`/api/tasks/${id}`,{method:'PATCH',body:json({status})}); state.data=null; await render(); return; }
  }
  document.addEventListener('click', async (event) => {
    const anchor=event.target.closest('a[href^="#"]');
    if(anchor) {
      event.preventDefault();
      $('.sidebar')?.classList.remove('is-open');
      try { await navigateTo(anchor.hash); } catch(error) { toast(error.message,true); }
      return;
    }
    const actionTarget=event.target.closest('[data-action]'); if(!actionTarget) return;
    // The backdrop is an ancestor of every modal control. Don't treat clicks
    // inside the dialog (including submit buttons) as backdrop clicks.
    if(actionTarget.dataset.action==='close-modal' && actionTarget.classList.contains('modal-backdrop') && event.target.closest('.modal-card')) return;
    event.preventDefault();
    try { await handleAction(actionTarget.dataset.action,actionTarget); } catch(error) { toast(error.message,true); }
  });
  document.addEventListener('keydown',(event)=>{ if(event.target.matches('.manual-transcript textarea')&&event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();event.target.form?.requestSubmit();return;} if((event.key==='Enter'||event.key===' ') && event.target.matches('[role="button"][data-action]')) { event.preventDefault(); event.target.click(); } if(event.key==='Escape') modalRoot.innerHTML=''; });
  document.addEventListener('change', async (event)=>{
    const target=event.target;
    if(target.matches('#live-stt-enabled')) { saveLiveSttPreference(localStorage,target.checked);if(target.checked)void resumePendingAsr();return; }
    if(target.matches('#backup-file')) { const file=target.files?.[0]; target.value=''; if(file) { try { await restoreBackup(file); } catch(error) { toast(`還原失敗：${error.message}`,true); } } return; }
    if(target.matches('#audio-input-device')) { state.audioInputDeviceId=target.value;state.audioInputLabel=state.audioInputDevices.find((device)=>device.deviceId===target.value)?.label||'';state.audioInputError='';try{if(state.audioInputDeviceId){localStorage.setItem('meetroom:audio-input-device',state.audioInputDeviceId);localStorage.setItem('meetroom:audio-input-label',state.audioInputLabel);}else{localStorage.removeItem('meetroom:audio-input-device');localStorage.removeItem('meetroom:audio-input-label');}}catch{}state.audioInputStatus=state.audioInputDeviceId?'下一段錄音會使用所選麥克風。':'下一段錄音會使用系統預設麥克風。';updateAudioInputStatus();if(state.recorder&&(state.recorder.state==='recording'||state.recorder.state==='paused'))void changeActiveAudioInput();return; }
    if(target.matches('[data-work-filter]')) { const key=target.dataset.workFilter,value=target.value;if(['project','assignee','status'].includes(key)){state.workTable[key]=value;await render();}return; }
    if(target.matches('[data-action="task-status"]')) { try { await api(`/api/tasks/${target.dataset.id}`,{method:'PATCH',body:json({status:target.value})}); state.data=null; await render(); } catch(error){toast(error.message,true);} }
  });
  document.addEventListener('submit', async (event)=>{
    const form=event.target; if(!form.matches('[data-form]')) return; event.preventDefault();
    const data=Object.fromEntries(new FormData(form).entries());
    try {
      if(form.dataset.form==='modal') {
        const kind=form.dataset.modalKind;
        if(kind==='project') { const result=await api('/api/projects',{method:'POST',body:json({name:data.name,description:data.description})}); modalRoot.innerHTML=''; await refresh(); await navigateTo(`#project/${result.project.id}`); toast('專案已建立'); return; }
        if(kind==='project-edit') { await api(`/api/projects/${data.projectId}`,{method:'PATCH',body:json({name:data.name,description:data.description,status:data.status})});modalRoot.innerHTML='';state.data=null;await render();toast('專案已更新');return; }
        if(kind==='meeting') { const result=await api('/api/meetings',{method:'POST',body:json({projectId:data.projectId,title:data.title,agenda:data.agenda,participants:data.participants.split(/[，,\n]/).map((x)=>x.trim()).filter(Boolean)})}); modalRoot.innerHTML=''; await refresh(); await navigateTo(`#meeting/${result.meeting.id}`); toast('會議已建立'); return; }
        if(kind==='task') { await api('/api/tasks',{method:'POST',body:json({projectId:data.projectId,title:data.title,description:data.description,assignee:data.assignee,dueDate:data.dueDate || null})}); modalRoot.innerHTML=''; state.data=null; await render(); toast('工作已加入專案'); return; }
        if(kind==='task-edit') { await api(`/api/tasks/${data.taskId}`,{method:'PATCH',body:json({title:data.title,assignee:data.assignee,dueDate:data.dueDate || null,status:data.status})}); modalRoot.innerHTML=''; state.data=null; await render(); toast('工作已更新'); return; }
        if(kind==='capture') { await api(`/api/captures/${data.captureId}`,{method:'PATCH',body:json({text:data.text,assignee:data.assignee,dueDate:data.dueDate || null})}); modalRoot.innerHTML=''; state.data=null; await render(); toast('結論已更新'); return; }
      }
      if(form.dataset.form==='capture') { await api(`/api/meetings/${state.meeting.id}/captures`,{method:'POST',body:json({type:data.type,text:data.text,timestampMs:currentOffset()})}); form.reset(); state.data=null; await render(); toast('已加入會議結論'); return; }
      if(form.dataset.form==='manual-transcript') { const timestampMs=parseTranscriptTimecode(data.timecode),pageScrollY=window.scrollY,pageScrollX=window.scrollX;await api(`/api/meetings/${state.meeting.id}/segments`,{method:'POST',body:json({timestampMs,speaker:data.speaker || '未標記',text:data.text})}); form.reset(); state.data=null; await render();window.scrollTo(pageScrollX,pageScrollY);requestAnimationFrame(()=>window.scrollTo(pageScrollX,pageScrollY));toast('逐字稿已新增'); return; }
      if(form.dataset.form==='edit-transcript-segment') { await api(`/api/segments/${encodeURIComponent(form.dataset.id)}`,{method:'PATCH',body:json({text:data.text,speaker:data.speaker})}); state.data=null; await render(); toast('逐字稿修正已儲存'); return; }
    } catch(error) { toast(error.message,true); }
  });
  window.addEventListener('hashchange',()=>{ if(ignoreNextHashChange){ignoreNextHashChange=false;return;} void navigateTo(location.hash).catch((error)=>toast(error.message,true)); });
  render();
  void api('/api/speech/capabilities').then(({speech})=>{state.nativeWhisperAvailable=!!speech?.engines?.whisperNative?.available;state.nativeLiveStreamingAvailable=!!speech?.engines?.whisperNative?.liveStreaming?.available;if(state.route?.page==='meeting')renderMeeting(state.route);}).catch(()=>{});
  void resumePendingAsr();
})();
