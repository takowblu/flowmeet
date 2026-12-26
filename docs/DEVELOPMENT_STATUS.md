# Current development and deployment status

Status snapshot: 2026-12-26. This page describes what is running now and separates it from experiments, CI results, and unfinished work.

## Public web deployment

- Entry point: <https://takowblu.github.io/flowmeet/current.html>
- Source: `develop` at `78463a0d020c369d252247cd1c176104457cc4a9`.
- Pages deployment: `gh-pages` at `376f85d41e40a70f1b1daa64f7487a46106df185`.
- Pages runs the browser edition. The browser worker loads `onnx-community/whisper-large-v3-turbo` with q4 quantization (about 760 MB on first use), tries WebGPU, and falls back to WASM. It does not use the Mac helper or Apple SpeechAnalyzer.
- Browser live transcription uses 12-second windows with 3 seconds of overlap (a 9-second hop). Its separate file-transcription worker uses 30-second model chunks with 5-second stride. These are browser settings and do not control the native helper.
- Pages data is stored in IndexedDB in the current browser profile. Another computer or browser profile gets separate data; there is no cross-device sync.
- Pages cannot call the loopback-only Mac companion. The companion enforces local Host/Origin and session-token checks.

## Mac local speech

- The local companion/server can run a persistent `whisper.cpp` helper when configured with a local helper and GGML model. The checked-in package model is `ggml-base-q5_1.bin` (about 60 MB), offered as an explicit first-run download; audio to the helper is mono 16 kHz Float32.
- This helper is a local Whisper engine. It is not Apple's Speech framework and does not remove the need for a Whisper model.
- On the native live path, the helper starts decoding after 10 seconds, reruns after each additional 3 seconds, and retains up to 30 seconds of audio. The public Pages path does not use these settings.
- Apple SpeechAnalyzer has no integrated bridge/provider in the product. Its API requires macOS 26 or later. Issue #44 is a capability spike; it is not a delivered backend.
- Product direction: each Mac's companion serves its own local UI and local audio/ASR. Pages remains the separate browser edition. Do not add wildcard CORS or silently switch Pages to a remote Mac helper.

## Evidence and limits

| Evidence | Result | What it establishes |
| --- | --- | --- |
| [Physical Intel five-run report](speech-benchmark-intel-physical-2026-12-26.md) | MacBookPro14,3, macOS 13.7.6; 12 CC0 zh-TW read-speech clips; q5_1; CPU/Metal 60/60 each; CER 41.98% both; median corpus wall time 25.90 s CPU and 55.65 s Metal | Physical Intel smoke and resource measurements, not meeting accuracy or prompt benefit. |
| [Hosted Intel/arm64 rerun](speech-benchmark-hosted-intel-arm64-2026-12-26.md) | Intel and virtual arm64 CI runners | Build/CI evidence only; virtual arm64 is not a physical M-series Mac. |
| [ASCEND prompt proxy](speech-benchmark-ascend-prompt-proxy-2026-12-26.md) | Conversational code-switching proxy; the frozen terms had no test-reference hits | Does not validate meeting-domain terminology lift. |

No authorized, de-identified bilingual meeting corpus with meeting-disjoint held-out references is available. Product accuracy and glossary benefit remain unverified. No battery, power, or watt-hour measurements are collected.

## Delivery gates

- **#20 terminology and rerun:** term plumbing, evaluator, and review-candidate flow exist. Whisper prompt improvement is not established; Pages browser Whisper does not apply the project prompt.
- **#21 hardware:** physical Intel smoke is recorded. Physical M-series testing is pending. The user confirmed an M3 is available, but the exact model, macOS build, and test slot are not recorded.
- **#44 Apple SpeechAnalyzer:** spike/runbook only; no app integration. M3/macOS 26+ capability, locale assets, offline operation, accuracy, and attributable CPU/GPU metrics still need physical validation.
- **#46 evaluation corpus:** blocked on an authorized bilingual meeting corpus and reviewed references.
- **#50 distribution:** the manual signed/notarized release workflow exists, but the `macos-release` GitHub environment currently has zero signing/notary secrets. No signed/notarized public Mac installer is available.

The public Pages URL is usable as the browser edition. It is not the Mac-native STT delivery. The Intel local Whisper helper, M3 SpeechAnalyzer spike, and signed companion are separate states and must not be presented as one completed feature.
