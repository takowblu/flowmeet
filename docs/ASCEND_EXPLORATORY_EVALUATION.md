# ASCEND exploratory code-switching evaluation

ASCEND can provide a supplementary conversational code-switching proxy for issue #20. It contains Hong Kong one-to-one conversations, not Taiwanese Mandarin meetings or multi-speaker meeting recordings. Results from it cannot satisfy meeting-quality acceptance or establish product accuracy for Flowmeet.

The dataset card lists CC BY-SA 4.0 and documents the train/dev/test speaker-disjoint split. Use an immutable dataset commit SHA and keep all downloaded audio, references, hypotheses, prompts, and benchmark JSON outside the repository. Do not put source audio or transcript text in a public issue, pull request, or repository.

## Prepare the test split

The exporter requires Python 3 and exactly `datasets==3.6.0`. It reads train/dev IDs and speaker IDs to verify separation, then writes only test audio and references into its output directory. Hugging Face may cache source split files locally while loading those columns; the script does not export train/dev audio or transcript content. It does not create a prompt or print reference text.

```sh
python3 -m pip install 'datasets==3.6.0'
python3 scripts/prepare-ascend-benchmark.py \
  --revision <immutable-40-character-dataset-commit> \
  --output-dir /absolute/path/outside/flowmeet/ascend-test
```

The new output directory contains `audio/`, a runner-compatible `manifest.json`, and `metadata.json`. The manifest records local references and hashes and includes the dataset license and split provenance. The test split is speaker-disjoint, not meeting-disjoint. The exporter refuses a dataset revision that is not a full commit SHA, duplicate or overlapping IDs, overlapping speakers, missing fields, unsupported language labels, invalid WAV bytes, and audio paths outside the configured Hugging Face dataset cache.

## Freeze the prompt before evaluation

Prepare one glossary prompt from train/dev material without opening the test references. Save it outside the repository, record its creation time and SHA-256, and do not revise it after inspecting test results. The scorer can validate the recorded timestamp and split fields, but cannot prove that a person did not previously inspect the test references.

Run the same test manifest twice using the same helper, model, whisper.cpp revision, language setting, repetition count, and backend settings. Omit `--prompt-file` for the baseline; pass the frozen prompt for the paired run. Keep both output JSON files local. Compare them with the paired, stratified tool:

```sh
node scripts/compare-whisper-prompts.js \
  --baseline /absolute/path/outside/flowmeet/ascend-no-prompt.json \
  --prompted /absolute/path/outside/flowmeet/ascend-frozen-prompt.json \
  --manifest /absolute/path/outside/flowmeet/ascend-test/manifest.json \
  --glossary /absolute/path/outside/flowmeet/frozen-glossary.json \
  --prompt-file /absolute/path/outside/flowmeet/frozen-glossary.txt \
  --backend cpu --split test \
  --output /absolute/path/outside/flowmeet/ascend-cpu-prompt-comparison.json
```

Repeat with `--backend metal` when Metal is available. The tool verifies paired file hashes, references, run settings, and frozen prompt hash, then reports per-record CER and glossary occurrence precision/recall/F1 overall and by the manifest's `zh`, `en`, and `mixed` labels. It also carries through CPU/GPU time and utilization proxies from each run. Do not infer energy use from these metrics.

Even a clean paired result remains exploratory because the corpus is not meeting audio and does not represent Taiwan Mandarin or multi-speaker meeting conditions. A separate explicitly authorized, de-identified, meeting-split corpus is still required for product acceptance.

Source: [ASCEND dataset card](https://huggingface.co/datasets/CAiRE/ASCEND) and its linked publication. License terms do not by themselves establish participant permission for a distinct product evaluation purpose; review the source consent and applicable access terms before use.
