# Physical Intel Mac Whisper benchmark (2026-12-26)

This five-repetition run measures the current Flowmeet live Whisper helper on a physical Intel Mac. It provides CPU and Metal runtime evidence for #21. The corpus is a small read-speech smoke sample, not meeting audio; it does not establish bilingual meeting accuracy or glossary-prompt benefit.

## Device and inputs

- Device: 2017 MacBook Pro, `MacBookPro14,3`, Intel Core i7-7820HQ at 2.90 GHz, 4 cores, 16 GB memory.
- Graphics: Intel HD Graphics 630 and AMD Radeon Pro 560; Metal supported by both.
- OS: macOS 13.7.6 (22H625), x86_64.
- Engine: whisper.cpp revision `a8d002cfd879315632a579e73f0148d06959de36`.
- Model: `ggml-base-q5_1.bin`, SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`.
- Corpus: 12 Common Voice 19 zh-TW test clips, CC0-1.0, 45.036 seconds total. The runner validated the checked-in manifest and audio hashes.
- Each backend ran five corpus repetitions. CPU and Metal order alternated by repetition. Each clip started a fresh helper process. Cold end-to-end time includes helper startup, model load, PCM transfer, inference and final event; MP3 decoding happened before timing.
- The run was executed outside the restricted sandbox. The sandboxed process could not allocate a 2.93 MiB Metal buffer; outside it, the helper selected the Radeon Pro 560 and completed all 60 Metal clips.
- The current checked-in `native/live-whisper/main.cpp` was compiled against the existing build tree for the pinned whisper.cpp revision. That tree had the benchmark-only Metal GPU timestamp patch enabled. The package helper alone does not emit benchmark GPU timestamps.

## Results

Each value is the median of five complete corpus repetitions. Wall time and RTF include cold helper startup.

| Metric | CPU | Metal |
| --- | ---: | ---: |
| Completed clips | 60/60 | 60/60 |
| Resource-complete repetitions | 5/5 | 5/5 |
| Weighted CER | 41.98% | 41.98% |
| Exact matches | 4/12 (33.3%) | 4/12 (33.3%) |
| Corpus cold end-to-end time | 25.90 s (IQR 5.56 s) | 55.65 s (IQR 2.59 s) |
| Corpus RTF | 0.575 | 1.236 |
| Helper CPU user time | 93.73 s | 102.58 s |
| Helper CPU system time | 4.41 s | 14.12 s |
| Helper CPU total time | 98.13 s | 116.70 s |
| CPU core-equivalent utilization | 415.73% | 224.11% |
| CPU capacity share | 51.97% | 28.01% |
| Metal command-buffer GPU time | 0 ms | 14.24 s |
| GPU command-buffer time / inference wall time | 0% | 27.51% |

On this Intel Mac and short corpus, CPU was 2.15× faster by median corpus wall time; Metal used 18.9% more helper CPU time than CPU. Both backends produced the same aggregate CER and exact-match rate. CPU core-equivalent utilization can exceed 100% because inference uses multiple cores. CPU capacity share divides by logical processor count. GPU time is summed Metal command-buffer execution time; its ratio is a helper GPU busy-time proxy, not whole-device GPU utilization.

## Limits and next work

These 12 clips are short, single-language read speech. They cannot validate bilingual meeting quality, terminology improvements, or long-meeting behavior. No prompt was used. A representative authorized meeting corpus with reviewed references and an independently frozen glossary is still required for #20. This is physical Intel evidence only; Apple Silicon runtime and accuracy remain **待實機驗證** until a physical M-series Mac is measured. Hosted arm64 runner results are not a substitute.

No battery, power or watt-hour data was collected, and these CPU/GPU metrics are not converted into energy claims.

## Reproduction

Build the host-native helper with benchmark-only Metal timestamps, then compile the fixture decoder:

```sh
cmake -S native/live-whisper -B build/live-whisper \
  -DCMAKE_BUILD_TYPE=Release -DFLOWMEET_ENABLE_RESOURCE_METRICS=ON
cmake --build build/live-whisper --config Release --target flowmeet-whisper-live
mkdir -p build/speech-benchmark
clang++ -std=c++17 -O2 \
  -I build/live-whisper/_deps/whisper_cpp-src/examples \
  scripts/pcm-to-f32.cpp -o build/speech-benchmark/pcm-to-f32
```

Verify the model SHA-256, then run:

```sh
node scripts/run-live-whisper-benchmark.js \
  --manifest docs/common-voice-zh-tw-19-sample.json \
  --audio-dir test/fixtures/speech-benchmark \
  --helper build/live-whisper/flowmeet-whisper-live \
  --model "$HOME/Library/Application Support/Flowmeet/models/ggml-base-q5_1.bin" \
  --pcm-decoder build/speech-benchmark/pcm-to-f32 \
  --whisper-revision a8d002cfd879315632a579e73f0148d06959de36 \
  --output build/speech-benchmark/physical-intel.json \
  --repetitions 5 --language zh
```

Inspect the JSON to confirm 60/60 clips per backend, five complete and resource-complete repetitions, and confirmed Metal runtime on all Metal rows. The raw result for this run is [speech-benchmark-intel-physical-2026-12-26.json](speech-benchmark-intel-physical-2026-12-26.json).
