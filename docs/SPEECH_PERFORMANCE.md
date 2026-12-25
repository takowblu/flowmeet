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
