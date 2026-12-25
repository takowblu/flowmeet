# macOS speech integration

Issue #18 defines the host capability contract. Flowmeet keeps browser Whisper as the default post-meeting transcription path and exposes an optional local whisper.cpp action when configured.

`GET /api/speech/capabilities` reports host platform, CPU architecture and OS version. `speechAnalyzer` remains unavailable because there is no native bridge. `whisperNative` is available only when `FLOWMEET_WHISPER_CLI` and `FLOWMEET_WHISPER_MODEL` point to existing files. The adapter is local-only and reports the `auto` locale. Platform detection alone cannot prove that a model understands a locale or that recognition quality is suitable.

The local Node service accepts a meeting and recording ID, resolves the audio path from its own database, and invokes whisper.cpp without a shell. The adapter uses a temporary output directory, applies a configurable timeout, and returns timestamped segments. If either CLI or model file is absent, capabilities report `engine_or_model_missing`. Flowmeet does not bundle whisper.cpp or model weights.

Build or install whisper.cpp separately for the host architecture. `FLOWMEET_WHISPER_BACKEND` accepts `auto`, `cpu`, or `metal`. `auto` (the default) leaves backend selection to the installed whisper.cpp build. `cpu` adds `-ng`. `metal` leaves GPU inference enabled. On Intel macOS, the Metal child process gets `GGML_METAL_SHARED_BUFFERS_ENABLE=1` by default; an explicit environment value is preserved. No Apple Neural Engine acceleration is claimed. Performance and model compatibility must be measured on each architecture.

## Current limits

One exploratory run on a 2017 Intel MacBookPro14,3 used 12 short CC0 Taiwan Mandarin clips. CPU took 23.75 seconds total and Metal took 39.09 seconds total; each clip launched a fresh CLI process. This is not a long-meeting benchmark or an energy measurement. The Metal result applies to one Intel Radeon Pro 560. See [the Intel benchmark report](speech-benchmark-intel-mbp14-3.md) and [raw results](speech-benchmark-intel-results.json).

A paired Intel/arm64 live-helper run on GitHub-hosted macOS 15 VMs found lower median CPU wall time than Metal on both runners for this small CC0 read-speech sample. On the M1 VM, CPU/Metal median corpus wall times were 21.21/70.92 seconds; Metal GPU command-buffer time was 17.96 seconds, or 33.4% of helper inference wall time. On the Intel VM, CPU/Metal median corpus wall times were 34.65/106.15 seconds; Metal GPU command-buffer time was 19.36 seconds, or 20.1% of helper inference wall time. See the [paired hosted-VM benchmark report](speech-benchmark-paired-hosted-vms-2026-12-25.md) and [PR #40 Actions artifacts](https://github.com/takowblu/flowmeet/actions/runs/51758575472). These are virtual-runner results, not physical Mac or representative meeting results.

The updated benchmark records helper-process CPU user/system time and CPU capacity share, plus completed Metal command-buffer GPU time and its share of inference wall time when Metal timestamps are available. These are resource-use proxies; the GPU ratio describes this helper's Metal command buffers, not whole-device utilization. No watt-hour or battery-discharge reading is required or inferred.

Project vocabulary is passed to whisper.cpp as a bounded soft prompt. Whisper does not guarantee spelling, and the browser Web Whisper path does not accept a prompt through the pinned Transformers.js API. A same-sample prompt experiment is documented with its leakage caveat in the benchmark report.

## Safety requirements

- Detect OS, architecture, authorization and locale/model availability at runtime.
- Never label recognition as offline unless the selected engine confirms it.
- Do not silently send audio to a network service when offline recognition is unavailable.
- Keep any helper on loopback, validate Host and Origin, require a fresh one-time launch token exchanged for a per-launch browser session, cap request size and support cancellation.
- Preserve recording chunks and exports if transcription fails.

The local API only accepts IDs for recordings owned by the requested meeting. It does not accept arbitrary filesystem paths. Live capture continues to use the existing browser path.

## Persistent live helper build

`native/live-whisper` contains a framed-stdin/stdout helper linked to whisper.cpp 1.7.6 at immutable commit `a8d002cfd879315632a579e73f0148d06959de36`. Build it on macOS with Xcode Command Line Tools, CMake 3.20 or newer, and network access to fetch that source revision:

```sh
npm run build:live-whisper
```

The build does not download or include model weights. It produces `build/live-whisper/flowmeet-whisper-live`; the helper expects an existing local model path when launched. Apple Silicon and Intel builds use the host architecture and whisper.cpp's host defaults. A successful compile does not establish that Metal was selected, that inference is faster, or that power use is lower.

## Companion packaging modes

`scripts/package-macos-companion.sh` creates an architecture-specific app bundle on the current Mac. With no signing environment configured, it makes an ad-hoc signed development bundle and does not claim that the bundle is distributable. A distribution build requires both `FLOWMEET_CODESIGN_IDENTITY` (an installed Developer ID Application identity) and `FLOWMEET_NOTARY_PROFILE` (a notarytool keychain profile configured outside this repository). When both are present, the script signs with the hardened runtime and timestamp, submits a temporary archive to Apple's notary service, staples and validates the ticket, checks Gatekeeper assessment, then creates `Flowmeet-x64.zip` or `Flowmeet-arm64.zip` under the build directory. `FLOWMEET_COMPANION_ZIP_PATH` can set a different output path; existing app bundles and archives are never overwritten.

This package mode currently includes the Flowmeet app shell and pinned Node runtime only. It does not bundle the whisper.cpp live helper, `whisper-cli`, or model weights, and it does not install models on first launch. Those remain required work for a complete user-facing release; CI's development bundle and hosted architecture jobs are not physical-device acceptance. Do not report signing, notarization, model installation, or M-series acceptance as complete without the corresponding artifact and device evidence.

The helper process loads one model and then accepts bounded binary frames. Each frame starts with a one-byte type and a four-byte little-endian payload length. `start` (type 1) contains a one-byte UTF-8 locale length, locale bytes, a two-byte little-endian prompt length, and prompt bytes. `audio` (type 2) contains an eight-byte little-endian elapsed-millisecond value and up to 16,000 little-endian Float32 samples. `stop` (type 3) and `cancel` (type 4) have empty payloads. Its output uses event types 128–133 and UTF-8 JSON payloads for ready, partial, final, completion, cancellation, and errors. Input frames over the hard size cap fail closed. The current Node app does not launch this helper yet; native live capability remains unavailable until the authenticated same-origin session bridge and browser provider adapter are integrated and verified.

## Validation

Compare the native adapter with the current browser Whisper path using the same authorized, de-identified audio. Report hardware, macOS build, locale, model version, character error rate, held-out terminology precision/recall/F1, real-time factor, process CPU time and CPU utilization. When Metal is enabled, also report helper GPU command-buffer time and its share of helper wall time; this is a proxy for helper GPU use, not whole-device GPU utilization. Apple Silicon results require physical Apple Silicon hardware; hosted arm64 VM results do not prove user-device performance. A host platform probe is not evidence of engine availability or transcription quality. Issue #21 remains open for representative meeting audio, physical M-series behavior and failure cases.
