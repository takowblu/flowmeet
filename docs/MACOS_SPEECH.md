# macOS speech integration

Issue #18 defines a capability contract before any native recognizer is shipped.

GET /api/speech/capabilities reports host platform, CPU architecture and OS version. It currently reports both speechAnalyzer and whisperNative as unavailable with native_bridge_unavailable, returns no supported locales and sets offlineRecognition to false. This is deliberate. Platform detection alone cannot prove that a native bridge, model assets, permission or offline locale is available.

## Planned adapter contract

A future local adapter should expose engine identifiers, runtime availability, locale support, offline/online behavior and a reason when unavailable. Meeting transcription requests should identify recordingId, engine preference, locale and post-meeting mode. Results must retain the existing timestampMs, speaker and text fields and add an engine-specific transcriptionSource plus recordingId. The existing segment API remains the persistence boundary.

The first integration should target post-meeting transcription. Live capture needs a separately designed streaming contract for audio frames, finalized segments, cancellation and back pressure.

## Safety requirements

- Detect OS, architecture, authorization and locale/model availability at runtime.
- Never label recognition as offline unless the selected engine confirms it.
- Do not silently send audio to a network service when offline recognition is unavailable.
- Keep any helper on loopback, validate Host and Origin, require a per-install token, cap request size and support cancellation.
- Preserve recording chunks and exports if transcription fails.

## Validation

Compare the native adapter with the current browser Whisper path using the same authorized, de-identified audio. Report hardware, macOS build, locale, model version, character error rate, terminology accuracy, real-time factor and energy proxies. Apple Silicon results require Apple Silicon hardware. A host platform probe is not evidence of engine availability or transcription quality.
