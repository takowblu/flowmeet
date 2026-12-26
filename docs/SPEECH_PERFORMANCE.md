# Speech performance records

The recorder summarizes repeated recognition results and per-run CPU/GPU metrics. Use the same device, OS build, audio fixture, engine/model version, and foreground workload for each repetition. Do not mix physical devices and hosted runners in one summary.

Create a JSON file with one or more completed runs:

```json
{
  "results": [
    {
      "rtf": 0.82,
      "latencyMs": 220,
      "cer": 0.13,
      "cpuUserMs": 110,
      "cpuSystemMs": 12,
      "cpuTimeMs": 122,
      "cpuCoreEquivalentUtilizationPercent": 61,
      "cpuCapacitySharePercent": 15.25,
      "gpuCommandBufferTimeMs": 84,
      "gpuHelperBusyTimePercent": 42
    },
    {
      "rtf": 0.79,
      "latencyMs": 215,
      "cer": 0.12,
      "cpuTimeMs": 116,
      "cpuCapacitySharePercent": 14.5,
      "gpuCommandBufferTimeMs": null,
      "gpuHelperBusyTimePercent": null
    }
  ]
}
```

Run `node scripts/speech-performance-record.js --input run-results.json --engine whisper-native --model small-q5`. The output uses schema version 2 and includes host platform, architecture, OS release, engine/model, median and IQR for RTF, latency, CER, and each available CPU/GPU metric. Missing values remain `null`; each metric summary reports its own sample count.

CPU time is the helper's process user plus system time when available. `cpuCoreEquivalentUtilizationPercent` is CPU time divided by inference wall time and may exceed 100% when multiple cores are busy. `cpuCapacitySharePercent` additionally divides by logical processor count and is bounded to 100%. `gpuCommandBufferTimeMs` is summed Metal command-buffer time; `gpuHelperBusyTimePercent` is its share of helper inference wall time, not whole-device GPU utilization. Report unsupported metrics as unavailable.

The recorder does not collect measurements itself. The record format accepts per-run CPU/GPU time and utilization proxies only. It rejects legacy battery, power-source, watt-hour, and thermal fields; none of these proxies is converted into an energy estimate. For backend-specific instrumentation, see `scripts/run-live-whisper-benchmark.js`.

## Live Whisper benchmark inputs

`scripts/run-live-whisper-benchmark.js` defaults to Whisper language `zh` and an empty prompt. Pass `--language en` (or another supported two- or three-letter lowercase Whisper code) to select the language. To test a frozen glossary, put its exact UTF-8 text in a file and pass `--prompt-file /path/to/frozen-glossary.txt`. The runner rejects empty, invalid UTF-8, NUL-containing, or greater-than-1000-byte prompt files. It sends the prompt in the helper protocol instead of a command-line argument and records only a source-present flag, UTF-8 byte count, and SHA-256 in the output. The text and file name are not copied into benchmark JSON.

Freeze and hash the glossary before held-out scoring, keep it independent of evaluation references, use that exact file for every prompt-enabled run, and omit `--prompt-file` for the no-prompt control. These input options make a comparison reproducible; they do not make the checked-in short read-speech clips representative bilingual meeting data or prove a prompt accuracy gain.

## Paired prompt comparison

Use `scripts/compare-whisper-prompts.js` after both benchmark runs complete. The manifest must include each held-out file, reference text, audio SHA-256, and a `language` or `languageStratum` value of `zh`, `en`, or `mixed`. For older single-language manifests without that field, pass `--language-stratum zh`. The glossary JSON contains `terms`, `source`, and `predeclaredAt`; the prompt file must be exactly the text produced by joining those terms with the live prompt builder. Store the glossary, prompt, both run JSON files, and comparison output outside the repository when they contain private evaluation material.

Example for a single-language held-out run:

```sh
node scripts/compare-whisper-prompts.js \
  --baseline /private/path/no-prompt.json \
  --prompted /private/path/frozen-prompt.json \
  --manifest /private/path/heldout-manifest.json \
  --glossary /private/path/frozen-glossary.json \
  --prompt-file /private/path/frozen-glossary.txt \
  --backend cpu --split test --language-stratum zh \
  --output /private/path/prompt-comparison.json
```

The comparer verifies matching model hash, whisper.cpp revision, device, dataset records and audio hashes, references, language setting, repetition count, backend, prompt hash, and held-out split. It reports paired CER and glossary occurrence precision/recall/F1 overall and by language stratum, with CPU/GPU resource summaries from both runs. Synthetic regression tests verify pairing and stratification logic only; they are not recognition-accuracy evidence. The tool cannot prove that a human did not inspect held-out references before freezing a glossary.
