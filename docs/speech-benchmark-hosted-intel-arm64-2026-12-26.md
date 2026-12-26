# Hosted Intel and Apple Silicon Mac speech benchmark (2026-12-26)

This report preserves the native runtime benchmark artifacts from [GitHub Actions run 51902253079](https://github.com/takowblu/flowmeet/actions/runs/51902253079). The benchmark uses the same helper, model, fixtures, and five repetitions on both runner architectures.

## Method

- Helper / whisper.cpp revision: `a8d002cfd879315632a579e73f0148d06959de36`
- Model: `ggml-base-q5_1.bin`, SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`
- Dataset: JacobLinCool/common_voice_19_0_zh-TW, test split, CC0-1.0; 12 short zh-TW clips, 45.036 seconds total
- Each backend completed 60/60 clip attempts (12 clips × 5 repetitions)
- Whisper language: `zh`; prompt: none
- Wall time includes helper start, model load, PCM transfer, inference, and final event. CPU time is helper `getrusage` inside `whisper_full`. Metal time sums GPU command-buffer intervals.

## Results

| Runner | Backend | Median weighted CER | Exact match | Corpus wall | RTF | Helper CPU time | CPU capacity share | Metal command-buffer time | GPU busy-time proxy |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Intel(R) Core(TM) i7-8700B CPU @ 3.20GHz (x64) | cpu | 41.98% | 33.33% | 30.33 s | 0.674 | 92.35 s | 81.71% | 0 s (CPU backend) | 0.00% |
| Intel(R) Core(TM) i7-8700B CPU @ 3.20GHz (x64) | metal | 40.74% | 33.33% | 101.13 s | 2.246 | 193.89 s | 54.63% | 16.36 s | 17.72% |
| Apple M1 (Virtual) (arm64) | cpu | 41.98% | 33.33% | 14.08 s | 0.313 | 34.81 s | 87.52% | 0 s (CPU backend) | 0.00% |
| Apple M1 (Virtual) (arm64) | metal | 40.74% | 33.33% | 66.41 s | 1.475 | 57.1 s | 42.52% | 16.58 s | 34.49% |

The Apple runner identifies as **Apple M1 (Virtual)**. Both are GitHub-hosted VMs, so this is an architecture build/runtime smoke comparison, not evidence for a physical M-series Mac. CPU was faster than Metal in this short-clip fixture on both runners; Metal produced a slightly lower CER in this sample. Those outcomes should not be generalized to long meetings.

## Limits

These results do not validate bilingual meeting accuracy, Taiwan Mandarin meeting speech, or vocabulary prompt improvement. No prompt was used. The GPU percentage is a helper GPU busy-time proxy, not whole-device utilization. No energy was measured or inferred. Physical M-series validation and held-out bilingual meeting evaluation remain open.

See [the sanitized aggregate JSON](speech-benchmark-hosted-intel-arm64-2026-12-26.json) for exact values. Raw audio and per-clip references are not included.


## CI rerun (2026-12-26, run 51908581990)

A later paired rerun used the same helper revision, model, 12 clips, five repetitions, language, and prompt setting. Each backend completed 60/60 clip attempts. Results are kept separate from the earlier run because hosted VM performance varies.

| Runner | Backend | Median weighted CER | Exact match | Corpus wall | RTF | Helper CPU time | CPU core-equivalent utilization | CPU capacity share | Metal command-buffer time | GPU busy-time proxy |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Intel Core i7-8700B (x64 VM) | CPU | 41.98% | 33.33% | 29.92 s | 0.664 | 87.21 s | 327.7% | 81.9% | 0 s | 0.00% |
| Intel Core i7-8700B (x64 VM) | Metal | 40.74% | 33.33% | 93.48 s | 2.076 | 181.79 s | 220.2% | 55.0% | 16.11 s | 19.51% |
| Apple M1 (Virtual, arm64 VM) | CPU | 41.98% | 33.33% | 16.73 s | 0.371 | 40.48 s | 257.1% | 85.7% | 0 s | 0.00% |
| Apple M1 (Virtual, arm64 VM) | Metal | 40.74% | 33.33% | 62.26 s | 1.382 | 56.97 s | 134.2% | 44.7% | 14.74 s | 34.90% |

In this rerun, the virtual M1 VM was faster than the hosted Intel VM on both backends, while both produced the same CER within each backend. CPU remained faster than Metal on both runners for these short clips. This is hosted-VM smoke evidence only; it does not establish physical M-series performance, meeting accuracy, or prompt benefit. GPU busy-time remains a helper proxy, not whole-device utilization. No energy was measured or inferred. See the JSON rerun record for exact medians and source metadata.
