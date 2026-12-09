"""Forensic Evaluation Script for Use Case 4: Image-Context and Event-Claim Verification.
Evaluates 4 multimodal architectures locally at batch size 1 on NVIDIA GeForce RTX 3060 Laptop GPU:
1. CLIP ViT-B/32 (Radford et al., ICML 2021) - Dual-encoder contrastive visual-semantic alignment
2. CLIP ViT-L/14 (Radford et al., ICML 2021) - Large dual-encoder contrastive alignment
3. BLIP ITM (Li et al., ICML 2022) - Cross-attention multimodal encoder with binary Image-Text Matching head
4. ViLT B/32 (Kim et al., ICML 2021) - Monolithic Vision-and-Language Transformer with ITM head
"""

from __future__ import annotations

import csv
import gc
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np
import pandas as pd
import torch
from PIL import Image

try:
    from adapters import create_adapter
    from registry import ModelSpec, list_models
except (ImportError, ValueError):
    from .adapters import create_adapter
    from .registry import ModelSpec, list_models

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
DATASET_DIR = REPO_ROOT / "datasets" / "context_verification"
IMAGES_DIR = DATASET_DIR / "images"
METADATA_FILE = DATASET_DIR / "metadata.csv"
REPORTS_DIR = REPO_ROOT / "reports" / "context_verification"
MODELS_DIR = REPO_ROOT / ".local" / "models" / "context_verification"
MANIFEST_PATH = MODELS_DIR / "manifest.json"

DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"


# -------------------------------------------------------------
# Metric Computation Utilities
# -------------------------------------------------------------
def calculate_roc_auc(labels: list[int], scores: list[float]) -> float:
    positives = sum(label == 1 for label in labels)
    negatives = sum(label == 0 for label in labels)
    if not positives or not negatives:
        return 0.5
    ordered = sorted(zip(scores, labels), key=lambda pair: pair[0])
    rank_sum = 0.0
    index = 0
    while index < len(ordered):
        end = index + 1
        while end < len(ordered) and ordered[end][0] == ordered[index][0]:
            end += 1
        average_rank = ((index + 1) + end) / 2.0
        rank_sum += average_rank * sum(label == 1 for _, label in ordered[index:end])
        index = end
    return (rank_sum - positives * (positives + 1) / 2.0) / (positives * negatives)


def calculate_average_precision(labels: list[int], scores: list[float]) -> float:
    positives = sum(label == 1 for label in labels)
    if not positives:
        return 0.0
    ordered = sorted(zip(scores, labels), key=lambda pair: pair[0], reverse=True)
    true_positives = 0
    false_positives = 0
    area = 0.0
    index = 0
    while index < len(ordered):
        end = index + 1
        while end < len(ordered) and ordered[end][0] == ordered[index][0]:
            end += 1
        group = ordered[index:end]
        group_true_positives = sum(label == 1 for _, label in group)
        true_positives += group_true_positives
        false_positives += sum(label == 0 for _, label in group)
        precision = true_positives / (true_positives + false_positives)
        area += (group_true_positives / positives) * precision
        index = end
    return area


def compute_binary_metrics(labels: list[int], scores: list[float], threshold: float = 0.50) -> dict[str, Any]:
    positives = sum(label == 1 for label in labels)
    negatives = sum(label == 0 for label in labels)
    total = len(labels)
    if total == 0:
        return {}

    preds = [1 if s >= threshold else 0 for s in scores]
    tp = sum(1 for p, y in zip(preds, labels) if p == 1 and y == 1)
    tn = sum(1 for p, y in zip(preds, labels) if p == 0 and y == 0)
    fp = sum(1 for p, y in zip(preds, labels) if p == 1 and y == 0)
    fn = sum(1 for p, y in zip(preds, labels) if p == 0 and y == 1)

    acc = (tp + tn) / total
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    specificity = tn / (tn + fp) if (tn + fp) > 0 else 0.0
    f1 = (2 * precision * recall) / (precision + recall) if (precision + recall) > 0 else 0.0
    bal_acc = (recall + specificity) / 2.0 if (positives > 0 and negatives > 0) else acc

    roc_auc = calculate_roc_auc(labels, scores)
    pr_auc = calculate_average_precision(labels, scores)

    # Optimal threshold search (Youden's J statistic)
    best_thresh = threshold
    best_bal_acc = bal_acc
    if positives > 0 and negatives > 0:
        sorted_scores = sorted(set(scores))
        candidates = sorted_scores[:: max(1, len(sorted_scores) // 200)]
        for t in candidates:
            c_preds = [1 if s >= t else 0 for s in scores]
            c_tp = sum(1 for p, y in zip(c_preds, labels) if p == 1 and y == 1)
            c_tn = sum(1 for p, y in zip(c_preds, labels) if p == 0 and y == 0)
            c_fp = sum(1 for p, y in zip(c_preds, labels) if p == 1 and y == 0)
            c_fn = sum(1 for p, y in zip(c_preds, labels) if p == 0 and y == 1)
            c_rec = c_tp / (c_tp + c_fn) if (c_tp + c_fn) > 0 else 0.0
            c_spec = c_tn / (c_tn + c_fp) if (c_tn + c_fp) > 0 else 0.0
            c_bal_acc = (c_rec + c_spec) / 2.0
            if c_bal_acc > best_bal_acc:
                best_bal_acc = c_bal_acc
                best_thresh = t

    return {
        "threshold": round(threshold, 4),
        "accuracy": round(acc * 100.0, 2),
        "balanced_accuracy": round(bal_acc * 100.0, 2),
        "precision": round(precision * 100.0, 2),
        "recall": round(recall * 100.0, 2),
        "specificity": round(specificity * 100.0, 2),
        "f1": round(f1 * 100.0, 2),
        "roc_auc": round(roc_auc, 4),
        "average_precision": round(pr_auc, 4),
        "optimal_threshold": round(best_thresh, 4),
        "optimal_balanced_accuracy": round(best_bal_acc * 100.0, 2),
        "confusion_matrix": {"tp": tp, "tn": tn, "fp": fp, "fn": fn},
    }


# -------------------------------------------------------------
# Model Evaluation Runner
# -------------------------------------------------------------
def evaluate_model(spec: ModelSpec, metadata_df: pd.DataFrame, default_threshold: float | None = None) -> Tuple[Dict[str, Any], List[float]]:
    thresh = float(default_threshold if default_threshold is not None else (spec.threshold if spec.threshold is not None else 0.50))
    print(f"\n{'='*70}\nEVALUATING MODEL: {spec.model_id} (Batch Size = 1 on {DEVICE}, Operating Threshold = {thresh:.4f})\n{'='*70}", flush=True)

    # Clean memory before load
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
        torch.cuda.reset_peak_memory_stats()
    gc.collect()

    t_load_start = time.perf_counter()
    adapter = create_adapter(spec, DEVICE)
    load_time = time.perf_counter() - t_load_start
    print(f"Loaded {spec.model_id} via unified adapter in {load_time:.2f}s (adapter load_seconds={adapter.load_seconds:.2f}s)", flush=True)

    latencies: List[float] = []
    scores: List[float] = []
    labels = metadata_df["label"].tolist()

    # Warmup
    dummy_img_path = IMAGES_DIR / metadata_df.iloc[0]["filename"]
    _ = adapter.predict(str(dummy_img_path), caption="warmup test claim")

    print(f"Beginning sequential inference over {len(metadata_df)} multimodal pairs...", flush=True)

    for idx, row in metadata_df.iterrows():
        img_file = IMAGES_DIR / row["filename"]
        caption = str(row["caption"])

        t_start = time.perf_counter()
        out = adapter.predict(str(img_file), caption=caption)
        t_end = time.perf_counter()

        mismatch_score = float(out["ai_score"])
        latencies.append((t_end - t_start) * 1000.0)
        scores.append(mismatch_score)

        if (idx + 1) % 300 == 0 or (idx + 1) == len(metadata_df):
            print(f"  Processed {idx + 1}/{len(metadata_df)} pairs | Mean Latency: {np.mean(latencies):.2f} ms", flush=True)

    peak_vram_alloc = torch.cuda.max_memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0
    peak_vram_res = torch.cuda.max_memory_reserved() / (1024 * 1024) if torch.cuda.is_available() else 0.0

    # Clean up adapter
    adapter.close()
    del adapter
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    gc.collect()

    # Overall metrics at operating threshold
    overall_metrics = compute_binary_metrics(labels, scores, threshold=thresh)

    # Slice analysis by swap category
    slice_results = {}
    for swap_cat in ["person_swap", "scene_swap", "semantics_text_image", "semantics_text_text"]:
        sub_df = metadata_df[metadata_df["swap_category"] == swap_cat]
        sub_indices = sub_df.index.tolist()
        sub_labels = [labels[i] for i in sub_indices]
        sub_scores = [scores[i] for i in sub_indices]
        sub_metrics = compute_binary_metrics(sub_labels, sub_scores, threshold=thresh)
        slice_results[swap_cat] = {
            "samples": len(sub_indices),
            "recall": sub_metrics.get("recall", 0.0),
            "roc_auc": sub_metrics.get("roc_auc", 0.5),
            "ap": sub_metrics.get("average_precision", 0.0),
            "f1": sub_metrics.get("f1", 0.0),
        }

    # Authentic slice (specificity / accuracy on pristine context)
    auth_df = metadata_df[metadata_df["label"] == 0]
    auth_indices = auth_df.index.tolist()
    auth_labels = [labels[i] for i in auth_indices]
    auth_scores = [scores[i] for i in auth_indices]
    auth_metrics = compute_binary_metrics(auth_labels, auth_scores, threshold=thresh)
    slice_results["authentic"] = {
        "samples": len(auth_indices),
        "specificity": auth_metrics.get("specificity", 0.0),
        "accuracy": auth_metrics.get("accuracy", 0.0),
    }

    results = {
        "model_id": spec.model_id,
        "architecture": spec.name,
        "load_time_sec": round(load_time, 3),
        "latency_mean_ms": round(float(np.mean(latencies)), 2),
        "latency_median_ms": round(float(np.median(latencies)), 2),
        "latency_p95_ms": round(float(np.percentile(latencies, 95)), 2),
        "latency_min_ms": round(float(np.min(latencies)), 2),
        "latency_max_ms": round(float(np.max(latencies)), 2),
        "peak_vram_allocated_mb": round(peak_vram_alloc, 1),
        "peak_vram_reserved_mb": round(peak_vram_res, 1),
        "metrics": overall_metrics,
        "slices": slice_results,
    }

    return results, scores


# -------------------------------------------------------------
# Main Evaluation Pipeline
# -------------------------------------------------------------
def main():
    print("=" * 80, flush=True)
    print("USE CASE 4: IMAGE-CONTEXT & EVENT-CLAIM VERIFICATION FORENSIC BENCHMARK", flush=True)
    print("=" * 80, flush=True)

    if not METADATA_FILE.exists():
        print(f"Error: {METADATA_FILE} not found! Run download_and_prep_context_dataset.py first.")
        sys.exit(1)

    metadata_df = pd.read_csv(METADATA_FILE)
    print(f"Loaded {len(metadata_df)} evaluation pairs from {METADATA_FILE}")
    print(f"Authentic: {sum(metadata_df['label'] == 0)} | Miscaptioned/Out-of-Context: {sum(metadata_df['label'] == 1)}")

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "models").mkdir(parents=True, exist_ok=True)

    models_by_id = {m.model_id: m for m in list_models()}
    target_ids = ["clip_vit_l14", "blip_itm_base", "clip_vit_b32", "vilt_b32_itm"]

    predictions_df = metadata_df[[
        "sample_id", "filename", "caption", "label", "label_name",
        "claim_type", "swap_category", "source_outlet", "topic"
    ]].copy()

    all_results = {}
    comparison_rows = []

    for model_id in target_ids:
        if model_id not in models_by_id:
            raise KeyError(f"Target model {model_id} not registered in custom_models.json or app registry.")
        spec = models_by_id[model_id]
        res, scores = evaluate_model(spec, metadata_df)
        all_results[model_id] = res
        predictions_df[f"{model_id}_mismatch_score"] = scores

        m = res["metrics"]
        comparison_rows.append({
            "model_id": model_id,
            "architecture": res.get("architecture", model_id),
            "balanced_accuracy_%": m["balanced_accuracy"],
            "roc_auc": m["roc_auc"],
            "average_precision": m["average_precision"],
            "accuracy_%": m["accuracy"],
            "precision_%": m["precision"],
            "recall_%": m["recall"],
            "specificity_%": m["specificity"],
            "f1_score_%": m["f1"],
            "default_threshold": m["threshold"],
            "optimal_threshold": m["optimal_threshold"],
            "optimal_bal_acc_%": m["optimal_balanced_accuracy"],
            "latency_mean_ms": res["latency_mean_ms"],
            "latency_median_ms": res["latency_median_ms"],
            "latency_p95_ms": res["latency_p95_ms"],
            "peak_vram_mb": res["peak_vram_reserved_mb"],
            "person_swap_recall_%": res["slices"]["person_swap"]["recall"],
            "scene_swap_recall_%": res["slices"]["scene_swap"]["recall"],
            "semantics_ti_recall_%": res["slices"]["semantics_text_image"]["recall"],
            "semantics_tt_recall_%": res["slices"]["semantics_text_text"]["recall"],
            "authentic_specificity_%": res["slices"]["authentic"]["specificity"],
        })

    # Save predictions.csv
    pred_path = REPORTS_DIR / "predictions.csv"
    predictions_df.to_csv(pred_path, index=False)
    print(f"\nSaved per-pair predictions to {pred_path}", flush=True)

    # Save model_comparison.csv
    comp_df = pd.DataFrame(comparison_rows).sort_values("balanced_accuracy_%", ascending=False)
    comp_path = REPORTS_DIR / "model_comparison.csv"
    comp_df.to_csv(comp_path, index=False)
    print(f"Saved model comparison table to {comp_path}", flush=True)

    # Save summary.json
    summary_data = {
        "use_case": "context_verification",
        "benchmark_dataset": "NewsCLIPpings-Balanced-1200",
        "evaluation_timestamp": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()),
        "hardware": {
            "device": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
            "vram_ceiling_gib": 5.5,
            "cuda_version": torch.version.cuda if torch.cuda.is_available() else "N/A",
            "torch_version": torch.__version__,
        },
        "dataset_summary": {
            "total_samples": len(metadata_df),
            "authentic_samples": int(sum(metadata_df["label"] == 0)),
            "miscaptioned_samples": int(sum(metadata_df["label"] == 1)),
            "swap_categories": {
                "authentic": int(sum(metadata_df["swap_category"] == "authentic")),
                "person_swap": int(sum(metadata_df["swap_category"] == "person_swap")),
                "scene_swap": int(sum(metadata_df["swap_category"] == "scene_swap")),
                "semantics_text_image": int(sum(metadata_df["swap_category"] == "semantics_text_image")),
                "semantics_text_text": int(sum(metadata_df["swap_category"] == "semantics_text_text")),
            },
        },
        "models": all_results,
    }

    summary_path = REPORTS_DIR / "summary.json"
    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(summary_data, f, indent=2)
    print(f"Saved benchmark summary JSON to {summary_path}", flush=True)

    # Print summary table to stdout
    print("\n" + "=" * 125)
    print("FINAL BENCHMARK SCORECARD: IMAGE-CONTEXT AND EVENT-CLAIM VERIFICATION")
    print("=" * 125)
    print(comp_df.to_string(index=False))
    print("=" * 125)


if __name__ == "__main__":
    main()
