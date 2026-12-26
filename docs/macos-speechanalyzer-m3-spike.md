# M3 Apple Speech capability and comparison spike

This runbook prepares issue #44 for the first physical Apple Silicon test. It does not claim that SpeechAnalyzer is integrated or that it improves meeting transcription. Run it only on the actual M3 Mac; an Intel host or hosted arm64 runner is not a substitute.

## Preconditions and device record

Record before installing or running anything:

- Mac marketing name and model identifier, chip variant, and memory configuration.
- macOS full version and build, Xcode version, and selected macOS SDK.
- Local date, start/end time, and timezone.
- Flowmeet commit, Whisper helper revision, model name and SHA-256.
- Whether locale assets were already installed or downloaded during the spike.
- SpeechTranscriber asset/model revision if the runtime exposes one; otherwise record `not exposed / not pinnable`.

SpeechAnalyzer and SpeechTranscriber require macOS 26 or later. Use a matching Xcode/SDK. The currently measured Intel MacBookPro14,3 is on macOS 13.7.6 and cannot run this spike.

## Capability and asset preflight

Before supplying audio, record these values from the runtime:

1. `SpeechTranscriber.isAvailable`.
2. Exact BCP-47 identifiers in `await SpeechTranscriber.supportedLocales` and `await SpeechTranscriber.installedLocales`.
3. Presence of `zh-TW`, `zh-CN`, `en-US`, and `en-GB` in both lists.
4. Asset installation status and progress for every locale used.

Do not infer that an installed locale is available solely because it appears in `supportedLocales`. Apple limits locale asset reservations; do not assume all four locales can be installed simultaneously. Test one locale at a time, record reservation and install outcomes, then release/switch assets as needed. Install only the required system assets after the user approves the download. Record the asset setup duration separately from recognition latency.

Apple manages and updates these system assets. If the runtime exposes no model revision, record that limitation and tie the result to the exact Mac, OS build, and test date rather than implying a pinned model version.

After installation, disable network access and repeat the file-input smoke test. Record whether it finishes successfully without network. No meeting audio may be sent to a network service. Do not use legacy `SFSpeechRecognizer` as a local fallback unless its runtime reports `supportsOnDeviceRecognition == true`; Apple documents that a false value requires network access.

## Paired short-speech smoke

Use the checked-in Common Voice 19 zh-TW test fixture identified by `docs/common-voice-zh-tw-19-sample.json`. It is a small CC0 read-speech fixture and only checks runtime plumbing and single-language recognition. It cannot establish bilingual meeting quality, real meeting latency, or glossary-prompt benefit.

Use the same files, references, locale, foreground workload, and five repetitions for each available engine/backend:

- Flowmeet Whisper native helper on CPU.
- Flowmeet Whisper native helper on Metal.
- SpeechTranscriber on device, once its capability and locale assets are confirmed.

For Whisper, use the existing `scripts/run-live-whisper-benchmark.js` runner and its pinned `ggml-base-q5_1.bin` model. Preserve all Whisper revision, model hash, device and OS metadata. The Apple Speech path needs a local file-input harness before a paired result can be claimed; do not compare unrelated manual recordings or runtimes.

Record one initial run separately to expose first-use/model-load costs. Then record five measured repetitions after asset installation. Keep per-file wall time/RTF and transcript outputs. Use the benchmark scorer for CER where the output can be aligned to the same fixture references.

## Vocabulary prompt probe

For SpeechTranscriber, the context-enabled arm is currently **unavailable** unless an official supported context API is established. Apple documents `AnalysisContext.contextualStrings` for `DictationTranscriber`, not as an equivalent to Whisper's `--prompt` for `SpeechTranscriber`; do not wire an undocumented context field or claim a SpeechTranscriber prompt comparison.

Whisper glossary prompting remains testable through the existing paired benchmark: run the same held-out audio with and without the pre-frozen prompt, then record its exact prompt hash and bytes. Freeze the glossary independently of held-out references; do not copy prompt text into public benchmark output if it contains private project terms. The Common Voice fixture has no project glossary ground truth and is not suitable for claiming prompt gains.

## CPU/GPU evidence

For the Whisper helper, retain process CPU user/system time, CPU utilization, and Metal command-buffer time/utilization proxy from the existing instrumented runner. For SpeechAnalyzer, record CPU/GPU time or utilization only when the measurement can be attributed and reproduced. If processing happens outside the app process and the available tooling cannot attribute it, report that metric as unavailable; do not infer it from wall time or a zero-valued field.

Do not collect battery, power, watt-hours, or thermal readings. Do not translate CPU/GPU metrics into an energy estimate.

## Product-quality gate

The CC0 fixture and short proxy data are smoke evidence only. Product accuracy and prompt acceptance still require an authorized, de-identified bilingual meeting corpus with meeting-disjoint splits, reviewed references, and a glossary frozen before test references are viewed. Compare both engines on identical audio and report Chinese, English, and code-switch strata separately. Until that corpus exists, leave meeting accuracy and glossary lift marked **待驗證**.

## References

- [SpeechTranscriber capability and locale APIs](https://developer.apple.com/documentation/speech/speechtranscriber)
- [AssetInventory and system-managed assets](https://developer.apple.com/documentation/speech/assetinventory)
- [SpeechAnalyzer overview](https://developer.apple.com/documentation/speech/speechanalyzer)
- [AnalysisContext contextualStrings](https://developer.apple.com/documentation/speech/analysiscontext/contextualstrings)
- [SFSpeechRecognizer on-device support](https://developer.apple.com/documentation/Speech/SFSpeechRecognizer/supportsOnDeviceRecognition)
