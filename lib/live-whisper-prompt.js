function buildLivePrompt(value) {
  const terms = Array.isArray(value) ? value : [];
  const normalized = [];
  const seen = new Set();
  let bytes = 0;
  for (const candidate of terms) {
    if (typeof candidate !== 'string') continue;
    const term = candidate.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
    const key = term.toLocaleLowerCase();
    if (!term || seen.has(key)) continue;
    const separatorBytes = normalized.length ? 2 : 0;
    const termBytes = Buffer.byteLength(term, 'utf8');
    if (normalized.length >= 40 || bytes + separatorBytes + termBytes > 1000) break;
    seen.add(key); normalized.push(term); bytes += separatorBytes + termBytes;
  }
  return normalized.join(', ');
}

module.exports = { buildLivePrompt };
