"""Evaluate a local Smaug checkout against a standard evaluator predictions.csv."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--predictions", required=True, help="Predictions CSV from an existing labeled benchmark run.")
    parser.add_argument("--model-dir", default=str(Path(__file__).resolve().parent / ".local/models/smaug_ai_image_detector"))
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--threshold", type=float, default=0.5)
    parser.add_argument("--batch-size", type=int, default=4, help="Images per batch. Each image contributes three model crops.")
    parser.add_argument("--crops", type=int, choices=[1, 3], default=3, help="Use one centre crop for faster screening or the model's default three crops.")
    args = parser.parse_args()

    predictions_path = Path(args.predictions).resolve(strict=True)
    model_dir = Path(args.model_dir).resolve(strict=True)
    output_dir = Path(args.output_dir).resolve()
    if not 0 <= args.threshold <= 1:
        parser.error("--threshold must be between 0 and 1")
    if args.batch_size < 1:
        parser.error("--batch-size must be at least 1")

    unique: dict[str, dict[str, str]] = {}
    with predictions_path.open("r", encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            if row.get("error"):
                continue
            path = row["path"]
            label = row["label"]
            if path in unique and unique[path]["label"] != label:
                raise ValueError(f"Conflicting labels for {path}")
            unique[path] = row
    records = sorted(unique.values(), key=lambda row: (int(row["label"]), row["path"].casefold()))
    if not records or {row["label"] for row in records} != {"0", "1"}:
        raise ValueError("Input CSV must contain successful predictions from both labeled classes.")
    missing = [row["path"] for row in records if not Path(row["path"]).is_file()]
    if missing:
        raise FileNotFoundError(f"{len(missing)} source images referenced by predictions.csv are unavailable.")

    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    sys.path.insert(0, str(model_dir))
    from smaug_image_detect import SmaugImageDetect
    from model_testing_and_scoring.metrics import calculate_metrics

    import torch
    device = "cuda" if torch.cuda.is_available() else "cpu"
    started = time.perf_counter()
    detector = SmaugImageDetect.from_pretrained(str(model_dir), device=device)
    model_load_seconds = time.perf_counter() - started

    results: list[dict[str, Any]] = []
    for start in range(0, len(records), args.batch_size):
        batch = records[start:start + args.batch_size]
        batch_started = time.perf_counter()
        scores = detector([row["path"] for row in batch], crops=args.crops, batch_size=16)
        if not isinstance(scores, list):
            scores = [scores]
        elapsed_ms_each = (time.perf_counter() - batch_started) * 1000.0 / len(batch)
        for row, score_value in zip(batch, scores, strict=True):
            score = float(score_value)
            if not 0.0 <= score <= 1.0:
                raise ValueError(f"Smaug returned invalid score {score} for {row['path']}")
            label = int(row["label"])
            predicted = int(score >= args.threshold)
            results.append({
                "path": row["path"],
                "sha256": row.get("sha256", ""),
                "label": label,
                "label_name": row.get("label_name", ""),
                "source_group": row.get("source_group", ""),
                "ai_score": score,
                "threshold": args.threshold,
                "predicted_label": "ai_generated" if predicted else "real",
                "correct": predicted == label,
                "batch_average_ms_per_image": round(elapsed_ms_each, 3),
                "error": "",
            })
        done = min(start + len(batch), len(records))
        print(f"Smaug: processed {done}/{len(records)}", flush=True)

    labels = [int(row["label"]) for row in results]
    scores = [float(row["ai_score"]) for row in results]
    metrics = calculate_metrics(labels, scores, args.threshold)
    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in results:
        key = f"{row['label_name']} / {row['source_group'] or '(root)'}"
        grouped.setdefault(key, []).append(row)
    group_metrics = {
        group: calculate_metrics(
            [int(row["label"]) for row in rows],
            [float(row["ai_score"]) for row in rows],
            args.threshold,
        )
        for group, rows in sorted(grouped.items())
    }
    output_dir.mkdir(parents=True, exist_ok=False)
    with (output_dir / "predictions.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(results[0]))
        writer.writeheader()
        writer.writerows(results)

    weight = model_dir / "model.safetensors"
    summary = {
        "created_utc": datetime.now(timezone.utc).isoformat(),
        "model_id": "abacusai/Smaug-AI-Image-Detector",
        "revision": "c7c95951e04a87b884a4ad479401b1128c3903bd",
        "license": "Apache-2.0",
        "model_dir": str(model_dir),
        "model_file_sha256": sha256_file(weight),
        "model_file_size_bytes": weight.stat().st_size,
        "upstream_custom_source_sha256": sha256_file(model_dir / "smaug_image_detect.py"),
        "runtime": {"device": device, "torch": torch.__version__, "model_load_seconds": model_load_seconds},
        "input_predictions_csv": str(predictions_path),
        "input_images": len(results),
        "preprocessing": f"upstream audited implementation: EXIF transpose, RGB, {args.crops} 528x528 native-resolution crop(s) after shortest-side handling; average crop logits then sigmoid",
        "crop_count": args.crops,
        "batch_size_images": args.batch_size,
        "threshold": args.threshold,
        "metrics": metrics,
        "group_metrics": group_metrics,
        "limitations": [
            "This is a whole-image AI-generation detector, not a local manipulation or face-swap detector.",
            "Scores are model outputs and are not calibrated probabilities of authenticity.",
            "Smaug runs in an isolated Python environment because the app runtime is pinned to older Torch and Transformers versions.",
            "Batch average latency is throughput divided by batch size, not individual per-image latency.",
        ],
    }
    (output_dir / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    cm = metrics["confusion_matrix"]
    report = [
        "# Smaug image-detector benchmark",
        "",
        f"- Revision: `{summary['revision']}`",
        f"- License: {summary['license']}",
        f"- Images: {metrics['sample_count']} ({metrics['class_counts']['ai_generated']} AI, {metrics['class_counts']['real']} real)",
        f"- Device: {device}; model load: {model_load_seconds:.2f} seconds",
        f"- Threshold: {args.threshold:.3f}; {args.crops} native-resolution crop(s) per image",
        f"- Balanced accuracy: {metrics['balanced_accuracy']:.4f}",
        f"- Accuracy: {metrics['accuracy']:.4f}; AI recall: {metrics['recall_ai']:.4f}; real specificity: {metrics['specificity_real']:.4f}; ROC-AUC: {metrics['roc_auc']:.4f}",
        f"- Confusion counts: {cm}",
        "",
        "Scores are evidence for a screening workflow, not proof of authenticity or source. This model does not locate manipulated regions or detect a face swap in an otherwise real image.",
        "",
        "See `summary.json` for the exact input run, file hash, model-weight hash, and runtime; `predictions.csv` contains each image score and its source-file SHA-256.",
    ]
    (output_dir / "README.md").write_text("\n".join(report) + "\n", encoding="utf-8")
    print(f"Saved Smaug report: {output_dir}")
    print(json.dumps(metrics, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
