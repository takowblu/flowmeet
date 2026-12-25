# Physical Intel Mac Whisper benchmark (2026-12-25)

This five-repetition run measures the current Flowmeet live Whisper helper on a physical Intel Mac. It supplies CPU/GPU resource evidence for #21. The corpus is a small read-speech smoke sample, not meeting audio; the results do not establish product accuracy or Apple Silicon behavior.

## Device and inputs

- Device: MacBookPro14,3 (2017), Intel Core i7-7820HQ, Intel HD Graphics 630 and AMD Radeon Pro 560.
- OS: macOS 13.7.6 (22H625), x86_64.
- Engine: whisper.cpp revision `a8d002cfd879315632a579e73f0148d06959de36`.
- Model: `ggml-base-q5_1.bin`, SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`.
- Corpus: 12 Common Voice 19 zh-TW test clips, CC0-1.0, 45.036 seconds total. The checked-in manifest and audio hashes are validated by the runner. These are short read-speech clips, not authorized bilingual meeting recordings.
- Each backend ran five corpus repetitions. CPU and Metal order alternated by repetition. Each clip starts a new helper process. Cold end-to-end time includes helper startup, model load, PCM transfer, inference and final event; MP3 decoding happens before timing.
- Metal ran with `GGML_METAL_SHARED_BUFFERS_ENABLE=1`. The benchmark was executed outside the restricted sandbox because the sandbox run failed allocating a 2.93 MiB Metal buffer; outside the sandbox the helper selected the Radeon Pro 560 and completed all runs.

## Results

Each value below is the median of five complete corpus repetitions. The IQR is shown for cold end-to-end time.

| Metric | CPU | Metal |
| --- | ---: | ---: |
| Completed clips | 60/60 | 60/60 |
| Weighted CER | 41.98% | 41.98% |
| Exact matches | 4/12 (33.3%) | 4/12 (33.3%) |
| Corpus cold end-to-end time | 26.72 s (IQR 1.63 s) | 58.14 s (IQR 1.15 s) |
| Corpus RTF | 0.593 | 1.291 |
| Helper CPU user + system time | 100.33 s | 120.78 s |
| CPU core-equivalent utilization | 414.42% | 224.87% |
| CPU capacity share | 51.80% | 28.11% |
| Metal command-buffer GPU time | 0 ms | 14.20 s |
| GPU command-buffer time / inference wall time | 0% | 26.57% |

On this Intel sample, Metal was about 2.18× slower by median corpus wall time and used about 20.4% more helper CPU time than CPU mode. Both backends produced the same aggregate CER and exact-match rate. The Metal GPU value is summed command-buffer time from this helper, divided by its inference wall time; it is not whole-device GPU utilization. CPU core-equivalent utilization can exceed 100% because inference runs across multiple cores; capacity share divides by the machine's logical processor count.

## Limits and next work

This corpus is short, single-language read speech with a high error rate on proper names. It cannot validate bilingual meeting accuracy, terminology improvements, or real meeting-duration behavior. A representative authorized meeting corpus with reviewed references and a glossary fixed before scoring is still required for #20. The earlier same-sample glossary prompt experiment is contaminated by reference leakage and must not be treated as an accuracy gain.

This is physical Intel evidence only. Apple Silicon runtime, accuracy, CPU/GPU use and Metal behavior remain **待實機驗證** until measured on an M-series Mac. These measurements are CPU/GPU time and utilization proxies; no battery, watt-hour or energy reading was collected or inferred. Metal being slower here does not establish power use on other Macs.

## Reproduction and evidence

Run from the repository root after building `flowmeet-whisper-live`, providing the pinned model and an x86_64 `pcm-to-f32` decoder:

```sh
node scripts/run-live-whisper-benchmark.js \
  --manifest docs/common-voice-zh-tw-19-sample.json \
  --audio-dir test/fixtures/speech-benchmark \
  --helper /path/to/flowmeet-whisper-live \
  --model /path/to/ggml-base-q5_1.bin \
  --pcm-decoder /path/to/pcm-to-f32 \
  --whisper-revision a8d002cfd879315632a579e73f0148d06959de36 \
  --output docs/speech-benchmark-intel-physical-2026-12-25.json \
  --repetitions 5
```

The existing CMake tree used for this run had the pinned whisper.cpp source and Metal telemetry patch. CMake was unavailable on this host, so the current checked-in `native/live-whisper/main.cpp` was compiled with that tree's recorded `flags.make` and `link.txt` settings; a one-clip CPU/Metal check confirmed CPU fields and Metal GPU telemetry before the five-repetition run. The benchmark script now labels local execution as “environment class not inferred” and only labels GitHub Actions as hosted VM. This measurement predates that fix; the accompanying JSON provenance was corrected after the physical host was independently confirmed.

The machine-readable run rows and summaries are in [the physical Intel JSON evidence](speech-benchmark-intel-physical-2026-12-25.json).
