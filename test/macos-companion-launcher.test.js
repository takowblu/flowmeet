const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
test('server reports its assigned loopback port when PORT=0', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-companion-port-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: projectRoot,
    env: { ...process.env, PORT: '0', MEETROOM_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    let output = '';
    child.stdout.setEncoding('utf8');
    const readyLine = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not report readiness: ${output}`)), 10_000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`server exited before readiness (code=${code}, signal=${signal}): ${output}`));
      });
      child.stdout.on('data', chunk => {
        output += chunk;
        const line = output.split(/\r?\n/).find(value => value.startsWith('Meetroom ready at '));
        if (line) { clearTimeout(timer); resolve(line); }
      });
    });

    const match = readyLine.match(/^Meetroom ready at (http:\/\/127\.0\.0\.1:\d+)$/);
    assert.ok(match, `unexpected readiness line: ${readyLine}`);
    const url = new URL(match[1]);
    assert.ok(Number(url.port) > 0, 'server should report the OS-assigned port, not zero');
    const response = await fetch(`${url.origin}/api/bootstrap`);
    assert.equal(response.status, 200);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
