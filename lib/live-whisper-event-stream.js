const MAX_EVENT_QUEUE_COUNT = 128;
const MAX_EVENT_QUEUE_BYTES = 512 * 1024;

function createLiveEventSubscriber(session, response, { maxQueueCount = MAX_EVENT_QUEUE_COUNT, maxQueueBytes = MAX_EVENT_QUEUE_BYTES } = {}) {
  const pending = [];
  let pendingBytes = 0;
  let blocked = false;
  let overflow = false;
  let terminalPending = false;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    session.events.off('event', onEvent);
    session.events.off('terminal', onTerminal);
    response.off('drain', onDrain);
    response.off('close', cleanup);
    clearInterval(heartbeat);
  };

  const finishIfReady = () => {
    if (terminalPending && !blocked && !pending.length && !closed) { cleanup(); response.end(); }
  };

  const write = (event) => {
    if (closed || response.destroyed || response.writableEnded || overflow) return;
    const line = `data:${JSON.stringify({ ...event, meetingId:session.meetingId, recordingId:session.recordingId })}\n\n`;
    const bytes = Buffer.byteLength(line);
    if (blocked) {
      if (pending.length >= maxQueueCount || pendingBytes + bytes > maxQueueBytes) { overflow = true; return; }
      pending.push(line); pendingBytes += bytes; return;
    }
    if (!response.write(line)) blocked = true;
  };

  const onEvent = (event) => write(event);
  const onTerminal = (event) => {
    if (event.type === 'cancelled') write(event);
    terminalPending = true;
    finishIfReady();
  };
  const onDrain = () => {
    blocked = false;
    while (pending.length && !blocked && !closed) {
      const line = pending.shift(); pendingBytes -= Buffer.byteLength(line);
      if (!response.write(line)) blocked = true;
    }
    if (overflow && !blocked && !closed) {
      response.write(`data:${JSON.stringify({ type:'error', code:'event_stream_overflow', message:'Native live event consumer fell behind.' })}\n\n`);
      cleanup(); response.end(); return;
    }
    finishIfReady();
  };

  response.on('drain', onDrain);
  response.on('close', cleanup);
  const heartbeat = setInterval(() => {
    if (!closed && !blocked && !response.destroyed && !response.writableEnded && !response.write(': keep-alive\n\n')) blocked = true;
  }, 15000);
  heartbeat.unref?.();
  for (const event of session.history) write(event);
  if (session.terminal) { terminalPending = true; finishIfReady(); return cleanup; }
  session.events.on('event', onEvent);
  session.events.on('terminal', onTerminal);
  return cleanup;
}

module.exports = { createLiveEventSubscriber, MAX_EVENT_QUEUE_COUNT, MAX_EVENT_QUEUE_BYTES };
