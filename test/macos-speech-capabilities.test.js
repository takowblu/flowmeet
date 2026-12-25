const { test } = require('node:test');
const assert = require('node:assert/strict');
const { macSpeechCapabilities } = require('../lib/macos-speech-capabilities');

test('reports host platform and architecture without claiming native engines are installed', () => {
  assert.deepEqual(macSpeechCapabilities({ platform:'darwin', arch:'arm64', release:'24.1.0' }), {
    platform:'macOS', architecture:'arm64', osVersion:'24.1.0',
    engines:{ speechAnalyzer:{available:false,reason:'native_bridge_unavailable'}, whisperNative:{available:false,reason:'native_bridge_unavailable'} },
    supportedLocales:[], offlineRecognition:false
  });
});

test('marks non-macOS hosts unsupported and never reports offline recognition', () => {
  const result = macSpeechCapabilities({ platform:'linux', arch:'x64', release:'6.1' });
  assert.equal(result.platform, 'unsupported');
  assert.equal(result.offlineRecognition, false);
  assert.deepEqual(result.supportedLocales, []);
});
