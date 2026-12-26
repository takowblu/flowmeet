# Exploratory ASCEND prompt evaluation (2026-12-26)

## Scope

This is a small exploratory paired evaluation of Whisper prompting on the ASCEND spontaneous Chinese-English conversational corpus. ASCEND is not Taiwan Mandarin or a meeting acceptance set. The dataset card reports CC BY-SA 4.0; this aggregate report provides attribution to CAiRE/HKUST and is shared under CC BY-SA 4.0.

Dataset: [CAiRE/ASCEND](https://huggingface.co/datasets/CAiRE/ASCEND), pinned revision `737e9800ae31be9932ba8464c80366559bd28424`; paper: [Lovenia et al., LREC 2022](https://aclanthology.org/2022.lrec-1.788/).

## Leakage controls and method

The prompt was frozen from the first 100 train and first 100 validation text rows before any test access. It contains two terms (`海鲜, sea food`), is 16 UTF-8 bytes, SHA-256 `1d1cea18255529f602d2aec774784d0335c7948c4938cb40cdf0e9d125d0e3c8`, predeclared at 2026-12-26T05:43:11Z. The test sample was deterministic: 36 clips, 12 each for zh/en/mixed, with 6 clips from each of two test speakers per stratum. The sample rule was applied after freezing and not selected by prompt-term presence.

Same helper, Whisper.cpp revision `a8d002cfd879315632a579e73f0148d06959de36`, model `ggml-base-q5_1.bin` (SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`), automatic language setting, physical Intel Mac, CPU backend, and two repetitions were used for baseline and prompted runs.

## Accuracy and wall-time results

| Measure | No prompt | Frozen prompt | Change |
| --- | ---: | ---: | ---: |
| Weighted CER | 49.35% | 50.29% | +0.94 percentage points |
| Exact match | 8.33% | 5.56% | — |
| Corpus wall time (median) | 73.39 s | 79.19 s | +7.9% |
| RTF (median) | 0.673 | 0.726 | +7.9% |

| Stratum | Clips | No prompt CER | Prompt CER | Delta |
| --- | ---: | ---: | ---: | ---: |
| zh | 12 | 54.07% | 57.78% | +3.70 pp |
| en | 12 | 27.60% | 25.32% | -2.27 pp |
| mixed | 12 | 64.22% | 66.67% | +2.45 pp |

The result is an observation from 36 clips, not evidence that prompts generally hurt or help. Both frozen terms had zero occurrences in all 1,315 references in the pinned test split. Terminology precision and recall are undefined, so this sample cannot answer whether the prompt improves recognition of its target terms. The glossary was not changed after seeing test data.

## Resource telemetry limits

CPU inference telemetry covered 30 of 36 clips per repetition (baseline mean over the measured subset: 282.12 s CPU time / 68.54 s inference wall; prompted: 304.14 s / 74.47 s). Core-equivalent CPU utilization was about 411.6% baseline and 408.4% prompted for those measured clips. These are partial-subset values; no full-sample resource summary is available. The physical Intel Mac had no GPU detected, so Metal produced no successful rows and no GPU metrics. No energy was measured or inferred.

The raw audio, references, hypotheses, and per-clip records remain private and are not included. The aggregate JSON beside this report contains only run-level statistics, frozen prompt metadata, and limitations.
