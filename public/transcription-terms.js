(() => {
  function normalizeTerms(value) {
    const items = Array.isArray(value) ? value : String(value || '').split(/[\n,，]/);
    const seen = new Set();
    const terms = [];
    for (const item of items) {
      const term = String(item || '').trim().slice(0, 120);
      const key = term.toLocaleLowerCase();
      if (!term || seen.has(key)) continue;
      seen.add(key);
      terms.push(term);
      if (terms.length >= 100) break;
    }
    return terms;
  }
  const termsStorageKey = (projectId) => `flowmeet:transcription-terms:${encodeURIComponent(String(projectId || ''))}`;
  function readTerms(storage, projectId) {
    try { return normalizeTerms(JSON.parse(storage.getItem(termsStorageKey(projectId)) || '[]')); }
    catch { return []; }
  }
  function writeTerms(storage, projectId, value) {
    try {
      storage.setItem(termsStorageKey(projectId), JSON.stringify(normalizeTerms(value)));
      return true;
    } catch { return false; }
  }
  if (typeof module !== 'undefined') module.exports = { normalizeTerms, termsStorageKey, readTerms, writeTerms };
  globalThis.FlowmeetTranscriptionTerms = { normalizeTerms, termsStorageKey, readTerms, writeTerms };
})();
