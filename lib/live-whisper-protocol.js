const FRAME_TYPES = Object.freeze({
  start: 1,
  audio: 2,
  stop: 3,
  cancel: 4,
  ready: 128,
  partial: 129,
  final: 130,
  complete: 131,
  error: 132,
  cancelled: 133,
});
const TYPE_NAMES = Object.freeze(Object.fromEntries(Object.entries(FRAME_TYPES).map(([name, type]) => [type, name])));
const MAX_AUDIO_SAMPLES = 16000;
const MAX_START_BYTES = 4096;
const MAX_EVENT_BYTES = 64 * 1024;
const HEADER_BYTES = 5;

function frame(type, payload = Buffer.alloc(0)) {
  const code = FRAME_TYPES[type];
  if (!code) throw new TypeError('Live Whisper frame type is invalid.');
  const header = Buffer.alloc(HEADER_BYTES);
  header[0] = code;
  header.writeUInt32LE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function encodeFrame(type, value = {}) {
  if (type === 'start') {
    const language = typeof value.language === 'string' ? value.language : 'auto';
    const prompt = typeof value.prompt === 'string' ? value.prompt : '';
    const languageBytes = Buffer.from(language, 'utf8');
    const promptBytes = Buffer.from(prompt, 'utf8');
    if (!/^(auto|[a-z]{2,3})$/.test(language) || languageBytes.length > 8) throw new TypeError('Live Whisper language is invalid.');
    if (promptBytes.length > 1000 || prompt.includes('\0')) throw new RangeError('Live Whisper prompt exceeds its safe limit.');
    const payload = Buffer.alloc(1 + languageBytes.length + 2 + promptBytes.length);
    payload[0] = languageBytes.length;
    languageBytes.copy(payload, 1);
    payload.writeUInt16LE(promptBytes.length, 1 + languageBytes.length);
    promptBytes.copy(payload, 3 + languageBytes.length);
    return frame(type, payload);
  }
  if (type === 'audio') {
    const { elapsedMs, samples } = value;
    if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0) throw new RangeError('Live Whisper elapsed time is invalid.');
    if (!(samples instanceof Float32Array) || !samples.length || samples.length > MAX_AUDIO_SAMPLES) {
      throw new RangeError('Live Whisper audio frame must contain at most one second of Float32 PCM.');
    }
    const payload = Buffer.alloc(8 + samples.length * 4);
    payload.writeBigUInt64LE(BigInt(elapsedMs), 0);
    for (let index = 0; index < samples.length; index += 1) payload.writeFloatLE(samples[index], 8 + index * 4);
    return frame(type, payload);
  }
  if (type === 'stop' || type === 'cancel') return frame(type);
  throw new TypeError('Live Whisper frame type is invalid.');
}

function decodeFrames(input, previous = Buffer.alloc(0)) {
  const bytes = previous.length ? Buffer.concat([previous, input]) : Buffer.from(input);
  const frames = [];
  let offset = 0;
  while (bytes.length - offset >= HEADER_BYTES) {
    const code = bytes[offset];
    const name = TYPE_NAMES[code];
    const length = bytes.readUInt32LE(offset + 1);
    if (!name) throw new TypeError('Live Whisper returned an unknown frame type.');
    const maxLength = name === 'audio' ? 8 + MAX_AUDIO_SAMPLES * 4 : name === 'start' ? MAX_START_BYTES : MAX_EVENT_BYTES;
    if (length > maxLength) throw new RangeError('Live Whisper frame exceeds the protocol size limit.');
    if (bytes.length - offset - HEADER_BYTES < length) break;
    const payload = bytes.subarray(offset + HEADER_BYTES, offset + HEADER_BYTES + length);
    if (name === 'audio') {
      if (length < 12 || (length - 8) % 4 !== 0) throw new TypeError('Live Whisper audio frame is malformed.');
      const samples = new Float32Array((length - 8) / 4);
      for (let index = 0; index < samples.length; index += 1) samples[index] = payload.readFloatLE(8 + index * 4);
      const elapsedMs = payload.readBigUInt64LE(0);
      if (elapsedMs > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Live Whisper elapsed time is out of range.');
      frames.push({ type: name, elapsedMs: Number(elapsedMs), samples });
    } else if (name === 'start') {
      if (length < 3) throw new TypeError('Live Whisper start frame is malformed.');
      const languageLength = payload[0];
      if (languageLength > 8 || 3 + languageLength > length) throw new TypeError('Live Whisper start frame is malformed.');
      const promptLength = payload.readUInt16LE(1 + languageLength);
      if (3 + languageLength + promptLength !== length) throw new TypeError('Live Whisper start frame is malformed.');
      frames.push({ type: name, language: payload.toString('utf8', 1, 1 + languageLength), prompt: payload.toString('utf8', 3 + languageLength) });
    } else if (['ready', 'partial', 'final', 'complete', 'error', 'cancelled'].includes(name)) {
      let event;
      try { event = JSON.parse(payload.toString('utf8')); }
      catch { throw new TypeError('Live Whisper event JSON is invalid.'); }
      if (!event || typeof event !== 'object' || Array.isArray(event)) throw new TypeError('Live Whisper event is malformed.');
      frames.push({ ...event, type: name });
    } else {
      if (length) throw new TypeError('Live Whisper control frame must be empty.');
      frames.push({ type: name });
    }
    offset += HEADER_BYTES + length;
  }
  return { frames, remainder: Buffer.from(bytes.subarray(offset)) };
}

module.exports = { FRAME_TYPES, MAX_AUDIO_SAMPLES, encodeFrame, decodeFrames };
