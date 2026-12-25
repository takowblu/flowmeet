/* Transport-neutral live ASR session contract with the current browser Worker adapter. */
(function exposeLiveAsrProvider(globalScope) {
  const NATIVE_LIVE_UNAVAILABLE = Object.freeze({
    available: false,
    reason: 'native_live_helper_unavailable',
  });

  class WorkerLiveAsrProvider {
    constructor(worker) {
      if (!worker || typeof worker.postMessage !== 'function') throw new TypeError('A live ASR worker is required.');
      this.worker = worker;
      this.sessions = new Map();
      this.closed = false;
    }

    start({ sessionId, meetingId, recordingId, baseOffsetMs = 0, resumeAtMs, coverageGap = false }) {
      this.#assertOpen();
      if (!sessionId || !meetingId || !recordingId) throw new TypeError('Live ASR session identifiers are required.');
      if (this.sessions.has(sessionId)) throw new Error('Live ASR session has already started.');
      this.sessions.set(sessionId, 'running');
      this.worker.postMessage({ type: 'stream-start', sessionId, meetingId, recordingId, baseOffsetMs, ...(resumeAtMs === undefined ? {} : { resumeAtMs }), ...(coverageGap ? { coverageGap: true } : {}) });
    }

    pushAudio({ sessionId, samples, sampleRate = 16000, elapsedMs }) {
      this.#assertOpen();
      if (this.sessions.get(sessionId) !== 'running') return false;
      if (!(samples instanceof Float32Array)) throw new TypeError('Live ASR audio must be Float32 PCM.');
      this.worker.postMessage({ type: 'stream-audio', sessionId, samples, sampleRate, elapsedMs }, [samples.buffer]);
      return true;
    }

    acknowledgeWindow({ sessionId, windowId, success }) {
      this.#assertOpen();
      if (!this.sessions.has(sessionId)) return false;
      this.worker.postMessage({ type: 'stream-window-ack', sessionId, windowId, success: Boolean(success) });
      return true;
    }

    stop(sessionId) {
      this.#assertOpen();
      const status = this.sessions.get(sessionId);
      if (!status || status === 'stopping') return false;
      this.sessions.set(sessionId, 'stopping');
      this.worker.postMessage({ type: 'stream-stop', sessionId });
      return true;
    }

    cancel(sessionId) {
      this.#assertOpen();
      const status = this.sessions.get(sessionId);
      if (!status || status === 'cancelling') return false;
      this.sessions.set(sessionId, 'cancelling');
      this.worker.postMessage({ type: 'stream-cancel', sessionId });
      return true;
    }

    resumePending() {
      this.#assertOpen();
      this.worker.postMessage({ type: 'stream-resume' });
    }

    close() {
      if (this.closed) return;
      this.closed = true;
      this.sessions.clear();
    }

    #assertOpen() {
      if (this.closed) throw new Error('Live ASR provider is closed.');
    }
  }

  const api = Object.freeze({
    contract: Object.freeze(['start', 'pushAudio', 'acknowledgeWindow', 'stop', 'cancel', 'resumePending', 'close']),
    nativeLiveCapability: NATIVE_LIVE_UNAVAILABLE,
    createWorkerProvider(worker) { return new WorkerLiveAsrProvider(worker); },
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (globalScope) globalScope.FlowmeetLiveAsr = api;
})(typeof window !== 'undefined' ? window : globalThis);
