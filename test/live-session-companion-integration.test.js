const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNativeProvider } = require('../public/live-asr-provider');

const projectRoot = path.resolve(__dirname, '..');

test('native live routes compose companion auth, live token auth, and the assigned loopback port', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-live-companion-'));
  const launchToken = 'd'.repeat(64);
  const helperScript = path.join(dataDir, 'fake-live-helper.js');
  const helperPath = path.join(dataDir, 'fake-live-helper');
  const modelPath = path.join(dataDir, 'fake-model.bin');
  const protocolPath = path.join(projectRoot, 'lib', 'live-whisper-protocol.js');
  fs.writeFileSync(modelPath, 'synthetic model placeholder');
  fs.writeFileSync(helperScript, `
const { decodeFrames } = require(${JSON.stringify(protocolPath)});
function eventFrame(type, payload = {}) {
  const codes = { ready: 128, partial: 129, final: 130, complete: 131, error: 132, cancelled: 133 };
  const body = Buffer.from(JSON.stringify(payload));
  const header = Buffer.alloc(5);
  header[0] = codes[type];
  header.writeUInt32LE(body.length, 1);
  return Buffer.concat([header, body]);
}
if (process.argv.includes('--protocol-version')) {
  process.stdout.write('flowmeet-whisper-framed-v1\\n');
  process.exit(0);
}
let remainder = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  const decoded = decodeFrames(chunk, remainder);
  remainder = decoded.remainder;
  for (const frame of decoded.frames) {
    if (frame.type === 'start') process.stdout.write(eventFrame('ready'));
    else if (frame.type === 'audio') process.stdout.write(eventFrame('final', {
      timestampMs: frame.elapsedMs, endMs: frame.elapsedMs + 250, text: 'synthetic local transcript',
    }));
    else if (frame.type === 'stop') {
      process.stdout.write(eventFrame('complete'));
      setTimeout(() => process.exit(0), 10);
    } else if (frame.type === 'cancel') {
      process.stdout.write(eventFrame('cancelled'));
      setTimeout(() => process.exit(0), 10);
    }
  }
});
`);
  fs.writeFileSync(helperPath, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(helperScript)} "$@"\n`);
  fs.chmodSync(helperPath, 0o755);
  const child = spawn(process.execPath, ['server.js'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      PORT: '0',
      MEETROOM_DATA_DIR: dataDir,
      FLOWMEET_LOCAL_TOKEN: launchToken,
      FLOWMEET_WHISPER_LIVE_HELPER: helperPath,
      FLOWMEET_WHISPER_MODEL: modelPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    let output = '';
    let errorOutput = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { errorOutput += chunk; });
    const readyLine = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not report readiness: ${output}`)), 10_000);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`server exited before readiness (code=${code}, signal=${signal}): ${output}${errorOutput}`));
      });
      child.stdout.on('data', (chunk) => {
        output += chunk;
        const line = output.split(/\r?\n/).find((value) => value.startsWith('Meetroom ready at '));
        if (line) { clearTimeout(timer); resolve(line); }
      });
    });
    const url = new URL(readyLine.slice('Meetroom ready at '.length));
    const originHeaders = { origin: url.origin };

    const unauthorized = await fetch(`${url.origin}/api/live/token`, { headers: originHeaders });
    assert.equal(unauthorized.status, 401);

    const exchanged = await fetch(`${url.origin}/__local/session`, {
      method: 'POST',
      headers: { ...originHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ token: launchToken }),
    });
    assert.equal(exchanged.status, 200);
    const { sessionToken } = await exchanged.json();
    const companionHeaders = { ...originHeaders, authorization: `Bearer ${sessionToken}` };

    const bootstrap = await (await fetch(`${url.origin}/api/bootstrap`, { headers: companionHeaders })).json();
    const created = await fetch(`${url.origin}/api/meetings`, {
      method: 'POST',
      headers: { ...companionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: bootstrap.projects[0].id, title: 'Native live auth integration' }),
    });
    assert.equal(created.status, 201);
    const { meeting } = await created.json();
    const activated = await fetch(`${url.origin}/api/meetings/${meeting.id}`, {
      method: 'PATCH',
      headers: { ...companionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'live' }),
    });
    assert.equal(activated.status, 200);

    const messages = [], requests = [];
    const fetchImpl = (input, options = {}) => {
      const requestUrl = new URL(input, url.origin);
      const headers = { ...(options.headers || {}), origin: url.origin };
      requests.push({ url: requestUrl.pathname, headers });
      return fetch(requestUrl, { ...options, headers });
    };
    const provider = await createNativeProvider({
      fetchImpl,
      sessionStorage: { getItem: (key) => key === 'flowmeet.localSessionToken' ? sessionToken : null },
      onMessage: (message) => messages.push(message),
    });
    try {
      await provider.start({
        sessionId: 'port-zero-session', meetingId: meeting.id, recordingId: 'port-zero-recording',
        baseOffsetMs: 7500, terms: ['Flowmeet'],
      });
      const tokenRequest = requests.find((request) => request.url === '/api/live/token');
      assert.equal(tokenRequest.headers.authorization, `Bearer ${sessionToken}`);
      assert.equal(tokenRequest.headers['x-flowmeet-live-token'], undefined);

      provider.pushAudio({ sessionId: 'port-zero-session', samples: new Float32Array([0.25, -0.125]), elapsedMs: 8000 });
      const waitForMessage = async (predicate) => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const result = messages.find(predicate);
          if (result) return result;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error('Timed out waiting for the synthetic native live event.');
      };
      const segment = await waitForMessage((message) => message.type === 'stream-segment');
      assert.equal(segment.segment.text, 'synthetic local transcript');
      assert.equal(segment.segment.timestampMs, 8000);
      assert.equal(segment.meetingId, meeting.id);
      assert.equal(segment.recordingId, 'port-zero-recording');

      const liveRequests = requests.filter((request) => request.url.startsWith('/api/live/sessions/'));
      assert.ok(liveRequests.length >= 2, 'session, event and audio requests reached the server');
      for (const request of liveRequests) {
        assert.equal(request.headers.authorization, `Bearer ${sessionToken}`);
        assert.match(request.headers['x-flowmeet-live-token'], /^[a-f0-9]{64}$/);
      }

      assert.equal(await provider.stop('port-zero-session'), true, JSON.stringify(messages));
      await waitForMessage((message) => message.type === 'stream-complete');
      await provider.start({
        sessionId: 'port-zero-cancel-session', meetingId: meeting.id,
        recordingId: 'port-zero-recording', baseOffsetMs: 0,
      });
      assert.equal(await provider.cancel('port-zero-cancel-session'), true);
      const cancelRequest = requests.find((request) => request.url.endsWith('/port-zero-cancel-session/cancel'));
      assert.ok(cancelRequest, 'cancel route reached the server');
      assert.equal(cancelRequest.headers.authorization, `Bearer ${sessionToken}`);
      assert.match(cancelRequest.headers['x-flowmeet-live-token'], /^[a-f0-9]{64}$/);
    } finally {
      provider.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
