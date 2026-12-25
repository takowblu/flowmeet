# Intel Mac CPU and Metal speech pilot (five repetitions)

This is a narrow Intel-only runtime measurement for #21. It is not evidence of meeting-quality accuracy or Apple Silicon performance.

## Device and method

- MacBookPro14,3, Intel Core i7-7820HQ, macOS 13.7.6 (22H625), Radeon Pro 560.
- whisper.cpp 1.9.6-dev, source revision `c331e9ca30b539cb5104150cabd654b6d6cd011c`.
- Model: `ggml-base-q5_1.bin`, SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`.
- Dataset: 12 short clips from the Common Voice 19 zh-TW test split (CC0-1.0), 45.036 seconds total. The checked-in fixtures under `test/fixtures/speech-benchmark/` are verified against the per-file hashes in the JSON manifest.
- Five cold CLI processes per clip and backend, alternating CPU and Metal. Each process used `zh`, four threads, and wall time from spawn to exit, including model startup.
- CPU used `-ng`. Metal used the default GPU route with `GGML_METAL_SHARED_BUFFERS_ENABLE=1`; the run was executed outside the restricted sandbox on the Radeon Pro 560.
- The earlier CLI pilot did not capture process CPU time or GPU command-buffer time; its wall-time results are not CPU/GPU utilization measurements.

## Results

| Metric | CPU | Radeon Pro 560 Metal |
| --- | ---: | ---: |
| Successful runs | 60/60 | 60/60 |
| Character-weighted CER | 35.8% | 35.8% |
| Median per-run CER | 26.8% | 26.8% |
| Exact matches | 20/60 (33.3%) | 20/60 (33.3%) |
| Median cold-process latency | 1.860 s | 3.147 s |
| Median RTF | 0.526 | 0.864 |

On this small read-speech sample, CPU and Metal had the same aggregate CER and exact-match rate, although their output differed on two of the twelve clips. Metal was slower than CPU (median process latency about 69% higher). These results do not establish a resource-use advantage.

## Limits and next work

The clips are short single-language readings with a high error rate on several proper names; they do not represent bilingual meetings. Do not use these results to claim an expected product CER or glossary improvement. A held-out bilingual meeting corpus with reviewed references is still required. Measure M-series on an actual M-series Mac. Compare CPU/GPU time and utilization only where the selected backend exposes valid measurements; do not infer resource use from latency alone.

The machine’s Metal route requires the shared-buffer environment setting. The benchmark report and full rows make the CPU/Metal timing reproducible for this Intel device; CI builds do not replace M-series runtime measurements.
