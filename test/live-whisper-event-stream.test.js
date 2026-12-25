const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createLiveEventSubscriber } = require('../lib/live-whisper-event-stream');

function blockedResponse() {
  const response = new EventEmitter();
  response.destroyed = false; response.writableEnded = false; response.lines = [];
  response.write = (line) => { response.lines.push(String(line)); return response.lines.length !== 1; };
  response.end = () => { response.writableEnded = true; response.emit('close'); };
  return response;
}

function session() {
  return { history:[], terminal:false, meetingId:'meeting-one', recordingId:'recording-one', events:new EventEmitter() };
}

test('terminal completion waits until a backpressured final transcript event is drained', () => {
  const source = session(), response = blockedResponse();
  createLiveEventSubscriber(source, response);
  source.events.emit('event', { type:'partial', text:'前一句' });
  source.events.emit('event', { type:'final', timestampMs:1200, text:'最後一句' });
  source.events.emit('terminal', { type:'complete' });
  assert.equal(response.writableEnded, false);
  response.emit('drain');
  assert.equal(response.writableEnded, true);
  assert.match(response.lines[1], /最後一句/);
  assert.equal(source.events.listenerCount('event'), 0);
  assert.equal(source.events.listenerCount('terminal'), 0);
});

test('event stream reports bounded overflow after pending events drain', () => {
  const source = session(), response = blockedResponse();
  createLiveEventSubscriber(source, response, { maxQueueCount:1, maxQueueBytes:10000 });
  source.events.emit('event', { type:'partial', text:'one' });
  source.events.emit('event', { type:'final', timestampMs:1, text:'two' });
  source.events.emit('event', { type:'final', timestampMs:2, text:'three' });
  source.events.emit('terminal', { type:'complete' });
  assert.equal(response.writableEnded, false);
  response.emit('drain');
  assert.equal(response.writableEnded, true);
  assert.match(response.lines.at(-1), /event_stream_overflow/);
});
