#!/usr/bin/env python3
"""Prepare ASCEND's test split for the local Whisper benchmark.

Audio and references are written only to a caller-selected directory outside
the repository. This script never creates or edits a glossary prompt.
Requires `datasets==3.6.0` (Audio(decode=False) interface).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import tempfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


DATASET_ID = "CAiRE/ASCEND"
DATASET_URL = "https://huggingface.co/datasets/CAiRE/ASCEND"
LICENSE = "CC BY-SA 4.0"
LANGUAGES = {"zh", "en", "mixed"}
DATASET_REVISION_RE = re.compile(r"^[0-9a-f]{40}$", re.IGNORECASE)


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        description=(
            "Materialize ASCEND's speaker-disjoint test split for exploratory "
            "local code-switching ASR evaluation. Keep output outside this repo."
        )
    )
    result.add_argument("--revision", required=True, help="immutable 40-character dataset commit SHA")
    result.add_argument("--output-dir", required=True, type=Path, help="new directory outside the repository")
    return result


def require_outside_repository(output_dir: Path) -> Path:
    repo_root = Path(__file__).resolve().parents[1]
    resolved = output_dir.expanduser().resolve()
    try:
        resolved.relative_to(repo_root)
    except ValueError:
        return resolved
    raise ValueError(f"output directory must be outside the repository: {repo_root}")


def get_audio_bytes(audio: Any, index: int, datasets_cache: Path) -> bytes:
    if not isinstance(audio, dict):
        raise TypeError(f"test row {index}: audio must be a decoded=false audio mapping")
    payload = audio.get("bytes")
    if payload is not None:
        if not isinstance(payload, bytes):
            raise TypeError(f"test row {index}: audio bytes have an unexpected type")
        data = payload
    else:
        source = audio.get("path")
        if not isinstance(source, str) or not source:
            raise ValueError(f"test row {index}: audio has neither bytes nor a local path")
        source_path = Path(source).resolve()
        try:
            source_path.relative_to(datasets_cache)
        except ValueError as error:
            raise ValueError(f"test row {index}: audio path is outside the Hugging Face dataset cache") from error
        if not source_path.is_file():
            raise FileNotFoundError(f"test row {index}: decoded=false audio path is unavailable")
        data = source_path.read_bytes()

    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError(f"test row {index}: expected a non-empty RIFF/WAVE audio file")
    return data


def load_split(load_dataset: Any, Audio: Any, split: str, revision: str) -> Any:
    dataset = load_dataset(DATASET_ID, split=split, revision=revision)
    return dataset.cast_column("audio", Audio(decode=False))


def speaker_metadata(load_dataset: Any, revision: str) -> tuple[set[str], set[str]]:
    speakers: set[str] = set()
    ids: set[str] = set()
    for split in ("train", "dev"):
        rows = load_dataset(DATASET_ID, split=split, revision=revision).select_columns(
            ["id", "original_speaker_id"]
        )
        for row in rows:
            if row.get("id") is None or row.get("original_speaker_id") is None:
                raise ValueError(f"ASCEND {split} row is missing id or original_speaker_id")
            ids.add(str(row["id"]))
            speakers.add(str(row["original_speaker_id"]))
    return ids, speakers


def prepare(args: argparse.Namespace) -> dict[str, Any]:
    if not DATASET_REVISION_RE.fullmatch(args.revision):
        raise ValueError("--revision must be an immutable 40-character hexadecimal commit SHA")
    output_dir = require_outside_repository(args.output_dir)
    if output_dir.exists():
        raise FileExistsError("output directory must not already exist")
    output_dir.parent.mkdir(parents=True, exist_ok=True)

    try:
        import datasets
        from datasets import Audio, load_dataset
    except ImportError as error:
        raise RuntimeError("install the pinned dependency with: python3 -m pip install 'datasets==3.6.0'") from error
    if datasets.__version__ != "3.6.0":
        raise RuntimeError(f"datasets==3.6.0 is required; found datasets=={datasets.__version__}")
    revision = args.revision.lower()
    datasets_cache = Path(datasets.config.HF_DATASETS_CACHE).resolve()

    test_rows = load_split(load_dataset, Audio, "test", revision)
    train_dev_ids, train_dev_speakers = speaker_metadata(load_dataset, revision)

    temporary = Path(tempfile.mkdtemp(prefix="flowmeet-ascend-", dir=output_dir.parent))
    try:
        audio_dir = temporary / "audio"
        audio_dir.mkdir()
        records: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        test_speakers: set[str] = set()
        test_sessions: set[str] = set()
        language_counts: Counter[str] = Counter()

        for index, row in enumerate(test_rows, start=1):
            required_fields = ("id", "audio", "transcription", "language", "original_speaker_id", "session_id")
            if any(row.get(key) is None for key in required_fields):
                raise ValueError(f"ASCEND test row {index} is missing a required field")
            record_id = str(row["id"])
            reference = row["transcription"]
            language = str(row["language"]).lower()
            speaker = str(row["original_speaker_id"])
            session = str(row["session_id"])
            if record_id in seen_ids or record_id in train_dev_ids:
                raise ValueError(f"ASCEND split has duplicate or cross-split record id at test row {index}")
            if not isinstance(reference, str) or not reference.strip():
                raise ValueError(f"ASCEND test row {index} has an empty transcription")
            if language not in LANGUAGES:
                raise ValueError(f"ASCEND test row {index} has an unknown language label")

            data = get_audio_bytes(row["audio"], index, datasets_cache)
            file_name = f"ascend-test-{index:05d}.wav"
            (audio_dir / file_name).write_bytes(data)
            records.append(
                {
                    "file": file_name,
                    "reference": reference,
                    "bytes": len(data),
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "language": language,
                    "speaker_id": speaker,
                    "session_id": session,
                }
            )
            seen_ids.add(record_id)
            test_speakers.add(speaker)
            test_sessions.add(session)
            language_counts[language] += 1

        if not records:
            raise ValueError("ASCEND test split is empty")
        overlap = test_speakers.intersection(train_dev_speakers)
        if overlap:
            raise ValueError("ASCEND test speakers overlap train/dev; refusing to prepare held-out data")

        manifest = {
            "dataset": DATASET_ID,
            "datasetRevision": revision,
            "split": "test",
            "splitMethod": "speaker-disjoint (not meeting-disjoint)",
            "license": LICENSE,
            "attribution": "ASCEND, CAiRE/HKUST; https://huggingface.co/datasets/CAiRE/ASCEND and https://arxiv.org/abs/2112.06223.",
            "source": DATASET_URL,
            "records": records,
        }
        metadata = {
            "createdAt": datetime.now(timezone.utc).isoformat(),
            "dataset": DATASET_ID,
            "datasetRevision": revision,
            "split": "test",
            "splitMethod": "speaker-disjoint; session is not a meeting unit",
            "license": LICENSE,
            "attribution": manifest["attribution"],
            "source": DATASET_URL,
            "recordCount": len(records),
            "speakerCount": len(test_speakers),
            "sessionCount": len(test_sessions),
            "languageCounts": dict(sorted(language_counts.items())),
            "trainDevSpeakerOverlap": 0,
            "scope": "exploratory conversational code-switching proxy; not meeting or Taiwan Mandarin acceptance",
            "privacy": "Keep audio, references, hypotheses and run outputs local; do not commit them to a public repository.",
        }
        (temporary / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        (temporary / "metadata.json").write_text(
            json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        temporary.rename(output_dir)
        return metadata
    except Exception:
        shutil.rmtree(temporary, ignore_errors=True)
        raise


def main() -> int:
    args = parser().parse_args()
    try:
        metadata = prepare(args)
    except Exception as error:
        print(f"ASCEND preparation failed: {error}", file=sys.stderr)
        return 2
    summary = dict(metadata)
    summary["outputDir"] = args.output_dir.expanduser().resolve().as_posix()
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
