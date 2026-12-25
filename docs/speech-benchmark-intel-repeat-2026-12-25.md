# Intel Mac repeated CPU/Metal benchmark (2026-12-25)

This follow-up repeats the earlier exploratory comparison five times per backend. It uses the same 12 short CC0 Taiwan Mandarin clips, so it improves timing repeatability but does not represent long meeting audio, measure live-stream performance, or validate Apple Silicon. It records wall time but not process CPU/GPU time or utilization.

## Environment and protocol

- MacBookPro14,3 (2017), Intel Core i7-7820HQ (4 cores), macOS 13.7.6 (22H625), x86_64.
- whisper.cpp c331e9ca30b539cb5104150cabd654b6d6cd011c (1.9.6-dev); model ggml-base-q5_1.bin, SHA-256 422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898.
- 12 CC0-1.0 Common Voice Taiwan Mandarin test clips, 45.036 seconds total; the clips are read utterances, not meetings. Per-file hashes and references are in [the dataset manifest](common-voice-zh-tw-19-sample.json).
- CPU used -ng; Metal used GPU inference with GGML_METAL_SHARED_BUFFERS_ENABLE=1. No prompt was used. Language was fixed to zh, with whisper.cpp default four threads.
- Five complete corpus passes per backend (60 clip processes each). Backend order alternated by repetition: CPU then Metal for odd repetitions, Metal then CPU for even repetitions. Each clip starts a new process; model startup and decode are included. Every process exited successfully.
- This CLI run did not record process CPU time, GPU command-buffer time, or utilization proxies.

## Results

| Backend | Macro CER, median (IQR) | Corpus wall time, median (IQR) | Corpus RTF, median (IQR) | Successful clip runs |
| --- | ---: | ---: | ---: | ---: |
| CPU | 41.7% (0.0 pp) | 27.05 s (25.83–28.12 s; IQR 2.29 s) | 0.601 (0.574–0.624; IQR 0.051) | 60/60 |
| Metal | 41.7% (0.0 pp) | 38.08 s (37.44–39.96 s; IQR 2.51 s) | 0.846 (0.831–0.887; IQR 0.056) | 60/60 |

On this one short-speech protocol, Metal's median corpus wall time was 40.8% higher than CPU. Macro CER was identical for all five repetitions of each backend. CPU and Metal differed in first-pass transcript text on 2/12 clips: 000.mp3, 006.mp3. Repeated runs of each backend produced stable transcript text for each clip. The wall-time-only results do not show a quality advantage or a CPU/GPU resource-use advantage for either backend.

The earlier one-pass report gave 23.75 s CPU and 39.09 s Metal; those remain the measurements for that run. This repeated sample median is the better timing summary. Neither measurement is long-session evidence.

## Limits and remaining validation

- The sample is 45 seconds of read speech, not a real meeting; each utterance has fresh-process startup overhead. Persistent-session performance may differ.
- Wall time is not a substitute for CPU/GPU time or utilization. This earlier CLI run did not collect those resource metrics.
- The corpus-derived prompt experiment remains excluded from accuracy claims because its glossary leaked evaluation references. A prompt accuracy comparison needs a glossary fixed from an independent source before evaluation.
- Apple Silicon remains untested. Unit tests for arm64 argument selection are not hardware evidence.
- #21 remains open for representative authorized meeting audio, leakage-free terminology scoring, physical M-series live mode tests, and failure cases. Use CPU/GPU time and utilization proxies where available; the recorded wall-time pilot has no CPU/GPU utilization measurements.

Raw per-clip results: [JSON](speech-benchmark-intel-repeat-results.json).
