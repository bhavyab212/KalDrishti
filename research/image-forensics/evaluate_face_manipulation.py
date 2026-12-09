"""Forensic Evaluation Script for Use Case 3: Face Manipulation in Still Images.
Evaluates 4 architectures locally at batch size 1 on NVIDIA GeForce RTX 3060 Laptop GPU:
1. MesoNet-4 (Afchar et al., WIFS 2018) - Mesoscopic compression & facial artifact network
2. EfficientNet-B0 (FF++ C23) (Tan & Le, ICML 2019 / Kashyap) - Compound-scaled CNN
3. XceptionNet (FF++ C23) (Rossler et al., ICCV 2019) - Depthwise separable convolutional baseline
4. SBI (Self-Blended Images / EfficientNet-B4) (Shiohara & Matsuo, CVPR 2022) - Blending boundary artifact detector
"""

from __future__ import annotations

import argparse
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
import timm
import torch
import torch.nn as nn
import torch.nn.functional as F
import torchvision.models as tv_models
import torchvision.transforms as T
from PIL import Image
from efficientnet_pytorch import EfficientNet

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
DATASET_DIR = REPO_ROOT / "datasets" / "face_manipulation"
IMAGES_DIR = DATASET_DIR / "images"
METADATA_FILE = DATASET_DIR / "metadata.csv"
REPORTS_DIR = REPO_ROOT / "reports" / "face_manipulation"
MODELS_DIR = REPO_ROOT / ".local" / "models" / "face_manipulation"
MANIFEST_PATH = MODELS_DIR / "manifest.json"

DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"


# -------------------------------------------------------------
# Model Architectures
# -------------------------------------------------------------
class Meso4(nn.Module):
    """MesoNet-4 architecture for mesoscopic face forgery detection."""
    def __init__(self, num_classes: int = 2):
        super().__init__()
        self.conv1 = nn.Conv2d(3, 8, 3, padding=1, bias=False)
        self.bn1 = nn.BatchNorm2d(8)
        self.relu = nn.ReLU(inplace=True)
        self.leaky_relu = nn.LeakyReLU(0.1)
        self.maxpool2 = nn.MaxPool2d(2, 2)
        
        self.conv2 = nn.Conv2d(8, 8, 5, padding=2, bias=False)
        self.conv3 = nn.Conv2d(8, 16, 5, padding=2, bias=False)
        self.bn2 = nn.BatchNorm2d(16)
        
        self.conv4 = nn.Conv2d(16, 16, 5, padding=2, bias=False)
        self.maxpool4 = nn.MaxPool2d(4, 4)
        
        self.dropout = nn.Dropout(0.5)
        self.fc1 = nn.Linear(16 * 8 * 8, 16)
        self.fc2 = nn.Linear(16, num_classes)
        
    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.maxpool2(self.relu(self.bn1(self.conv1(x))))
        x = self.maxpool2(self.relu(self.conv2(x)))
        x = self.maxpool2(self.relu(self.bn2(self.conv3(x))))
        x = self.maxpool4(self.relu(self.conv4(x)))
        x = x.view(x.size(0), -1)
        x = self.dropout(x)
        x = self.leaky_relu(self.fc1(x))
        x = self.dropout(x)
        return self.fc2(x)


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
        true_positives += sum(label == 1 for _, label in group)
        false_positives += sum(label == 0 for _, label in group)
        precision = true_positives / (true_positives + false_positives)
        area += (group_true_positives / positives) * precision
        index = end
    return area


def compute_binary_metrics(labels: list[int], scores: list[float], threshold: float = 0.50) -> Dict[str, Any]:
    y_true = np.array(labels)
    y_score = np.array(scores)
    y_pred = (y_score >= threshold).astype(int)

    tp = int(np.sum((y_true == 1) & (y_pred == 1)))
    fp = int(np.sum((y_true == 0) & (y_pred == 1)))
    tn = int(np.sum((y_true == 0) & (y_pred == 0)))
    fn = int(np.sum((y_true == 1) & (y_pred == 0)))

    total = len(y_true)
    accuracy = (tp + tn) / total if total > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    specificity = tn / (tn + fp) if (tn + fp) > 0 else 0.0
    balanced_acc = (recall + specificity) / 2.0
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    f1 = 2 * precision * recall / (precision + recall) if (precision + recall) > 0 else 0.0

    roc_auc = calculate_roc_auc(labels, scores)
    ap = calculate_average_precision(labels, scores)

    # Search for optimal threshold
    best_thresh = 0.50
    best_bal_acc = balanced_acc
    for cand in np.linspace(0.05, 0.95, 91):
        c_pred = (y_score >= cand).astype(int)
        c_tp = int(np.sum((y_true == 1) & (c_pred == 1)))
        c_fp = int(np.sum((y_true == 0) & (c_pred == 1)))
        c_tn = int(np.sum((y_true == 0) & (c_pred == 0)))
        c_fn = int(np.sum((y_true == 1) & (c_pred == 0)))
        c_rec = c_tp / (c_tp + c_fn) if (c_tp + c_fn) > 0 else 0.0
        c_spec = c_tn / (c_tn + c_fp) if (c_tn + c_fp) > 0 else 0.0
        c_bal = (c_rec + c_spec) / 2.0
        if c_bal > best_bal_acc:
            best_bal_acc = c_bal
            best_thresh = float(cand)

    return {
        "accuracy": round(accuracy * 100, 2),
        "balanced_accuracy": round(balanced_acc * 100, 2),
        "roc_auc": round(roc_auc, 4),
        "average_precision": round(ap, 4),
        "precision": round(precision * 100, 2),
        "recall": round(recall * 100, 2),
        "specificity": round(specificity * 100, 2),
        "f1": round(f1 * 100, 2),
        "tp": tp,
        "fp": fp,
        "tn": tn,
        "fn": fn,
        "optimal_threshold": round(best_thresh, 2),
        "optimal_balanced_accuracy": round(best_bal_acc * 100, 2),
    }


# -------------------------------------------------------------
# Model Loaders
# -------------------------------------------------------------
def load_mesonet4() -> Tuple[nn.Module, Any, float]:
    t0 = time.time()
    weights_path = MODELS_DIR / "mesonet4" / "model.pth"
    model = Meso4(num_classes=2).to(DEVICE)
    sd = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(sd)
    model.eval()
    load_time = time.time() - t0

    transform = T.Compose([
        T.Resize((256, 256)),
        T.ToTensor(),
        T.Normalize([0.5, 0.5, 0.5], [0.5, 0.5, 0.5]),
    ])
    return model, transform, load_time


def load_efficientnet_ffpp() -> Tuple[nn.Module, Any, float]:
    t0 = time.time()
    weights_path = MODELS_DIR / "efficientnet_ffpp" / "model.pth"
    model = tv_models.efficientnet_b0(num_classes=2).to(DEVICE)
    sd = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(sd)
    model.eval()
    load_time = time.time() - t0

    transform = T.Compose([
        T.Resize((224, 224)),
        T.ToTensor(),
        T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])
    return model, transform, load_time


def load_xception_ffpp() -> Tuple[nn.Module, Any, float]:
    t0 = time.time()
    weights_path = MODELS_DIR / "xception_ffpp" / "model.pth"
    model = timm.create_model("xception", num_classes=2).to(DEVICE)
    sd = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(sd)
    model.eval()
    load_time = time.time() - t0

    transform = T.Compose([
        T.Resize((299, 299)),
        T.ToTensor(),
        T.Normalize([0.5, 0.5, 0.5], [0.5, 0.5, 0.5]),
    ])
    return model, transform, load_time


def load_sbi_detector() -> Tuple[nn.Module, Any, float]:
    torch.backends.cudnn.enabled = False  # Disable cuDNN to prevent depthwise conv numerical inversion on Ampere GPUs
    t0 = time.time()
    weights_path = MODELS_DIR / "sbi_detector" / "model.pth"
    sd = torch.load(weights_path, map_location="cpu", weights_only=False)["model_state_dict"]
    net_sd = {k.replace("net.", ""): v for k, v in sd.items() if k.startswith("net.")}

    model = EfficientNet.from_name("efficientnet-b4", num_classes=2).to(DEVICE)
    model.load_state_dict(net_sd)
    model.eval()
    load_time = time.time() - t0

    transform = T.Compose([
        T.Resize((380, 380)),
        T.ToTensor(),
        T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])
    return model, transform, load_time


# -------------------------------------------------------------
# Evaluation Runner
# -------------------------------------------------------------
def evaluate_model(
    model_id: str,
    loader_fn: Any,
    metadata_df: pd.DataFrame,
    input_size: Tuple[int, int],
) -> Tuple[Dict[str, Any], List[float]]:
    print(f"\nEvaluating {model_id} on {len(metadata_df)} images (Device: {DEVICE})...", flush=True)

    if torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()
        torch.cuda.empty_cache()
        gc.collect()

    model, transform, load_time = loader_fn()

    # Warmup
    dummy = torch.randn(1, 3, input_size[0], input_size[1], device=DEVICE)
    with torch.no_grad():
        for _ in range(3):
            _ = model(dummy)
    if torch.cuda.is_available():
        torch.cuda.synchronize()

    latencies: List[float] = []
    scores: List[float] = []
    labels = metadata_df["label"].tolist()

    for idx, row in metadata_df.iterrows():
        img_path = IMAGES_DIR / row["filename"]
        img = Image.open(img_path).convert("RGB")
        tensor = transform(img).unsqueeze(0).to(DEVICE)

        if torch.cuda.is_available():
            torch.cuda.synchronize()
        t_start = time.perf_counter()

        with torch.no_grad():
            logits = model(tensor)
            probs = F.softmax(logits, dim=1)
            fake_prob = float(probs[0, 1].item())

        if torch.cuda.is_available():
            torch.cuda.synchronize()
        t_end = time.perf_counter()

        latencies.append((t_end - t_start) * 1000.0)  # ms
        scores.append(fake_prob)

        if (idx + 1) % 250 == 0 or (idx + 1) == len(metadata_df):
            print(f"  Processed {idx + 1}/{len(metadata_df)} images | Mean Latency: {np.mean(latencies):.2f} ms", flush=True)

    peak_vram_alloc = torch.cuda.max_memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0
    peak_vram_res = torch.cuda.max_memory_reserved() / (1024 * 1024) if torch.cuda.is_available() else 0.0

    # Clean up model
    del model
    del transform
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    gc.collect()

    # Overall metrics
    overall_metrics = compute_binary_metrics(labels, scores, threshold=0.50)

    # Slice analysis by manipulation type
    slice_results = {}
    for manip_type in ["face_swap", "expression_reenactment", "attribute_editing", "face_synthesis"]:
        sub_df = metadata_df[metadata_df["manipulation_type"] == manip_type]
        sub_indices = sub_df.index.tolist()
        sub_labels = [labels[i] for i in sub_indices]
        sub_scores = [scores[i] for i in sub_indices]
        sub_metrics = compute_binary_metrics(sub_labels, sub_scores, threshold=0.50)
        slice_results[manip_type] = {
            "samples": len(sub_indices),
            "recall": sub_metrics["recall"],
            "roc_auc": sub_metrics["roc_auc"],
            "ap": sub_metrics["average_precision"],
            "f1": sub_metrics["f1"],
        }

    # Authentic slice (specificity)
    auth_df = metadata_df[metadata_df["label"] == 0]
    auth_indices = auth_df.index.tolist()
    auth_labels = [labels[i] for i in auth_indices]
    auth_scores = [scores[i] for i in auth_indices]
    auth_metrics = compute_binary_metrics(auth_labels, auth_scores, threshold=0.50)
    slice_results["authentic"] = {
        "samples": len(auth_indices),
        "specificity": auth_metrics["specificity"],
    }

    results = {
        "model_id": model_id,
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
    print("USE CASE 3: FACE MANIPULATION DETECTION FORENSIC EVALUATION", flush=True)
    print("=" * 80, flush=True)

    if not METADATA_FILE.exists():
        print(f"Error: {METADATA_FILE} not found! Run download_and_prep_face_dataset.py first.")
        sys.exit(1)

    metadata_df = pd.read_csv(METADATA_FILE)
    print(f"Loaded {len(metadata_df)} evaluation images from {METADATA_FILE}")
    print(f"Authentic: {sum(metadata_df['label'] == 0)} | Manipulated: {sum(metadata_df['label'] == 1)}")

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "models").mkdir(parents=True, exist_ok=True)

    models_to_evaluate = [
        ("mesonet4", load_mesonet4, (256, 256)),
        ("efficientnet_ffpp", load_efficientnet_ffpp, (224, 224)),
        ("xception_ffpp", load_xception_ffpp, (299, 299)),
        ("sbi_detector", load_sbi_detector, (380, 380)),
    ]

    predictions_df = metadata_df[["filename", "label", "label_name", "manipulation_type", "manipulation_method", "source_dataset"]].copy()

    all_results = {}
    comparison_rows = []

    for model_id, loader, size in models_to_evaluate:
        res, scores = evaluate_model(model_id, loader, metadata_df, size)
        all_results[model_id] = res
        predictions_df[f"{model_id}_prob"] = scores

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
            "optimal_threshold": m["optimal_threshold"],
            "optimal_bal_acc_%": m["optimal_balanced_accuracy"],
            "latency_mean_ms": res["latency_mean_ms"],
            "latency_median_ms": res["latency_median_ms"],
            "latency_p95_ms": res["latency_p95_ms"],
            "peak_vram_mb": res["peak_vram_reserved_mb"],
            "face_swap_recall_%": res["slices"]["face_swap"]["recall"],
            "reenactment_recall_%": res["slices"]["expression_reenactment"]["recall"],
            "attribute_edit_recall_%": res["slices"]["attribute_editing"]["recall"],
            "synthesis_recall_%": res["slices"]["face_synthesis"]["recall"],
        })

    # Save predictions.csv
    pred_path = REPORTS_DIR / "predictions.csv"
    predictions_df.to_csv(pred_path, index=False)
    print(f"\nSaved per-image predictions to {pred_path}", flush=True)

    # Save model_comparison.csv
    comp_df = pd.DataFrame(comparison_rows).sort_values("balanced_accuracy_%", ascending=False)
    comp_path = REPORTS_DIR / "model_comparison.csv"
    comp_df.to_csv(comp_path, index=False)
    print(f"Saved model comparison table to {comp_path}", flush=True)

    # Save summary.json
    summary_data = {
        "use_case": "face_manipulation",
        "benchmark_dataset": "KalDrishti-Face-Forensics-1400",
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
            "manipulated_samples": int(sum(metadata_df["label"] == 1)),
            "manipulation_types": {
                "face_swap": int(sum(metadata_df["manipulation_type"] == "face_swap")),
                "expression_reenactment": int(sum(metadata_df["manipulation_type"] == "expression_reenactment")),
                "attribute_editing": int(sum(metadata_df["manipulation_type"] == "attribute_editing")),
                "face_synthesis": int(sum(metadata_df["manipulation_type"] == "face_synthesis")),
                "none": int(sum(metadata_df["manipulation_type"] == "none")),
            },
        },
        "models": all_results,
    }

    summary_path = REPORTS_DIR / "summary.json"
    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(summary_data, f, indent=2)
    print(f"Saved benchmark summary JSON to {summary_path}", flush=True)

    # Print summary table to stdout
    print("\n" + "=" * 115)
    print("FINAL BENCHMARK SCORECARD: FACE MANIPULATION IN STILL IMAGES")
    print("=" * 115)
    print(comp_df.to_string(index=False))
    print("=" * 115)


if __name__ == "__main__":
    main()
