# Speech performance records

The benchmark functions in `scripts/speech-benchmark.js` calculate CER and real-time factor from authorized audio and reviewed references. This recorder summarizes repeated result rows alongside the current host identity and optional resource readings.

Create a JSON file with one or more completed runs:

```json
{
  "results": [
    { "rtf": 0.82, "latencyMs": 220, "cer": 0.13 },
    { "rtf": 0.79, "latencyMs": 215, "cer": 0.12 }
  ],
  "metrics": {
    "cpuPercent": 34,
    "gpuPercent": null,
    "batteryPercent": 88,
    "thermalState": "nominal",
    "powerSource": "battery"
  }
}
```

Run `node scripts/speech-performance-record.js --input run-results.json --engine whisper-native --model small-q5`. The tool emits JSON containing macOS/Linux/Windows platform, architecture, OS release, engine/model, median and IQR for RTF, latency and CER, and the original run rows. Unsupported GPU, battery, power-source or thermal measurements remain `null`.

The recorder does not collect measurements by itself. Supply values only from a documented measurement procedure. Keep device, OS build, audio fixture, engine/model version, power source and foreground workload consistent between runs. Use at least five repetitions for a report and compare results within each device. Do not infer Apple Silicon results from Intel measurements. M-series hardware must be tested on an actual M-series Mac.

This record format does not establish a performance improvement. It provides a portable record for later controlled comparisons.
