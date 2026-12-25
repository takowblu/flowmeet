(() => {
  const DEFAULTS = Object.freeze({ beforeMs: 5000, afterMs: 8000, nextSegmentTailMs: 3000, maxWindowMs: 30000 });

  function calculateRerunWindow({ recording, segment, segments = [], audioDurationMs, sampleRate = 16000, ...options } = {}) {
    if (!recording || typeof recording.id !== 'string') throw new TypeError('A source recording is required.');
    if (!segment || typeof segment !== 'object' || Array.isArray(segment)) throw new TypeError('A transcript segment is required.');
    const settings = { ...DEFAULTS, ...options };
    if (![settings.beforeMs, settings.afterMs, settings.nextSegmentTailMs, settings.maxWindowMs, sampleRate].every((value) => Number.isFinite(value) && value >= 0)) {
      throw new RangeError('Rerun window settings must be non-negative finite numbers.');
    }
    if (settings.maxWindowMs <= 0 || sampleRate <= 0) throw new RangeError('Rerun window and sample rate must be positive.');
    if (segment.recordingId && segment.recordingId !== recording.id) throw new Error('The selected segment belongs to another recording.');

    const recordingOffsetMs = Number(recording.offsetMs) || 0;
    const durationMs = Number(audioDurationMs) || Number(recording.durationMs);
    const timestampMs = Number(segment.timestampMs);
    if (!Number.isFinite(recordingOffsetMs) || recordingOffsetMs < 0 || !Number.isFinite(durationMs) || durationMs <= 0) {
      throw new RangeError('A valid recording offset and duration are required.');
    }
    if (!Number.isFinite(timestampMs) || timestampMs < recordingOffsetMs || timestampMs > recordingOffsetMs + durationMs) {
      throw new RangeError('The selected segment timestamp is outside the source recording.');
    }

  // Transcript rows have a start time but no end time. Keep five seconds before,
  // at least eight seconds after, and up to three seconds after the next row;
  // never send more than a 30-second crop to the Worker.
  const targetStartMs = timestampMs - recordingOffsetMs;
    const nextStartMs = segments
      .filter((item) => item && item.recordingId === recording.id && Number.isFinite(Number(item.timestampMs)))
      .map((item) => Number(item.timestampMs) - recordingOffsetMs)
      .filter((value) => value > targetStartMs)
      .sort((a, b) => a - b)[0];
    const startMs = Math.max(0, targetStartMs - settings.beforeMs);
    const estimatedEndMs = Number.isFinite(nextStartMs)
      ? Math.max(targetStartMs + settings.afterMs, nextStartMs + settings.nextSegmentTailMs)
      : targetStartMs + settings.afterMs;
    const maximumEndMs = Math.min(durationMs, startMs + settings.maxWindowMs);
    const endMs = Math.min(maximumEndMs, Math.max(targetStartMs, estimatedEndMs));
    if (endMs <= startMs) throw new RangeError('Could not create an audio window around the selected segment.');

    return {
      startMs,
      endMs,
      durationMs: endMs - startMs,
      startSample: Math.max(0, Math.floor(startMs * sampleRate / 1000)),
      endSample: Math.max(0, Math.ceil(endMs * sampleRate / 1000)),
      sampleRate,
    };
  }

  function sliceRerunAudio(audio, window) {
    if (!(audio instanceof Float32Array)) throw new TypeError('Decoded audio must be a Float32Array.');
    if (!window || !Number.isSafeInteger(window.startSample) || !Number.isSafeInteger(window.endSample)) throw new TypeError('A valid rerun window is required.');
    const startSample = Math.min(audio.length, Math.max(0, window.startSample));
    const endSample = Math.min(audio.length, Math.max(startSample, window.endSample));
    if (endSample <= startSample) throw new RangeError('The selected audio window is empty.');
    return audio.slice(startSample, endSample);
  }

  const api = { calculateRerunWindow, sliceRerunAudio };
  if (typeof module !== 'undefined') module.exports = api;
  globalThis.FlowmeetTranscriptionRerunWindow = api;
})();
