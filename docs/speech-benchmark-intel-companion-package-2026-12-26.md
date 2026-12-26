# Physical Intel companion bundle recognition run (2026-12-26)

## Scope

This run checks that the helper actually embedded in a locally packaged Flowmeet companion can transcribe audio on the physical Intel development Mac. The temporary app bundle was built from `develop` at `5d551e2` with `scripts/package-macos-companion.sh`; the build script's architecture checks and `codesign --verify --deep --strict` passed. The bundle is ad-hoc signed, not Developer ID signed or notarized.

The benchmark used the checked-in 12-clip CC0 Common Voice 19 zh-TW read-speech fixture, the pinned `ggml-base-q5_1.bin` model, whisper.cpp revision `a8d002cfd879315632a579e73f0148d06959de36`, no prompt, and five alternating CPU/Metal corpus repetitions. The model SHA-256 was `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`. The machine reported x86_64, Intel Core i7-7820HQ, macOS 13.7.6 (22H625).

## Results

| Backend | Successful clips | Median weighted CER | Median exact match | Median corpus wall | Median RTF | Median helper CPU time | CPU capacity share |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CPU | 60/60 | 41.98% | 33.3% | 30.46 s | 0.676 | 111.90 s | 51.12% |
| Metal | 60/60 | 41.98% | 33.3% | 60.21 s | 1.337 | 126.87 s | 28.24% |

All five repetitions completed on each backend. Metal runtime selected the AMD Radeon Pro 560 for all 60 clips. In this short read-speech fixture, CPU was about 1.98x faster end to end; the two backends had the same CER.

The production bundle helper was built without the benchmark-only Metal command-buffer timing patch. Consequently, GPU command-buffer time and its helper busy-time proxy are unavailable for this run. The zero-valued GPU fields in CPU rows mean no GPU work was requested; they are not a measurement of device utilization. The resource-instrumented physical Intel run is recorded separately in `speech-benchmark-intel-physical-2026-12-26.md`.

## Companion smoke evidence

The bundled helper completed a real model ready/stop protocol exchange. A separate no-model first-run smoke confirmed that the local service starts while the model is absent, live recognition remains unavailable, and the companion does not automatically download the model when installation was not approved. The model-installed smoke also passed authenticated loopback bootstrap, data persistence after app restart, and owned-service shutdown.

## Limits

These are 12 short single-language read-speech clips, not meeting audio. They do not establish bilingual meeting accuracy or glossary-prompt benefit. The bundle test does not establish Developer ID signing, notarization, Gatekeeper acceptance, physical Apple Silicon behavior, or microphone recording end to end. No battery, power, or energy was measured or inferred.

Raw per-clip benchmark output: [`speech-benchmark-intel-companion-package-2026-12-26.json`](speech-benchmark-intel-companion-package-2026-12-26.json).
