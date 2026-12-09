"""Write local, inspectable reports without copying source image files."""

from __future__ import annotations

import csv
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _write_csv(path: Path, rows: list[dict[str, Any]], columns: list[str]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def write_run_report(
    *,
    output_root: Path,
    run_id: str,
    dataset_audit: dict[str, Any],
    skipped: list[dict[str, Any]],
    model_results: list[dict[str, Any]],
    run_config: dict[str, Any],
) -> Path:
    run_dir = output_root / run_id
    run_dir.mkdir(parents=True, exist_ok=False)
    prediction_rows: list[dict[str, Any]] = []
    model_rows: list[dict[str, Any]] = []

    for result in model_results:
        model_id = result["model_id"]
        for prediction in result.get("predictions", []):
            prediction_rows.append({"model_id": model_id, **prediction})
        summary = {key: value for key, value in result.items() if key != "predictions"}
        metrics = summary.get("metrics") or {}
        cm = metrics.get("confusion_matrix", {})
        model_rows.append({
            "model_id": model_id,
            "model_name": summary.get("model_name"),
            "status": summary.get("status"),
            "device": summary.get("device"),
            "threshold": metrics.get("threshold", summary.get("threshold")),
            "sample_count": metrics.get("sample_count", 0),
            "accuracy": metrics.get("accuracy"),
            "balanced_accuracy": metrics.get("balanced_accuracy"),
            "precision_ai": metrics.get("precision_ai"),
            "recall_ai": metrics.get("recall_ai"),
            "specificity_real": metrics.get("specificity_real"),
            "f1_ai": metrics.get("f1_ai"),
            "roc_auc": metrics.get("roc_auc"),
            "average_precision": metrics.get("average_precision"),
            "true_ai": cm.get("true_ai"),
            "false_ai": cm.get("false_ai"),
            "missed_ai": cm.get("missed_ai"),
            "true_real": cm.get("true_real"),
            "load_seconds": summary.get("load_seconds"),
            "average_inference_ms": summary.get("average_inference_ms"),
            "successful_predictions": summary.get("successful_predictions"),
            "prediction_errors": summary.get("prediction_errors"),
            "artifact_sha256": json.dumps(summary.get("artifact_sha256", {}), sort_keys=True),
            "error": summary.get("error"),
        })

    prediction_columns = [
        "model_id", "path", "label", "label_name", "sha256", "ai_score", "predicted_label",
        "threshold", "correct", "inference_ms", "source_group", "error", "raw_output",
    ]
    model_columns = [
        "model_id", "model_name", "status", "device", "threshold", "sample_count", "accuracy",
        "balanced_accuracy", "precision_ai", "recall_ai", "specificity_real", "f1_ai", "roc_auc",
        "average_precision", "true_ai", "false_ai", "missed_ai", "true_real", "load_seconds",
        "average_inference_ms", "successful_predictions", "prediction_errors", "artifact_sha256", "error",
    ]
    _write_csv(run_dir / "predictions.csv", prediction_rows, prediction_columns)
    _write_csv(run_dir / "model_summary.csv", model_rows, model_columns)
    _write_csv(run_dir / "skipped_files.csv", skipped, ["path", "label_name", "reason"])

    summary = {
        "schema_version": "1.0",
        "run_id": run_id,
        "created_utc": datetime.now(timezone.utc).isoformat(),
        "scope": "still-image AI-generated versus real-image folder evaluation",
        "run_config": run_config,
        "dataset_audit": dataset_audit,
        "model_results": [{key: value for key, value in result.items() if key != "predictions"} for result in model_results],
    }
    (run_dir / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    (run_dir / "README.txt").write_text(_render_markdown(summary), encoding="utf-8")
    return run_dir


def _format_number(value: Any) -> str:
    if value is None:
        return "—"
    if isinstance(value, float):
        return f"{value:.4f}"
    return str(value)


def _render_markdown(summary: dict[str, Any]) -> str:
    audit = summary["dataset_audit"]
    lines = [
        f"# KalDrishti image evaluation: {summary['run_id']}",
        "",
        f"Created (UTC): {summary['created_utc']}",
        "",
        "> This is a benchmark result for the exact folders in this run. It does not establish universal detector accuracy, authenticity, intent, source, or legal admissibility. Model scores are uncalibrated screening scores.",
        "",
        "## Dataset",
        "",
        f"- AI-generated images scored: {audit['evaluated_counts']['ai_generated']}",
        f"- Real images scored: {audit['evaluated_counts']['real']}",
        f"- Files skipped or excluded: {audit['skipped_file_count']}",
        f"- Identical-byte conflicts across labels excluded: {audit['cross_label_duplicate_count']}",
        f"- Same-label duplicate files excluded: {audit['same_label_duplicate_count']}",
        "",
        "## Model results",
        "",
        "| Model | Status | N | Accuracy | Balanced accuracy | Precision (AI) | Recall (AI) | Specificity (real) | F1 (AI) | ROC-AUC | Avg. ms/image |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for result in summary["model_results"]:
        metrics = result.get("metrics") or {}
        lines.append("| " + " | ".join([
            str(result.get("model_name", result["model_id"])),
            str(result.get("status", "unknown")),
            _format_number(metrics.get("sample_count", 0)),
            _format_number(metrics.get("accuracy")),
            _format_number(metrics.get("balanced_accuracy")),
            _format_number(metrics.get("precision_ai")),
            _format_number(metrics.get("recall_ai")),
            _format_number(metrics.get("specificity_real")),
            _format_number(metrics.get("f1_ai")),
            _format_number(metrics.get("roc_auc")),
            _format_number(result.get("average_inference_ms")),
        ]) + " |")
    lines.extend(["", "## Confusion counts", ""])
    for result in summary["model_results"]:
        metrics = result.get("metrics") or {}
        cm = metrics.get("confusion_matrix")
        if cm:
            lines.append(f"- **{result['model_name']}** (threshold {metrics['threshold']:.3f}): correctly flagged AI {cm['true_ai']}; real images flagged AI {cm['false_ai']}; AI missed {cm['missed_ai']}; correctly labelled real {cm['true_real']}.")
        elif result.get("error"):
            lines.append(f"- **{result['model_name']}** did not produce a score: {result['error']}")
    lines.extend([
        "",
        "## Files in this run",
        "",
        "- `summary.json`: machine-readable run and model details.",
        "- `model_summary.csv`: one row per selected model.",
        "- `predictions.csv`: per-image score, prediction, hash, timing, and any error.",
        "- `skipped_files.csv`: unreadable, duplicate, or cross-label-conflicting files.",
        "",
        "Scores are model outputs, not probabilities that a specific image is authentic. Comparisons are meaningful only when the folders represent a clean, representative, non-duplicated test set that was not used to train or choose the model/threshold. Grouped results can reveal generator-specific gaps, but small groups are unstable.",
        "",
    ])
    return "\n".join(lines)
