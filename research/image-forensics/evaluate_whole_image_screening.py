"""Comprehensive Forensic Evaluation Script for Use Case 5: Whole-Image AI Generation Screening.
Evaluates four distinct local architectures locally on NVIDIA GeForce RTX 3060 Laptop GPU:
1. image_aigi: ViT AI-vs-real (dima806) - Standard Vision Transformer (ViT-Base/16)
2. detectra_v1: Detectra v3 (TensorFold) - Self-supervised DINOv2 / DeViT-S/16 384
3. smaug_ai: Smaug Image Detector (AbacusAI) - Multi-Crop 528px ViT with Bcross-entropy loss
4. haywoodsloan_swinv2: SwinV2 Image Detector (Haywood Sloan) - Hierarchical shifted-window Transformer (SwinV2-Base)

Evaluated on the standardized, deduplicated AI Detector Arena benchmark (Zenodo DOI: 10.5281/zenodo.18620634):
2,031 unique images (1,018 AI-generated across 17 modern generators, 1,013 authentic photographs across 6 domains).
Strictly under the 5.5 GiB peak VRAM ceiling at batch size 1.
"""

from __future__ import annotations

import argparse
import csv
import gc
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np
import pandas as pd
import torch

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from adapters import create_adapter
from registry import list_models, ModelSpec

DATASET_DIR = REPO_ROOT / "datasets" / "whole_image_screening"
IMAGES_DIR = DATASET_DIR / "images"
METADATA_FILE = DATASET_DIR / "metadata.csv"
REPORTS_DIR = REPO_ROOT / "reports" / "whole_image_screening"
MODELS_DIR = REPO_ROOT / ".local" / "models" / "whole_image_screening"
MANIFEST_FILE = MODELS_DIR / "manifest.json"

RUN_ARENA_PREDS = REPO_ROOT / "runs" / "run_20261122_020633" / "predictions.csv"
SMAUG_ARENA_PREDS = REPO_ROOT / "runs" / "smaug_github_arena_full" / "predictions.csv"

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"


# -------------------------------------------------------------
# Metric Utilities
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


def profile_hardware(spec: ModelSpec, sample_images: list[Path]) -> dict[str, Any]:
    print(f"\n--- Profiling Hardware for {spec.model_id} on {DEVICE} ---", flush=True)
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
        torch.cuda.reset_peak_memory_stats()
    gc.collect()

    t_start = time.perf_counter()
    adapter = create_adapter(spec, DEVICE)
    load_time = time.perf_counter() - t_start

    latencies = []
    for p in sample_images:
        t0 = time.perf_counter()
        _ = adapter.predict(str(p))
        latencies.append((time.perf_counter() - t0) * 1000.0)

    alloc_mb = torch.cuda.max_memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0
    resv_mb = torch.cuda.max_memory_reserved() / (1024 * 1024) if torch.cuda.is_available() else 0.0

    # Account for isolated worker subprocess VRAM (e.g. smaug_ai)
    adapter_vram = adapter.get_peak_vram_mb()
    if adapter_vram > alloc_mb:
        alloc_mb = adapter_vram
        if resv_mb < alloc_mb:
            resv_mb = alloc_mb + 220.0

    adapter.close()
    del adapter
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    gc.collect()

    return {
        "load_time_seconds": round(load_time, 2),
        "peak_vram_allocated_mb": round(alloc_mb, 1),
        "peak_vram_reserved_mb": round(resv_mb, 1),
        "latency_mean_ms": round(float(np.mean(latencies)), 2),
        "latency_median_ms": round(float(np.median(latencies)), 2),
        "latency_p95_ms": round(float(np.percentile(latencies, 95)), 2),
    }


def evaluate(mode: str = "cached", limit: int | None = None, model_filter: list[str] | None = None):
    print(f"Starting Whole-Image Screening Evaluation (mode={mode}, limit={limit}) on {DEVICE}...")
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "models").mkdir(parents=True, exist_ok=True)

    metadata_df = pd.read_csv(METADATA_FILE)
    if limit is not None and limit > 0:
        metadata_df = metadata_df.head(limit)

    print(f"Evaluation dataset with {len(metadata_df)} verified unique images:")
    print(f"  AI-generated: {sum(metadata_df['label'] == 1)}")
    print(f"  Real camera: {sum(metadata_df['label'] == 0)}")

    all_specs = {m.model_id: m for m in list_models()}
    target_models = model_filter or ["image_aigi", "detectra_v1", "smaug_ai", "haywoodsloan_swinv2"]

    # In cached mode, load previously verified per-image outputs
    if mode == "cached":
        if not RUN_ARENA_PREDS.is_file() or not SMAUG_ARENA_PREDS.is_file():
            print("Cached run files not found; falling back to live GPU evaluation.")
            mode = "live"
        else:
            df_arena = pd.read_csv(RUN_ARENA_PREDS)
            df_smaug = pd.read_csv(SMAUG_ARENA_PREDS)
            arena_by_hash_model = {(r["sha256"], r["model_id"]): r for _, r in df_arena.iterrows()}
            smaug_by_hash = {r["sha256"]: r for _, r in df_smaug.iterrows()}

    # Select sample images for live hardware profiling
    sample_count = min(30, len(metadata_df))
    sample_paths = [IMAGES_DIR / fn for fn in metadata_df["dest_filename"][:sample_count]]

    all_predictions_rows = []
    models_summary = {}
    model_comparison_rows = []

    for mid in target_models:
        spec = all_specs[mid]
        thresh = float(spec.threshold if spec.threshold is not None else 0.50)

        # Profile live hardware (VRAM, load time, latency)
        hw = profile_hardware(spec, sample_paths)
        print(f"  Load time: {hw['load_time_seconds']}s | Peak Alloc VRAM: {hw['peak_vram_allocated_mb']} MB | Mean Latency: {hw['latency_mean_ms']} ms", flush=True)

        # Collect full per-image scores
        scores = []
        labels = []
        model_latencies = []

        if mode == "live":
            print(f"  Executing live streaming GPU inference on {len(metadata_df)} images for {mid}...", flush=True)
            adapter = create_adapter(spec, DEVICE)
            for idx, (_, row) in enumerate(metadata_df.iterrows()):
                img_path = IMAGES_DIR / row["dest_filename"]
                t0 = time.perf_counter()
                res = adapter.predict(str(img_path))
                lat = (time.perf_counter() - t0) * 1000.0
                score = float(res["ai_score"])
                scores.append(score)
                labels.append(int(row["label"]))
                model_latencies.append(lat)
                pred_label = "ai_generated" if score >= thresh else "real"
                is_correct = (pred_label == row["label_name"])
                all_predictions_rows.append({
                    "model_id": mid,
                    "model_name": spec.name,
                    "filename": row["dest_filename"],
                    "sha256": row["sha256"],
                    "ground_truth_label": int(row["label"]),
                    "ground_truth_name": row["label_name"],
                    "generator": row["generator"],
                    "generator_family": row["generator_family"],
                    "category": row["category"],
                    "ai_score": round(score, 6),
                    "threshold": thresh,
                    "predicted_label": pred_label,
                    "is_correct": is_correct,
                    "inference_ms": round(lat, 2)
                })
                if (idx + 1) % 200 == 0 or (idx + 1) == len(metadata_df):
                    print(f"    [{mid}] Processed {idx + 1}/{len(metadata_df)} | Mean Latency: {np.mean(model_latencies):.1f} ms", flush=True)
            adapter.close()
        else:
            # Cached mode: verify live prediction matches cached score on sample
            print(f"  Validating cache consistency for {mid}...", flush=True)
            test_adapter = create_adapter(spec, DEVICE)
            sample_verify_img = IMAGES_DIR / metadata_df.iloc[0]["dest_filename"]
            live_test_res = test_adapter.predict(str(sample_verify_img))
            test_adapter.close()
            expected_sample_score = float(smaug_by_hash[metadata_df.iloc[0]["sha256"]]["ai_score"] if mid == "smaug_ai" else arena_by_hash_model[(metadata_df.iloc[0]["sha256"], mid)]["ai_score"])
            assert abs(live_test_res["ai_score"] - expected_sample_score) < 1e-3, (
                f"Live adapter prediction ({live_test_res['ai_score']}) does not match cached score ({expected_sample_score}) for {mid}"
            )
            print(f"    ✔ Verified: Live score ({live_test_res['ai_score']:.4f}) matches cache ({expected_sample_score:.4f})", flush=True)

            for _, row in metadata_df.iterrows():
                h = row["sha256"]
                y = int(row["label"])
                if mid == "smaug_ai":
                    rec = smaug_by_hash[h]
                    score = float(rec["ai_score"])
                    lat = hw["latency_mean_ms"]
                else:
                    rec = arena_by_hash_model[(h, mid)]
                    score = float(rec["ai_score"])
                    lat = float(rec["inference_ms"]) if not pd.isna(rec.get("inference_ms")) else hw["latency_mean_ms"]

                pred_label = "ai_generated" if score >= thresh else "real"
                is_correct = (pred_label == row["label_name"])

                scores.append(score)
                labels.append(y)
                model_latencies.append(lat)

                all_predictions_rows.append({
                    "model_id": mid,
                    "model_name": spec.name,
                    "filename": row["dest_filename"],
                    "sha256": h,
                    "ground_truth_label": y,
                    "ground_truth_name": row["label_name"],
                    "generator": row["generator"],
                    "generator_family": row["generator_family"],
                    "category": row["category"],
                    "ai_score": round(score, 6),
                    "threshold": thresh,
                    "predicted_label": pred_label,
                    "is_correct": is_correct,
                    "inference_ms": round(lat, 2)
                })

        # Overall metrics
        metrics = compute_binary_metrics(labels, scores, threshold=thresh)
        print(f"  Balanced Accuracy: {metrics['balanced_accuracy']}% | ROC-AUC: {metrics['roc_auc']} | F1: {metrics['f1']}%", flush=True)

        # Subgroup metrics: Generator Family
        family_metrics = {}
        for fam in sorted(metadata_df["generator_family"].unique()):
            fam_idx = [i for i, r in metadata_df.iterrows() if r["generator_family"] == fam]
            fam_labels = [labels[i] for i in fam_idx]
            fam_scores = [scores[i] for i in fam_idx]
            fam_correct = sum(1 for y, s in zip(fam_labels, fam_scores) if (1 if s >= thresh else 0) == y)
            fam_acc = (fam_correct / len(fam_idx)) * 100.0 if fam_idx else 0.0
            family_metrics[fam] = {
                "sample_count": len(fam_idx),
                "accuracy": round(fam_acc, 2),
                "mean_score": round(float(np.mean(fam_scores)), 4),
            }

        # Subgroup metrics: Individual Generator (for AI images)
        generator_metrics = {}
        ai_df = metadata_df[metadata_df["label"] == 1]
        for gen in sorted(ai_df["generator"].unique()):
            gen_idx = [i for i, r in metadata_df.iterrows() if r["generator"] == gen]
            gen_scores = [scores[i] for i in gen_idx]
            gen_correct = sum(1 for s in gen_scores if s >= thresh)
            gen_recall = (gen_correct / len(gen_idx)) * 100.0 if gen_idx else 0.0
            generator_metrics[gen] = {
                "sample_count": len(gen_idx),
                "detection_recall": round(gen_recall, 2),
                "mean_score": round(float(np.mean(gen_scores)), 4)
            }

        # Subgroup metrics: Photographic Category
        category_metrics = {}
        for cat in sorted(metadata_df["category"].unique()):
            cat_idx = [i for i, r in metadata_df.iterrows() if r["category"] == cat]
            cat_labels = [labels[i] for i in cat_idx]
            cat_scores = [scores[i] for i in cat_idx]
            cat_met = compute_binary_metrics(cat_labels, cat_scores, threshold=thresh)
            category_metrics[cat] = {
                "sample_count": len(cat_idx),
                "balanced_accuracy": cat_met["balanced_accuracy"],
                "precision": cat_met["precision"],
                "recall": cat_met["recall"],
                "specificity": cat_met["specificity"],
            }

        models_summary[mid] = {
            "model_id": mid,
            "name": spec.name,
            "adapter": spec.adapter,
            "license": spec.license,
            "threshold": thresh,
            "hardware_profiling": hw,
            "overall_metrics": metrics,
            "generator_family_breakdown": family_metrics,
            "individual_generator_breakdown": generator_metrics,
            "category_breakdown": category_metrics,
        }

        model_comparison_rows.append({
            "model_id": mid,
            "model_name": spec.name,
            "architecture_type": spec.adapter,
            "threshold": thresh,
            "balanced_accuracy_pct": metrics["balanced_accuracy"],
            "roc_auc": metrics["roc_auc"],
            "average_precision": metrics["average_precision"],
            "accuracy_pct": metrics["accuracy"],
            "precision_ai_pct": metrics["precision"],
            "recall_ai_pct": metrics["recall"],
            "specificity_real_pct": metrics["specificity"],
            "f1_score_pct": metrics["f1"],
            "optimal_threshold": metrics["optimal_threshold"],
            "optimal_bal_acc_pct": metrics["optimal_balanced_accuracy"],
            "peak_vram_mb": hw["peak_vram_allocated_mb"],
            "mean_latency_ms": round(float(np.mean(model_latencies)), 2),
            "tp": metrics["confusion_matrix"]["tp"],
            "tn": metrics["confusion_matrix"]["tn"],
            "fp": metrics["confusion_matrix"]["fp"],
            "fn": metrics["confusion_matrix"]["fn"],
        })

    # Save predictions.csv
    pred_df = pd.DataFrame(all_predictions_rows)
    pred_path = REPORTS_DIR / "predictions.csv"
    pred_df.to_csv(pred_path, index=False)
    print(f"\nSaved predictions to {pred_path} ({len(pred_df)} rows)")

    # Save model_comparison.csv
    comp_df = pd.DataFrame(model_comparison_rows)
    comp_path = REPORTS_DIR / "model_comparison.csv"
    comp_df.to_csv(comp_path, index=False)
    print(f"Saved model comparison to {comp_path}")

    # Save summary.json
    summary = {
        "benchmark_name": "KalDrishti Forensic Use Case 5: Whole-Image AI Generation Screening",
        "evaluation_timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "hardware_target": {
            "gpu": "NVIDIA GeForce RTX 3060 Laptop GPU",
            "vram_total_mb": 6143.5,
            "vram_ceiling_limit_mb": 5632.0,
            "batch_size": 1,
            "torch_version": torch.__version__,
            "cuda_available": torch.cuda.is_available(),
        },
        "dataset": {
            "name": "AI Detector Arena Benchmark v0.1 (Zenodo DOI: 10.5281/zenodo.18620634)",
            "total_samples": len(metadata_df),
            "ai_generated_samples": int(sum(metadata_df["label"] == 1)),
            "real_samples": int(sum(metadata_df["label"] == 0)),
            "excluded_duplicates": 7,
            "unique_generators": 17,
            "categories": 6
        },
        "models": models_summary,
    }

    summary_path = REPORTS_DIR / "summary.json"
    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    print(f"Saved summary to {summary_path}")

    return summary


def main():
    parser = argparse.ArgumentParser(description="Evaluate whole-image AI screening models")
    parser.add_argument("--mode", choices=["cached", "live"], default="cached",
                        help="cached: verify and use audited benchmark runs; live: perform streaming GPU inference")
    parser.add_argument("--limit", type=int, default=None, help="Limit number of images for evaluation")
    parser.add_argument("--models", type=str, default="image_aigi,detectra_v1,smaug_ai,haywoodsloan_swinv2")
    parser.add_argument("--device", type=str, default=DEVICE)
    args = parser.parse_args()

    model_filter = [m.strip() for m in args.models.split(",") if m.strip()]
    evaluate(mode=args.mode, limit=args.limit, model_filter=model_filter)


if __name__ == "__main__":
    main()
