# macOS speech integration

For the current public Pages behavior, companion status, and open delivery gates, see [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md). Pages uses browser Whisper; this file describes the optional same-machine Node service and whisper.cpp helper.

Issue #18 defines the host capability contract. Flowmeet keeps browser Whisper as the default post-meeting transcription path and exposes an optional local whisper.cpp action when configured.

`GET /api/speech/capabilities` reports host platform, CPU architecture and OS version. `speechAnalyzer` remains unavailable because there is no native bridge. `whisperNative` is available only when `FLOWMEET_WHISPER_CLI` and `FLOWMEET_WHISPER_MODEL` point to existing files. The adapter is local-only and reports the `auto` locale. Platform detection alone cannot prove that a model understands a locale or that recognition quality is suitable.

The local Node service accepts a meeting and recording ID, resolves the audio path from its own database, and invokes whisper.cpp without a shell. The adapter uses a temporary output directory, applies a configurable timeout, and returns timestamped segments. If either CLI or model file is absent, capabilities report `engine_or_model_missing`. For this optional `whisper-cli` route, Flowmeet does not bundle the CLI or model weights; the companion package separately bundles the persistent helper and offers its model as an explicit first-run download.

Build or install whisper.cpp separately for the host architecture. `FLOWMEET_WHISPER_BACKEND` accepts `auto`, `cpu`, or `metal`. `auto` (the default) leaves backend selection to the installed whisper.cpp build. `cpu` adds `-ng`. `metal` leaves GPU inference enabled. On Intel macOS, both `auto` and `metal` child processes get `GGML_METAL_SHARED_BUFFERS_ENABLE=1` by default; an explicit environment value is preserved. In `auto` mode, a known whisper.cpp GPU model-initialization abort triggers one local CPU retry with the same recording and prompt. The transcription API returns the completed backend, and the UI reports when CPU fallback was used. Explicit `cpu` and `metal` preferences do not change backend. No Apple Neural Engine acceleration is claimed. Performance and model compatibility must be measured on each architecture.

## Current limits

Historical one-pass experiment: a 2017 Intel MacBookPro14,3 processed 12 short CC0 Taiwan Mandarin clips in 23.75 seconds on CPU and 39.09 seconds on Metal, with a fresh CLI process per clip. Keep this separate from the current five-repetition persistent-helper benchmark below; the measurements use different runs and should not be compared as if they were one test. See [the original report](speech-benchmark-intel-mbp14-3.md) and [raw results](speech-benchmark-intel-results.json).

The latest current-source run on a physical Intel MacBookPro14,3 used 12 CC0 zh-TW read-speech clips. Five CPU and five Metal repetitions each completed 60/60 clips with resource data. Both backends had median CER 41.98%. CPU median corpus wall time was 25.90 s and helper CPU time 98.13 s; Metal took 55.65 s, helper CPU time 116.70 s, and GPU command-buffer time 14.24 s. See the [2026-12-26 physical Intel report](speech-benchmark-intel-physical-2026-12-26.md) and [raw results](speech-benchmark-intel-physical-2026-12-26.json). This is one physical Intel device and a short, single-language corpus; it does not establish meeting quality or Apple Silicon behavior.

The earlier paired Intel/arm64 run on GitHub-hosted macOS 15 VMs remains historical evidence: its virtual M1 runner had CPU/Metal median corpus wall times of 21.21/70.92 seconds, and its Intel VM had 34.65/106.15 seconds. See the [paired hosted-VM report](speech-benchmark-paired-hosted-vms-2026-12-25.md) and [PR #40 Actions artifacts](https://github.com/takowblu/flowmeet/actions/runs/51758575472). These VM results do not substitute for physical Mac measurements.

PR #53 added the native helper and first-run, opt-in model installation to the architecture-specific companion package. PR #55's hosted macOS 15 artifacts were inspected: on the x64 VM CPU/Metal median RTF was 0.687/2.150, and on the virtual M1 arm64 VM it was 0.336/1.586. Both used 12 short zh-TW read-speech clips and no prompt. Hosted results do not establish physical M-series performance. There is currently no authorized bilingual meeting corpus, so these short-read results cannot establish bilingual meeting quality or prompt benefit. See [PR #55 CI artifacts](https://github.com/takowblu/flowmeet/actions/runs/51819591066).

The updated benchmark records helper-process CPU user/system time and CPU capacity share, plus completed Metal command-buffer GPU time and its share of inference wall time when Metal timestamps are available. These are resource-use proxies; the GPU ratio describes this helper's Metal command buffers, not whole-device utilization. No watt-hour or battery-discharge reading is required or inferred.

Project vocabulary is passed to whisper.cpp as a bounded soft prompt. Whisper does not guarantee spelling, and the browser Web Whisper path does not accept a prompt through the pinned Transformers.js API. A same-sample prompt experiment is documented with its leakage caveat in the benchmark report.

## Safety requirements

- Detect OS, architecture, authorization and locale/model availability at runtime.
- Never label recognition as offline unless the selected engine confirms it.
- Do not silently send audio to a network service when offline recognition is unavailable.
- Keep any helper on loopback, validate Host and Origin, require a fresh one-time launch token exchanged for a per-launch browser session, cap request size and support cancellation.
- Preserve recording chunks and exports if transcription fails.

The local API only accepts IDs for recordings owned by the requested meeting. It does not accept arbitrary filesystem paths. Pages live capture uses the browser provider. In the local companion, live capture uses the persistent whisper.cpp helper when the verified helper and model are available; otherwise it uses the browser provider.

## Persistent live helper build

`native/live-whisper` contains a framed-stdin/stdout helper linked to whisper.cpp 1.7.6 at immutable commit `a8d002cfd879315632a579e73f0148d06959de36`. Build it on macOS with Xcode Command Line Tools, CMake 3.20 or newer, and network access to fetch that source revision:

```sh
npm run build:live-whisper
```

The build produces `build/live-whisper/flowmeet-whisper-live`; the helper expects an existing local model path when launched. The companion package includes the helper but not model weights. On first launch, the user can opt in to downloading the pinned model; see [companion model setup](#companion-packaging-modes). Apple Silicon and Intel builds use the host architecture and whisper.cpp's host defaults. A successful compile does not establish that Metal was selected or establish runtime performance. Compare measured process CPU time and utilization, plus GPU command-buffer time and its helper busy-time proxy; do not infer power use from these metrics.

## Physical Apple Silicon benchmark run

Use this procedure when an M-series Mac is available. It runs the same checked-in, CC0 zh-TW read-speech corpus and pinned helper/model used for the current physical Intel report. It measures a hardware/runtime baseline only; without authorized bilingual meeting recordings and reviewed references, it cannot validate meeting accuracy or glossary-prompt benefit.

Record the exact Mac model/chip and memory, macOS product version and build, date, and whether the process is native arm64. Before building, capture:

```sh
sw_vers
uname -m
sysctl -n sysctl.proc_translated 2>/dev/null || true
system_profiler SPHardwareDataType SPDisplaysDataType
```

`uname -m` must report `arm64`; if `sysctl.proc_translated` reports `1`, restart the shell or app as native Apple Silicon before running the benchmark. Use the current `develop` revision, Xcode Command Line Tools, CMake 3.20 or newer, and Node.js 22.5 or newer. Build the host-native helper and PCM decoder:

```sh
npm run build:live-whisper
mkdir -p build/speech-benchmark
clang++ -std=c++17 -O2 \
  -I build/live-whisper/_deps/whisper_cpp-src/examples \
  scripts/pcm-to-f32.cpp -o build/speech-benchmark/pcm-to-f32
```

Use the model installed by the companion's first-run flow, whose SHA-256 must be `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`. If it is not installed, launch the companion and accept the first-run model download. Verify the model before the benchmark:

```sh
shasum -a 256 "$HOME/Library/Application Support/Flowmeet/models/ggml-base-q5_1.bin"
```

Then run five alternating CPU/Metal corpus repetitions with no prompt:

```sh
node scripts/run-live-whisper-benchmark.js \
  --manifest docs/common-voice-zh-tw-19-sample.json \
  --audio-dir test/fixtures/speech-benchmark \
  --helper build/live-whisper/flowmeet-whisper-live \
  --model "$HOME/Library/Application Support/Flowmeet/models/ggml-base-q5_1.bin" \
  --pcm-decoder build/speech-benchmark/pcm-to-f32 \
  --whisper-revision a8d002cfd879315632a579e73f0148d06959de36 \
  --output build/speech-benchmark/m-series-live-whisper.json \
  --repetitions 5 --language zh
```

Before treating the run as complete, inspect the JSON rather than relying only on the process exit code: CPU and Metal must each have 60/60 successful clips and five complete repetitions; both must have five resource-complete repetitions; Metal must have zero `successfulButUnconfirmed` rows, all Metal rows must report `metalRuntimeConfirmed: true`, and GPU telemetry must be available. Preserve the JSON and an adjacent Markdown note containing the exact device/chip, memory, macOS product version/build, date, and any deviations from the procedure; the JSON itself does not record every hardware identifier or the macOS build number. Report CER and exact-match rate as this corpus's recognition results, plus wall time/RTF, CPU user/system/total time and CPU utilization proxies, and Metal command-buffer time/helper busy-time proxy. If GPU telemetry is absent, mark it unavailable and rerun or investigate; do not infer GPU utilization. Do not collect battery, power, or watt-hour data, and do not convert resource metrics into energy claims.

## Companion packaging modes

`scripts/package-macos-companion.sh` creates an architecture-specific app bundle on the current Mac. With no signing environment configured, it makes an ad-hoc signed development bundle and does not claim that the bundle is distributable. A distribution build requires both `FLOWMEET_CODESIGN_IDENTITY` (an installed Developer ID Application identity) and `FLOWMEET_NOTARY_PROFILE` (a notarytool keychain profile configured outside this repository). When both are present, the script signs with the hardened runtime and timestamp, submits a temporary archive to Apple's notary service, staples and validates the ticket, checks Gatekeeper assessment, then creates `Flowmeet-x64.zip` or `Flowmeet-arm64.zip` under the build directory. `FLOWMEET_COMPANION_ZIP_PATH` can set a different output path; existing app bundles and archives are never overwritten.

The architecture-specific bundle contains the app shell, pinned Node.js v24.24.0 runtime, and a `flowmeet-whisper-live` helper built from the whisper.cpp revision pinned in `native/live-whisper/CMakeLists.txt`. The helper is protocol-probed before the bundle is signed. The legacy `whisper-cli` adapter is not bundled; packaged live speech uses the native helper.

The Whisper model is not embedded in the app. On first launch, Flowmeet asks whether to download the approximately 60 MB `ggml-base-q5_1.bin` model. Download is opt-in. The app stores it at `~/Library/Application Support/Flowmeet/models/ggml-base-q5_1.bin`, from the pinned Hugging Face revision `c521a4b02f422512d734391fdf08bb08c0862f68`, and requires SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`. It downloads to a same-directory temporary file, verifies the hash, then atomically renames it into place. A failed or offline download does not publish a partial model; the local service still starts for recording and browser-based local transcription. The menu reports the download or verification state and offers an explicit retry. Flowmeet does not silently fall back to cloud recognition.

The package smoke test explicitly approves model download, checks the real bundled helper and model through the speech-capabilities protocol probe, then verifies companion lifecycle and data persistence. CI's development bundles and hosted architecture jobs are not physical-device acceptance. A Developer ID certificate and notarytool profile are still required to verify an actual signed/notarized release. Physical Intel and Apple Silicon clean-install acceptance remains open; do not claim those checks from CI or hosted VMs.

The helper process loads one model and then accepts bounded binary frames. Each frame starts with a one-byte type and a four-byte little-endian payload length. `start` (type 1) contains a one-byte UTF-8 locale length, locale bytes, a two-byte little-endian prompt length, and prompt bytes. `audio` (type 2) contains an eight-byte little-endian elapsed-millisecond value and up to 16,000 little-endian Float32 samples. `stop` (type 3) and `cancel` (type 4) have empty payloads. Its output uses event types 128–133 and UTF-8 JSON payloads for ready, partial, final, completion, cancellation, and errors. Input frames over the hard size cap fail closed.

The local Node service launches one persistent helper when the first native live session starts. It exposes same-origin session, audio, stop, cancel, and event-stream routes protected by a random process-start token plus strict loopback Host and Origin checks. Audio and event queues have fixed limits; overflow reports a recognition error while the independent MediaRecorder path continues saving recording chunks. Stop waits for the final helper event. Cancel terminates the helper because whisper.cpp's synchronous decode cannot read a cancellation frame while inference is running; the service sends SIGTERM and escalates to SIGKILL if needed. Starting another session waits for the old process to exit.

`liveStreaming.available` stays false unless an executable helper passes the `--protocol-version` probe for `flowmeet-whisper-framed-v1` and a readable local model file exists. A helper that merely exists but does not answer the probe remains unavailable. Configure the verified helper and model with:

```sh
FLOWMEET_WHISPER_LIVE_HELPER="$PWD/build/live-whisper/flowmeet-whisper-live" \
FLOWMEET_WHISPER_MODEL=/absolute/path/to/ggml-model.bin \
node server.js
```

The provider rebases meeting offsets to a zero-based helper session timeline, then adds the base offset back to final segment timestamps. App wiring, mocked protocol/session tests, loopback auth tests, cancellation, timeout, backpressure, and recording-path regressions pass. The persistent helper has been run with a real model on one physical Intel Mac and on hosted Intel/arm64 VMs. Physical Apple Silicon runtime and performance have not yet been measured. The available audio is short, single-language read speech; representative bilingual meeting quality and prompt efficacy remain unverified.

## Validation

Compare native and browser transcription with the same authorized, de-identified audio. Report hardware, macOS build, locale, model version, character error rate, held-out terminology precision/recall/F1, real-time factor, process CPU time and CPU utilization. When Metal is enabled, also report helper GPU command-buffer time and its share of helper wall time; this is a proxy for helper GPU use, not whole-device GPU utilization. A host platform probe is not evidence of engine availability or transcription quality. Apple Silicon results require physical Apple Silicon hardware; hosted arm64 VM results do not prove user-device performance. Do not collect battery, power, or watt-hour metrics, and do not convert CPU/GPU resource proxies into energy claims. Issue #21 remains open for authorized representative meeting audio, physical M-series behavior, and failure cases.
