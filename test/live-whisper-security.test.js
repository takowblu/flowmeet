const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isLoopbackHost, sameOriginRequest, hasSessionToken } = require('../lib/live-whisper-security');

test('loopback Host accepts only local names on the configured port', () => {
  assert.equal(isLoopbackHost('127.0.0.1:4173', 4173), true);
  assert.equal(isLoopbackHost('localhost:4173', 4173), true);
  assert.equal(isLoopbackHost('localhost.evil.test:4173', 4173), false);
  assert.equal(isLoopbackHost('127.0.0.1:4174', 4173), false);
  assert.equal(isLoopbackHost('example.com:4173', 4173), false);
});

test('live session requests require matching loopback Origin and Host', () => {
  assert.equal(sameOriginRequest({ headers: { host: 'localhost:4173', origin: 'http://localhost:4173' } }, 4173), true);
  assert.equal(sameOriginRequest({ headers: { host: 'localhost:4173', origin: 'http://127.0.0.1:4173' } }, 4173), false);
  assert.equal(sameOriginRequest({ headers: { host: 'localhost:4173' } }, 4173), false);
  assert.equal(sameOriginRequest({ headers: { host: 'localhost:4173', origin: 'https://localhost:4173' } }, 4173), false);
});

test('session token comparison rejects absent and incorrect tokens', () => {
  assert.equal(hasSessionToken('secret-token', 'secret-token'), true);
  assert.equal(hasSessionToken('secret-token', 'wrong'), false);
  assert.equal(hasSessionToken('secret-token', ''), false);
});
