function macSpeechCapabilities(host = process) {
  const isMac = host.platform === 'darwin';
  return {
    platform: isMac ? 'macOS' : 'unsupported',
    architecture: host.arch || 'unknown',
    osVersion: isMac ? host.release || 'unknown' : null,
    engines: {
      speechAnalyzer: { available: false, reason: 'native_bridge_unavailable' },
      whisperNative: { available: false, reason: 'native_bridge_unavailable' },
    },
    supportedLocales: [],
    offlineRecognition: false,
  };
}
module.exports = { macSpeechCapabilities };
