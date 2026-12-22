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
  root.loadLiveSttPreference = loadLiveSttPreference;
  root.saveLiveSttPreference = saveLiveSttPreference;
  root.startLiveTranscriptionIfEnabled = startLiveTranscriptionIfEnabled;
  if (typeof module !== 'undefined' && module.exports) module.exports = { loadLiveSttPreference, saveLiveSttPreference, startLiveTranscriptionIfEnabled };
})(typeof window !== 'undefined' ? window : globalThis);
