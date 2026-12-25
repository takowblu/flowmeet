# Paired Intel and M1 hosted-VM live Whisper benchmark

Run: [GitHub Actions 51758575472](https://github.com/takowblu/flowmeet/actions/runs/51758575472), PR #40 head `ca7c921`.

## Hosts and inputs

Both jobs ran macOS 15.8.3 GitHub-hosted VMs with the same Flowmeet live helper, whisper.cpp revision `a8d002cfd879315632a579e73f0148d06959de36`, `ggml-base-q5_1.bin` SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`, and 12 CC0 zh-TW Common Voice 19 test clips. Each CPU and Metal condition completed five corpus passes (60 clip processes per condition). Backend order alternated by pass.

| Runner | Reported processor | Logical CPUs | Artifact |
| --- | --- | ---: | --- |
| `macos-15-intel` | Intel Core i7-8700B, x64 VM | 4 | `live-whisper-macos-15-intel-c400f3aeaf3da9bb6bdc4912f86cc8514f276a92` |
| `macos-15` | Apple M1 (Virtual), arm64 VM | 3 | `live-whisper-macos-15-c400f3aeaf3da9bb6bdc4912f86cc8514f276a92` |

Both artifacts are attached to the Actions run above. All 60 CPU and 60 Metal attempts succeeded on each runner. The Metal condition confirmed `Apple Paravirtual device` selection and recorded command-buffer timestamps for all 60 clips (151,800 timestamp samples on Intel; 242,396 on arm64).

## Results

Values are medians across the five complete corpus passes. CPU and GPU times are summed over all 12 clips in one pass. CPU capacity share divides process CPU time by inference wall time and logical CPU count. GPU wall share divides summed Metal command-buffer GPU intervals by helper inference wall time.

| Runner | Backend | Weighted CER | Exact match | Corpus wall / RTF | CPU time | CPU core-equivalent / capacity share | GPU command-buffer time / helper wall share |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Intel VM | CPU | 42.0% | 33.3% | 34.65s / 0.769 | 96.77s | 315.4% / 78.9% | 0s / 0% (CPU requested) |
| Intel VM | Metal | 40.7% | 33.3% | 106.15s / 2.357 | 199.97s | 213.7% / 53.4% | 19.36s / 20.1% |
| M1 VM | CPU | 42.0% | 33.3% | 21.21s / 0.471 | 47.65s | 245.9% / 82.0% | 0s / 0% (CPU requested) |
| M1 VM | Metal | 40.7% | 33.3% | 70.92s / 1.575 | 68.37s | 131.5% / 43.8% | 17.96s / 33.4% |

For this short read-speech sample, CPU had lower wall time and process CPU time than Metal on both hosted VMs. The M1 VM had lower median wall time than the Intel VM in both modes. These results describe these two virtual runners; they are not a claim about physical Mac performance or all meeting workloads.

## Measurement limits

- CPU user/system time comes from `getrusage(RUSAGE_SELF)` around `whisper_full()`. Core-equivalent utilization can exceed 100% because inference uses multiple threads. Capacity share normalizes by the runner's logical CPU count; it is a process share, not whole-system CPU utilization.
- GPU time sums `MTLCommandBuffer.GPUStartTime` to `GPUEndTime` for completed Metal command buffers in the helper. Its ratio to inference wall time is a helper GPU busy-time proxy, not whole-device utilization.
- The two runner images differ and are virtualized. These measurements do not establish physical Intel or M-series behavior.
- The clips are short, single-language readings, not bilingual meetings. The scores do not establish terminology improvement from the glossary prompt.
- No watt-hour or battery-discharge reading was collected or inferred from these CPU/GPU metrics.
- The earlier physical Intel CLI pilot used a different engine revision and launch path; do not compare its timings directly with this paired live-helper run.

Issue #21 remains open for user-owned Mac validation, representative authorized bilingual meeting audio, glossary-quality evaluation without reference leakage, and failure-case coverage.
