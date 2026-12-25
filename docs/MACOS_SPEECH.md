# macOS speech integration

Issue #18 defines the host capability contract. Flowmeet keeps browser Whisper as the default post-meeting transcription path and exposes an optional local whisper.cpp action when configured.

`GET /api/speech/capabilities` reports host platform, CPU architecture and OS version. `speechAnalyzer` remains unavailable because there is no native bridge. `whisperNative` is available only when `FLOWMEET_WHISPER_CLI` and `FLOWMEET_WHISPER_MODEL` point to existing files. The adapter is local-only and reports the `auto` locale. Platform detection alone cannot prove that a model understands a locale or that recognition quality is suitable.

The local Node service accepts a meeting and recording ID, resolves the audio path from its own database, and invokes whisper.cpp without a shell. The adapter uses a temporary output directory, applies a configurable timeout, and returns timestamped segments. If either CLI or model file is absent, capabilities report `engine_or_model_missing`. Flowmeet does not bundle whisper.cpp or model weights.

Build or install whisper.cpp separately for the host architecture. `FLOWMEET_WHISPER_BACKEND` accepts `auto`, `cpu`, or `metal`. `auto` (the default) leaves backend selection to the installed whisper.cpp build. `cpu` adds `-ng`. `metal` leaves GPU inference enabled. On Intel macOS, the Metal child process gets `GGML_METAL_SHARED_BUFFERS_ENABLE=1` by default; an explicit environment value is preserved. No Apple Neural Engine acceleration is claimed. Performance and model compatibility must be measured on each architecture.

## Current limits

One exploratory run on a 2017 Intel MacBookPro14,3 used 12 short CC0 Taiwan Mandarin clips. CPU took 23.75 seconds total and Metal took 39.09 seconds total; each clip launched a fresh CLI process. This is not a long-meeting benchmark or an energy measurement. The Metal result applies to one Intel Radeon Pro 560. Apple Silicon remains untested. See [the Intel benchmark report](speech-benchmark-intel-mbp14-3.md) and [raw results](speech-benchmark-intel-results.json).

Project vocabulary is passed to whisper.cpp as a bounded soft prompt. Whisper does not guarantee spelling, and the browser Web Whisper path does not accept a prompt through the pinned Transformers.js API. A same-sample prompt experiment is documented with its leakage caveat in the benchmark report.

## Safety requirements

- Detect OS, architecture, authorization and locale/model availability at runtime.
- Never label recognition as offline unless the selected engine confirms it.
- Do not silently send audio to a network service when offline recognition is unavailable.
- Keep any helper on loopback, validate Host and Origin, require a per-install token, cap request size and support cancellation.
- Preserve recording chunks and exports if transcription fails.

The local API only accepts IDs for recordings owned by the requested meeting. It does not accept arbitrary filesystem paths. Live capture continues to use the existing browser path.

## Validation

Compare the native adapter with the current browser Whisper path using the same authorized, de-identified audio. Report hardware, macOS build, locale, model version, character error rate, terminology accuracy, real-time factor and energy proxies. Apple Silicon results require Apple Silicon hardware. The #21 validation issue remains open for representative meeting audio, Apple Silicon, energy readings and failure cases.
