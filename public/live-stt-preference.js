(function (root) {
  const KEY = 'flowmeet:live-stt';
  function loadLiveSttPreference(storage) {
    try { return storage?.getItem(KEY) === 'true'; } catch { return false; }
  }
  function saveLiveSttPreference(storage, enabled) {
    try { storage?.setItem(KEY, enabled ? 'true' : 'false'); } catch {}
  }
  async function startLiveTranscriptionIfEnabled(enabled, recordingId, capture) {
    if (!enabled) return false;
    return capture(recordingId);
  }
  function liveSttFailureMessage(kind) {
    const messages = {
      unsupported: '此瀏覽器不支援即時逐字稿。錄音會繼續；會後可按「產生逐字稿」重新辨識。',
      startup: '即時逐字稿啟動失敗，錄音仍在繼續。請保持頁面開啟；會後可按「產生逐字稿」重新辨識。',
      transcription: '即時辨識暫停，錄音仍會繼續保存。請保持頁面開啟；會後可按「產生逐字稿」重新辨識。',
      storage: '即時逐字稿暫存遇到問題，系統會持續重試。錄音仍會繼續；如錄音片段保存也受影響，畫面會另行提示。請保持頁面開啟。',
      recovery: '待辨識佇列未能恢復，錄音片段仍保留；會後可按「產生逐字稿」重新辨識。',
      save: '逐字稿保存未完成；錄音仍會繼續保存。請在會後檢查逐字稿，必要時重新辨識。',
    };
    return messages[kind] || messages.transcription;
  }
  root.loadLiveSttPreference = loadLiveSttPreference;
  root.saveLiveSttPreference = saveLiveSttPreference;
  root.startLiveTranscriptionIfEnabled = startLiveTranscriptionIfEnabled;
  root.liveSttFailureMessage = liveSttFailureMessage;
  if (typeof module !== 'undefined' && module.exports) module.exports = { loadLiveSttPreference, saveLiveSttPreference, startLiveTranscriptionIfEnabled, liveSttFailureMessage };
})(typeof window !== 'undefined' ? window : globalThis);
