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

  class NativeLiveAsrProvider {
    constructor(token, { fetchImpl = fetch, onMessage = () => {}, companionToken = '' } = {}) {
      this.token = token;
      this.fetch = fetchImpl;
      this.onMessage = onMessage;
      this.companionToken = companionToken;
      this.isNative = true;
      this.sessions = new Map();
      this.closed = false;
    }

    async start({ sessionId, meetingId, recordingId, baseOffsetMs = 0, resumeAtMs, terms = [] }) {
      this.#assertOpen();
      if (!sessionId || !meetingId || !recordingId) throw new TypeError('Live ASR session identifiers are required.');
      if (this.sessions.has(sessionId)) throw new Error('Live ASR session has already started.');
      const base = Number.isSafeInteger(resumeAtMs) ? resumeAtMs : baseOffsetMs;
      const response = await this.#request('/api/live/sessions', { method: 'POST', headers: { 'content-type':'application/json' }, body: JSON.stringify({ sessionId, meetingId, recordingId, baseOffsetMs: base, terms }) });
      if (!response.ok) throw await this.#error(response, 'Native live speech could not start.');
      const result = await response.json();
      const session = { sessionId, meetingId, recordingId, baseOffsetMs: base, queue: [], queuedBytes: 0, maxQueueBytes: result.maxAudioQueueBytes || 262144, pumping: false, status: 'running', controller: new AbortController(), streamController: new AbortController() };
      this.sessions.set(sessionId, session);
      session.eventsPromise = this.#readEvents(session);
      return true;
    }

    pushAudio({ sessionId, samples, elapsedMs }) {
      this.#assertOpen();
      const session = this.sessions.get(sessionId);
      if (!session || session.status !== 'running') return false;
      if (!(samples instanceof Float32Array) || !samples.length || samples.length > 16000) throw new TypeError('Live ASR audio must be at most one second of Float32 PCM.');
      const bytes = new Uint8Array(samples.length * 4);
      const view = new DataView(bytes.buffer);
      for (let i = 0; i < samples.length; i++) view.setFloat32(i * 4, samples[i], true);
      if (session.queuedBytes + bytes.byteLength > session.maxQueueBytes) {
        this.#emitError(session, 'live_queue_overflow', 'Native recognition input queue is full; recording continues.');
        void this.cancel(sessionId);
        return false;
      }
      session.queuedBytes += bytes.byteLength;
      session.queue.push({ bytes, elapsedMs: Math.max(0, Math.round(elapsedMs - session.baseOffsetMs)) });
      this.#pump(session);
      return true;
    }

    #pump(session) {
      if (session.pumping || !session.queue.length || !['running','draining'].includes(session.status)) return;
      session.pumping = true;
      const item = session.queue.shift();
      session.drain = this.#request(`/api/live/sessions/${encodeURIComponent(session.sessionId)}/audio`, {
        method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-flowmeet-elapsed-ms': String(item.elapsedMs) }, body: item.bytes, signal: session.controller.signal,
      }).then(async (response) => {
        if (!response.ok) throw await this.#error(response, 'Native live speech could not accept audio.');
      }).catch((error) => {
        if (['running','draining'].includes(session.status)) {
          this.#emitError(session, error.code || 'live_audio_failed', error.message || 'Native live speech could not accept audio.');
          void this.cancel(session.sessionId);
        }
      }).finally(() => {
        session.queuedBytes = Math.max(0, session.queuedBytes - item.bytes.byteLength);
        session.pumping = false;
        this.#pump(session);
        if (session.status === 'draining' && !session.queue.length && !session.pumping) {
          const resolveDrained = session.resolveDrained;
          session.resolveDrained = null;
          resolveDrained?.();
        }
      });
    }

    async stop(sessionId) {
      const session = this.sessions.get(sessionId);
      if (!session || session.status !== 'running') return false;
      session.status = 'draining';
      if (session.queue.length || session.pumping) await new Promise((resolve) => { session.resolveDrained = resolve; this.#pump(session); });
      if (session.status !== 'draining') return false;
      session.status = 'stopping';
      const response = await this.#request(`/api/live/sessions/${encodeURIComponent(sessionId)}/stop`, { method: 'POST' });
      if (!response.ok) throw await this.#error(response, 'Native live speech did not finish.');
      await response.json();
      // The event stream may deliver the helper's complete event before the HTTP
      // stop response finishes. That is still a successful stop, not a race loss.
      if (session.status === 'complete') return true;
      if (session.status !== 'stopping') return false;
      session.status = 'complete';
      return true;
    }

    async cancel(sessionId) {
      const session = this.sessions.get(sessionId);
      if (!session || ['cancelling', 'cancelled', 'complete'].includes(session.status)) return false;
      session.status = 'cancelling';
      session.queue.length = 0;
      session.queuedBytes = 0;
      session.resolveDrained?.();
      session.resolveDrained = null;
      session.controller.abort();
      session.streamController.abort();
      try { await this.#request(`/api/live/sessions/${encodeURIComponent(sessionId)}/cancel`, { method: 'POST' }); } catch {}
      session.status = 'cancelled';
      return true;
    }

    acknowledgeWindow() { return false; }
    resumePending() {}
    close() { if (this.closed) return; this.closed = true; for (const id of this.sessions.keys()) void this.cancel(id); this.sessions.clear(); }

    async #readEvents(session) {
      try {
        const response = await this.#request(`/api/live/sessions/${encodeURIComponent(session.sessionId)}/events`, { method: 'POST', signal: session.streamController.signal });
        if (!response.ok || !response.body) throw await this.#error(response, 'Native live speech event stream failed.');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffered = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffered += decoder.decode(value, { stream: true });
          let boundary;
          while ((boundary = buffered.indexOf('\n\n')) >= 0) {
            const block = buffered.slice(0, boundary); buffered = buffered.slice(boundary + 2);
            const line = block.split(/\r?\n/).find((item) => item.startsWith('data:'));
            if (!line) continue;
            let event; try { event = JSON.parse(line.slice(5)); } catch { continue; }
            this.#dispatch(session, event);
          }
        }
        if (['running','draining','stopping'].includes(session.status)) {
          session.status = 'error';
          this.#emitError(session, 'live_event_stream_closed', 'Native live speech event stream closed unexpectedly.');
        }
      } catch (error) {
        if (error.name !== 'AbortError' && ['running','draining','stopping'].includes(session.status)) {
          session.status = 'error';
          this.#emitError(session, error.code || 'live_event_stream_failed', error.message || 'Native live speech event stream failed.');
          void this.cancel(session.sessionId);
        }
      }
    }

    #dispatch(session, event) {
      const base = session.baseOffsetMs;
      if (event.type === 'ready') this.#notify({ type: 'stream-progress', sessionId: session.sessionId, meetingId: session.meetingId, recordingId: session.recordingId });
      else if (event.type === 'partial') this.#notify({ type: 'stream-partial', sessionId: session.sessionId, meetingId: session.meetingId, recordingId: session.recordingId, text: event.text, lagMs: 0 });
      else if (event.type === 'final') this.#notify({ type: 'stream-segment', sessionId: session.sessionId, meetingId: session.meetingId, recordingId: session.recordingId, segment: { timestampMs: base + Number(event.timestampMs || 0), endMs: base + Number(event.endMs || 0), speaker: '未標記', text: String(event.text || '') } });
      else if (event.type === 'complete') { session.status = 'complete'; this.#notify({ type: 'stream-complete', sessionId: session.sessionId, meetingId: session.meetingId, recordingId: session.recordingId, coverageGap: false }); }
      else if (event.type === 'error') {
        session.status = 'error';
        session.queue.length = 0;
        session.queuedBytes = 0;
        session.controller.abort();
        const resolveDrained = session.resolveDrained;
        session.resolveDrained = null;
        resolveDrained?.();
        this.#emitError(session, event.code || 'native_live_error', event.message || 'Native live speech failed.');
        void this.cancel(session.sessionId);
      }
      else if (event.type === 'cancelled') { session.status = 'cancelled'; }
    }

    #emitError(session, code, message) {
      this.#notify({ type: 'stream-error', sessionId: session.sessionId, meetingId: session.meetingId, recordingId: session.recordingId, code, message });
    }
    #notify(message) { this.onMessage({ ...message, native: true }); }

    #request(path, options = {}) {
      return this.fetch(path, { ...options, headers: {
        ...(options.headers || {}),
        ...(this.companionToken ? { authorization: `Bearer ${this.companionToken}` } : {}),
        'x-flowmeet-live-token': this.token,
      } });
    }
    async #error(response, fallback) {
      let payload = {}; try { payload = await response.json(); } catch {}
      const error = new Error(payload.error?.message || fallback); error.code = payload.error?.code || `http_${response.status}`; return error;
    }
    #assertOpen() { if (this.closed) throw new Error('Live ASR provider is closed.'); }
  }

  async function createNativeProvider(options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    let companionToken = '';
    try {
      const storage = options.sessionStorage || globalScope.sessionStorage;
      companionToken = storage?.getItem('flowmeet.localSessionToken') || '';
    } catch {}
    const companionHeaders = companionToken ? { authorization: `Bearer ${companionToken}` } : {};
    const response = await fetchImpl('/api/live/token', { cache: 'no-store', headers: companionHeaders });
    if (!response.ok) throw new Error('Native live speech session token is unavailable.');
    const { token } = await response.json();
    return new NativeLiveAsrProvider(token, { ...options, fetchImpl, companionToken });
  }

  async function createNativeOrWorkerProvider({ createNativeProvider: createNative, createWorkerProvider: createWorker, onNativeFailure } = {}) {
    if (typeof createNative !== 'function' || typeof createWorker !== 'function') throw new TypeError('Native and worker provider factories are required.');
    try { return await createNative(); }
    catch (error) { onNativeFailure?.(error); return createWorker(); }
  }

  const api = Object.freeze({
    contract: Object.freeze(['start', 'pushAudio', 'acknowledgeWindow', 'stop', 'cancel', 'resumePending', 'close']),
    nativeLiveCapability: NATIVE_LIVE_UNAVAILABLE,
    createWorkerProvider(worker) { return new WorkerLiveAsrProvider(worker); },
    createNativeProvider,
    createNativeOrWorkerProvider,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (globalScope) globalScope.FlowmeetLiveAsr = api;
})(typeof window !== 'undefined' ? window : globalThis);
