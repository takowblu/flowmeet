const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function createWhisperNativeAdapter({
  cliPath = process.env.FLOWMEET_WHISPER_CLI || '',
  modelPath = process.env.FLOWMEET_WHISPER_MODEL || '',
  timeoutMs = 30 * 60 * 1000,
} = {}) {
  function capabilities() {
    const available = !!cliPath && !!modelPath && fs.existsSync(cliPath) && fs.statSync(cliPath).isFile()
      && fs.existsSync(modelPath) && fs.statSync(modelPath).isFile();
    return { available, offline: available, reason: available ? null : 'engine_or_model_missing' };
  }
  async function transcribeFile(audioPath, { language = 'auto' } = {}) {
    if (!capabilities().available) { const error = new Error('Native Whisper CLI and model are not installed.'); error.code = 'engine_unavailable'; throw error; }
    if (!path.isAbsolute(audioPath) || !fs.existsSync(audioPath) || !fs.statSync(audioPath).isFile()) { const error = new Error('Audio file is unavailable.'); error.code = 'audio_unavailable'; throw error; }
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmeet-whisper-'));
    const outputPrefix = path.join(outputDir, 'transcript');
    try {
      await new Promise((resolve, reject) => {
        const child = spawn(cliPath, ['-m', modelPath, '-f', audioPath, '-l', language, '-oj', '-of', outputPrefix, '-nt'], { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        const timer = setTimeout(() => { child.kill('SIGTERM'); const e = new Error('Native Whisper timed out.'); e.code = 'engine_timeout'; reject(e); }, timeoutMs);
        child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
        child.once('error', error => { clearTimeout(timer); error.code = 'engine_start_failed'; reject(error); });
        child.once('close', code => { clearTimeout(timer); if (code === 0) resolve(); else { const e = new Error('Native Whisper exited with status ' + code + '.'); e.code = 'engine_failed'; e.detail = stderr; reject(e); } });
      });
      let payload;
      try { payload = JSON.parse(fs.readFileSync(outputPrefix + '.json', 'utf8')); }
      catch { const error = new Error('Native Whisper returned invalid JSON.'); error.code = 'invalid_engine_output'; throw error; }
      if (!Array.isArray(payload.transcription)) { const error = new Error('Native Whisper returned no transcription segments.'); error.code = 'invalid_engine_output'; throw error; }
      return payload.transcription.map(segment => {
        const parse = value => {
          if (typeof value === 'number') return Math.round(value * 1000);
          if (typeof value !== 'string') return NaN;
          const match = value.match(/^(\d+):(\d{2}):(\d{2})\.(\d{3})$/);
          return match ? ((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000 + Number(match[4])) : NaN;
        };
        const timestampMs = parse(segment.timestamps?.from), endMs = parse(segment.timestamps?.to);
        if (!Number.isFinite(timestampMs) || !Number.isFinite(endMs) || typeof segment.text !== 'string') { const error = new Error('Native Whisper returned malformed segment data.'); error.code = 'invalid_engine_output'; throw error; }
        return { timestampMs, endMs, text: segment.text.trim() };
      }).filter(segment => segment.text);
    } finally { fs.rmSync(outputDir, { recursive: true, force: true }); }
  }
  return { capabilities, transcribeFile };
}
module.exports = { createWhisperNativeAdapter };
