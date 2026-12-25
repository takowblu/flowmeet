# macOS speech integration

Issue #18 defines a capability contract before any native recognizer is shipped.

GET /api/speech/capabilities reports host platform, CPU architecture and OS version. It currently reports both speechAnalyzer and whisperNative as unavailable with native_bridge_unavailable, returns no supported locales and sets offlineRecognition to false. This is deliberate. Platform detection alone cannot prove that a native bridge, model assets, permission or offline locale is available.

The local Node service now probes an optional whisper.cpp CLI installation. Set FLOWMEET_WHISPER_CLI to an installed whisper-cli executable and FLOWMEET_WHISPER_MODEL to a compatible local ggml model file. The adapter invokes the executable without a shell, uses a temporary output directory, applies a configurable timeout, and returns timestamped text segments. If either file is absent, capabilities report engine_or_model_missing. This is an opt-in development adapter. Flowmeet does not bundle whisper.cpp or model weights, and the current UI does not yet dispatch meeting transcription through this adapter.

Build or install whisper.cpp separately for the host architecture. The same CLI contract supports Intel and Apple Silicon builds, but performance and model compatibility must be measured on each architecture. No Apple Neural Engine acceleration is claimed. Configure FLOWMEET_WHISPER_CLI and FLOWMEET_WHISPER_MODEL in the local process environment before starting the server. Do not put large model weights in the repository.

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
