# Intel Mac local speech benchmark (exploratory)

This report records an exploratory local run for issue #21 and the vocabulary prompt wiring from #29. It is not a meeting-audio benchmark and does not validate Apple Silicon.

## Environment

- MacBookPro14,3 (2017), Intel Core i7-7820HQ, 4 cores
- macOS 13.7.6 (22H625)
- Intel HD Graphics 630 and Radeon Pro 560, both report Metal support
- whisper.cpp source: `c331e9ca30b539cb5104150cabd654b6d6cd011c` (1.9.6-dev)
- Model: `ggml-base-q5_1.bin`, 56.9 MiB, SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`
- CPU path used the model with `-ng`, default 4 threads, language fixed to `zh`
- Host was connected to AC. No energy or battery measurement was collected.

## Dataset and scoring

The sample contains 12 short clips from the test split of `JacobLinCool/common_voice_19_0_zh-TW` (dataset version 19.0, CC0-1.0). Total audio duration is 45.036 seconds. These are read utterances, not meeting recordings. Audio was kept outside the repository.

CER uses the repository's `scripts/speech-benchmark.js` `characterErrorRate` function. One process was started per clip, so processing time includes CLI/model startup and audio decoding. Results are one pass per condition, with no repeat-run confidence interval.

| Condition | Macro-average CER | Total wall time / audio (RTF) | Median wall time per clip |
| --- | ---: | ---: | ---: |
| CPU, no prompt | 41.7% | 0.527 | 1.77 s |
| Metal, no prompt | 41.7% | 0.868 | 3.13 s |
| CPU, corpus-derived glossary prompt | 20.3% | 0.500 | 1.87 s |

The second condition used a glossary assembled from terms present in this same 12-clip sample: `在家刷卡；人口結構；急速老化；新店端；星球大小；開源服務；松楓橋；土地認養；華頓商學院；旗六公路；模擬`. Because the prompt was derived from the evaluation references, its lower CER is contaminated by sample leakage. It only demonstrates that whisper.cpp accepts the prompt and that prompts can materially change output. Do not interpret the difference as an expected product accuracy gain.

CPU and Metal each ran one process per clip with no prompt. All 12 runs succeeded. CPU used 23.753 seconds total and Metal used 39.094 seconds total. Only clips 000 and 006 produced different text between the two backends; macro CER was 41.7% for both. On this short sample, Metal was about 65% slower by total wall time. This result does not measure energy.

Per-clip baseline results:

| File | Reference | Hypothesis | CER | Wall time | RTF |
| --- | --- | --- | ---: | ---: | ---: |
| 000.mp3 | 在家也可以刷卡 | 飞走也可以刷卡 | 28.6% | 1.87 s | 0.666 |
| 001.mp3 | 我們的人口結構急速老化 | 我們的人口結構急速老化 | 0.0% | 1.91 s | 0.406 |
| 002.mp3 | 新店端 | 新店端 | 0.0% | 1.61 s | 0.496 |
| 003.mp3 | 則正確的說明了星球的大小 | 責政罪的說明了星球的大小 | 25.0% | 1.76 s | 0.347 |
| 004.mp3 | 開源服務 | 開原服務 | 25.0% | 1.73 s | 0.579 |
| 005.mp3 | 松楓橋 | 松峰桥 | 66.7% | 1.57 s | 0.469 |
| 006.mp3 | 土地認養案例 | 「做」「理論」「養」「養」 | 116.7% | 4.47 s | 1.217 |
| 007.mp3 | 雖然我沒有辦法 | 雖然我沒有辦法 | 0.0% | 1.69 s | 0.426 |
| 008.mp3 | 不過太晚發現 | 不過泰文發信 | 50.0% | 1.64 s | 0.466 |
| 009.mp3 | 華頓商學院最受歡迎的談判課 | 華棟山學院最受歡迎的唐潘克 | 38.5% | 1.84 s | 0.347 |
| 010.mp3 | 旗六公路 | 自由以後更落 | 150.0% | 1.77 s | 0.566 |
| 011.mp3 | 你等我模擬 | 你等我模擬。 | 0.0% | 1.89 s | 0.575 |

## Metal result

The binary was built with `GGML_METAL=ON`, and macOS reports Metal support for both GPUs. In the sandbox, model initialization failed before inference. Running outside the sandbox with `GGML_METAL_SHARED_BUFFERS_ENABLE=1` allowed whisper.cpp to use the AMD Radeon Pro 560. The shared-buffer setting was necessary on this host: the default private-buffer path failed while creating a no-copy Metal buffer. Both `base-q5_1` and unquantized `base` completed the 11-second JFK sample with the shared-buffer setting. The 12-clip results above are from the same Metal route. This is an Intel Radeon result only; it says nothing about M-series performance.

## Reproduction outline

1. Build whisper.cpp at the source revision above with `GGML_METAL=ON`.
2. Download `base-q5_1` using whisper.cpp's `models/download-ggml-model.sh` script.
3. Use the CC0 Common Voice Taiwan Mandarin test clips listed in the dataset manifest, verifying each audio file against its SHA-256 before scoring.
4. For the CPU condition, run `whisper-cli -ng -m ggml-base-q5_1.bin -f <clip> -l zh -np -nt`. For the Metal condition, use the same command without `-ng`, with `GGML_METAL_SHARED_BUFFERS_ENABLE=1` in the process environment.
5. Repeat the CPU run with `--prompt '<glossary>'` for the contaminated prompt experiment.
6. Score output with the repository's `characterErrorRate` function. Record wall time around each child process and divide by clip duration for RTF.

## Next validation

- Integrate or document the shared-buffer environment setting for packaged native whisper.cpp runs on affected Intel Macs.
- Repeat on Apple Silicon before making any M-series performance claim.
- Measure energy on battery or with a supported power meter; the current timing data is not an energy measurement.
- Use authorized, representative meeting audio and a glossary established before scoring to estimate product accuracy.
