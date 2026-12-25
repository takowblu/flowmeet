const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function createWhisperNativeAdapter({
  cliPath = process.env.FLOWMEET_WHISPER_CLI || '',
  modelPath = process.env.FLOWMEET_WHISPER_MODEL || '',
  backend: requestedBackend = process.env.FLOWMEET_WHISPER_BACKEND || 'auto',
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  timeoutMs = 30 * 60 * 1000,
} = {}) {
  const backend = ['auto', 'cpu', 'metal'].includes(requestedBackend) ? requestedBackend : 'auto';
  function selectedBackend() {
    if (backend === 'cpu') return 'cpu';
    if (backend === 'metal') return 'metal';
    return 'default';
  }
  function capabilities() {
    const available = !!cliPath && !!modelPath && fs.existsSync(cliPath) && fs.statSync(cliPath).isFile()
      && fs.existsSync(modelPath) && fs.statSync(modelPath).isFile();
    return { available, offline: available, reason: available ? null : 'engine_or_model_missing' };
  }
  function buildPrompt(value) {
    const terms = Array.isArray(value) ? value : [];
    const normalized = [];
    const seen = new Set();
    let length = 0;
    for (const value of terms) {
      if (typeof value !== 'string') continue;
      const term = value.trim().slice(0, 120);
      const key = term.toLocaleLowerCase();
      if (!term || seen.has(key)) continue;
      const nextLength = length + (normalized.length ? 2 : 0) + term.length;
      if (normalized.length >= 40 || nextLength > 1000) break;
      seen.add(key);
      normalized.push(term);
      length = nextLength;
    }
    return normalized.join(', ');
  }
  async function transcribeFile(audioPath, { language = 'auto', prompt = [] } = {}) {
    if (!capabilities().available) { const error = new Error('Native Whisper CLI and model are not installed.'); error.code = 'engine_unavailable'; throw error; }
    if (!path.isAbsolute(audioPath) || !fs.existsSync(audioPath) || !fs.statSync(audioPath).isFile()) { const error = new Error('Audio file is unavailable.'); error.code = 'audio_unavailable'; throw error; }
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-whisper-'));
    const outputPrefix = path.join(outputDir, 'transcript');
    try {
      const initialPrompt = buildPrompt(prompt);
      const run = activeBackend => new Promise((resolve, reject) => {
        const args = ['-m', modelPath, '-f', audioPath, '-l', language, '-oj', '-of', outputPrefix, '-nt'];
        const childEnv = { ...env };
        if (activeBackend === 'cpu') args.push('-ng');
        if (activeBackend !== 'cpu' && platform === 'darwin' && arch === 'x64') {
          childEnv.GGML_METAL_SHARED_BUFFERS_ENABLE ||= '1';
        }
        if (initialPrompt) args.push('--prompt', initialPrompt);
        const child = spawn(cliPath, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'], env: childEnv });
        let stderr = '';
        const timer = setTimeout(() => { child.kill('SIGTERM'); const e = new Error('Native Whisper timed out.'); e.code = 'engine_timeout'; reject(e); }, timeoutMs);
        child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
        child.once('error', error => { clearTimeout(timer); error.code = 'engine_start_failed'; reject(error); });
        child.once('close', (code, signal) => { clearTimeout(timer); if (code === 0) resolve(); else { const e = new Error('Native Whisper exited with status ' + code + (signal ? ' (' + signal + ')' : '') + '.'); e.code = 'engine_failed'; e.detail = stderr; e.signal = signal || null; reject(e); } });
      });
      let completedBackend = selectedBackend();
      try {
        await run(completedBackend);
      } catch (gpuError) {
        const gpuInitializationFailure = gpuError.code === 'engine_failed'
          && /GGML_ASSERT\(buffer\) failed[\s\S]*ggml_backend_buffer_is_host[\s\S]*whisper_model_load/.test(gpuError.detail || '');
        if (backend !== 'auto' || completedBackend !== 'default' || !gpuInitializationFailure) throw gpuError;
        const firstFailure = { code: gpuError.code, message: gpuError.message, detail: gpuError.detail, signal: gpuError.signal };
        try {
          await run('cpu');
          completedBackend = 'cpu-fallback';
        } catch (cpuError) {
          cpuError.gpuInitializationError = firstFailure;
          cpuError.message = 'Native Whisper GPU initialization failed: ' + gpuError.message + ' Local CPU retry also failed: ' + cpuError.message;
          throw cpuError;
        }
      }
      let payload;
      try { payload = JSON.parse(fs.readFileSync(outputPrefix + '.json', 'utf8')); }
      catch { const error = new Error('Native Whisper returned invalid JSON.'); error.code = 'invalid_engine_output'; throw error; }
      if (!Array.isArray(payload.transcription)) { const error = new Error('Native Whisper returned no transcription segments.'); error.code = 'invalid_engine_output'; throw error; }
      const segments = payload.transcription.map(segment => {
        const parse = value => {
          if (typeof value === 'number') return Math.round(value * 1000);
          if (typeof value !== 'string') return NaN;
          const match = value.match(/^(\d+):(\d{2}):(\d{2})[.,](\d{3})$/);
          return match ? ((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000 + Number(match[4])) : NaN;
        };
        const timestampMs = parse(segment.timestamps?.from), endMs = parse(segment.timestamps?.to);
        if (!Number.isFinite(timestampMs) || !Number.isFinite(endMs) || typeof segment.text !== 'string') { const error = new Error('Native Whisper returned malformed segment data.'); error.code = 'invalid_engine_output'; throw error; }
        return { timestampMs, endMs, text: segment.text.trim() };
      }).filter(segment => segment.text);
      return { backend: completedBackend, segments };
    } finally { fs.rmSync(outputDir, { recursive: true, force: true }); }
  }
  return { capabilities, transcribeFile, buildPrompt };
}
module.exports = { createWhisperNativeAdapter };
