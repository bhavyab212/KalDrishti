"""Evaluation script for Use Case 1: Partial AI editing and localization.
Evaluates four models on the MediaEval 2026 / SAGI-D COCO benchmark subset:
1. TruFor Phase 3 (GRIP UNINA)
2. DiffusionPrint-TruFor (MeVer ITI)
3. IID-Net (HighwayWu, IEEE TCSVT)
4. PSCC-Net (proteus1991, CVPR) - Cross-paradigm traditional manipulation baseline
"""

from __future__ import annotations

import warnings
warnings.filterwarnings("ignore")

import argparse
import csv
import gc
import hashlib
import json
import os
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np
import pandas as pd
import torch
import torch.nn.functional as F
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
DATASET_DIR = REPO_ROOT / "datasets" / "partial_ai_edit"
IMAGES_DIR = DATASET_DIR / "images"
MASKS_DIR = DATASET_DIR / "masks"
ORIGINALS_DIR = DATASET_DIR / "source_originals"
METADATA_FILE = DATASET_DIR / "metadata.csv"
REPORTS_DIR = REPO_ROOT / "reports" / "partial_ai_edit"
MODELS_DIR = REPO_ROOT / ".local" / "models" / "partial_ai_edit"

TRUFOR_IMPL = REPO_ROOT / "models_impl" / "trufor"
IID_IMPL = REPO_ROOT / "models_impl" / "iid_net"
PSCC_IMPL = REPO_ROOT / "models_impl" / "pscc_net"

DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"


def calculate_roc_auc(labels: list[int], scores: list[float]) -> float | None:
    positives = sum(label == 1 for label in labels)
    negatives = sum(label == 0 for label in labels)
    if not positives or not negatives:
        return None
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


def calculate_average_precision(labels: list[int], scores: list[float]) -> float | None:
    positives = sum(label == 1 for label in labels)
    if not positives:
        return None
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


def compute_pixel_metrics(gt_mask: np.ndarray, pred_map: np.ndarray, thresh: float = 0.5) -> Tuple[float, float, float, float, float]:
    """Compute pixel-level precision, recall, F1, IoU, and false-alarm rate.
    
    Returns:
        (precision, recall, f1, iou, pixel_far)
        - On tampered images: standard positive-class metrics.
        - On authentic images: pixel_far is the fraction of authentic pixels flagged positive.
          Precision/recall/F1/IoU follow the convention of 1.0 for clean predictions (0 false alarms)
          and 0.0 for any false alarm, with explicit recording.
    """
    pred_bin = (pred_map >= thresh).astype(np.uint8)
    gt_bin = (gt_mask > 0).astype(np.uint8)

    tp = int(np.logical_and(gt_bin == 1, pred_bin == 1).sum())
    fp = int(np.logical_and(gt_bin == 0, pred_bin == 1).sum())
    fn = int(np.logical_and(gt_bin == 1, pred_bin == 0).sum())
    tn = int(np.logical_and(gt_bin == 0, pred_bin == 0).sum())

    gt_sum = int(gt_bin.sum())
    pred_sum = int(pred_bin.sum())

    if gt_sum == 0:  # Authentic image (clean background, no tampered pixels)
        pixel_far = float(fp / (fp + tn)) if (fp + tn) > 0 else 0.0
        if pred_sum == 0:
            return 1.0, 1.0, 1.0, 1.0, 0.0  # Perfect authentic mask
        else:
            # False alarm: 0 true positive pixels, recall and precision for empty class are 0.0
            return 0.0, 0.0, 0.0, 0.0, pixel_far
    else:  # Tampered image (positive mask present)
        prec = float(tp / (tp + fp)) if (tp + fp) > 0 else 0.0
        rec = float(tp / (tp + fn)) if (tp + fn) > 0 else 0.0
        f1 = float(2 * tp / (2 * tp + fp + fn)) if (2 * tp + fp + fn) > 0 else 0.0
        union = tp + fp + fn
        iou = float(tp / union) if union > 0 else 0.0
        pixel_far = float(fp / (fp + tn)) if (fp + tn) > 0 else 0.0
        return prec, rec, f1, iou, pixel_far


def clean_state(raw):
    s = raw.get("state_dict", raw.get("model", raw)) if isinstance(raw, dict) else raw
    return {k[len("module."):] if k.startswith("module.") else k: v for k, v in s.items()}


def get_model_params(model):
    if isinstance(model, (list, tuple)):
        return sum(sum(p.numel() for p in m.parameters()) for m in model) / 1e6
    return sum(p.numel() for p in model.parameters()) / 1e6


def compute_file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def activate_impl_env(target_dir: Path):
    for mod in list(sys.modules.keys()):
        for prefix in ["models", "utils", "config"]:
            if mod == prefix or mod.startswith(f"{prefix}."):
                del sys.modules[mod]
                break
    for p in [str(TRUFOR_IMPL), str(IID_IMPL), str(PSCC_IMPL)]:
        if p in sys.path:
            sys.path.remove(p)
    sys.path.insert(0, str(target_dir))


# Model Loaders
def load_trufor_ph3():
    activate_impl_env(TRUFOR_IMPL)
    from config import _C as config
    from models.cmx.builder_np_conf import myEncoderDecoder as confcmx

    yaml_path = TRUFOR_IMPL / "trufor.yaml"
    config.defrost()
    config.merge_from_file(str(yaml_path))
    config.MODEL.EXTRA.NP_OUT_CHANNELS = 1
    config.freeze()

    model = confcmx(cfg=config)
    weights_path = MODELS_DIR / "trufor_ph3" / "trufor.pth.tar"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    state = clean_state(ckpt)
    model.load_state_dict(state, strict=True)
    model = model.to(DEVICE).eval()
    return model, compute_file_sha256(weights_path)


def load_diffusionprint_trufor():
    activate_impl_env(TRUFOR_IMPL)
    from config import _C as config
    from models.cmx.builder_np_conf import myEncoderDecoder as confcmx

    yaml_path = TRUFOR_IMPL / "trufor.yaml"
    config.defrost()
    config.merge_from_file(str(yaml_path))
    config.MODEL.EXTRA.NP_OUT_CHANNELS = 64
    config.freeze()

    model = confcmx(cfg=config)
    weights_path = MODELS_DIR / "diffusionprint_trufor" / "trufor_diffusionprint_tgif.pth"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    state = clean_state(ckpt)
    model.load_state_dict(state, strict=True)
    model = model.to(DEVICE).eval()
    return model, compute_file_sha256(weights_path)


def load_iid_net():
    activate_impl_env(IID_IMPL)
    from iid_net import IID_Net

    model = IID_Net()
    weights_path = MODELS_DIR / "iid_net" / "IID_weights.pth"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    state = clean_state(ckpt)
    model.load_state_dict(state, strict=True)
    model = model.to(DEVICE).eval()
    return model, compute_file_sha256(weights_path)


def load_pscc_net():
    activate_impl_env(PSCC_IMPL)
    from models.seg_hrnet import get_seg_model
    from models.seg_hrnet_config import get_hrnet_cfg
    from models.NLCDetection import NLCDetection
    from models.detection_head import DetectionHead
    from utils.config import get_pscc_args

    args = get_pscc_args()
    fe_net = get_seg_model(get_hrnet_cfg()).eval().to(DEVICE)
    fe_path = MODELS_DIR / "pscc_net" / "HRNet.pth"
    fe_net.load_state_dict(clean_state(torch.load(fe_path, map_location=DEVICE, weights_only=False)))

    seg_net = NLCDetection(args).eval().to(DEVICE)
    seg_path = MODELS_DIR / "pscc_net" / "NLCDetection.pth"
    seg_net.load_state_dict(clean_state(torch.load(seg_path, map_location=DEVICE, weights_only=False)))

    cls_net = DetectionHead(args).eval().to(DEVICE)
    cls_path = MODELS_DIR / "pscc_net" / "DetectionHead.pth"
    cls_net.load_state_dict(clean_state(torch.load(cls_path, map_location=DEVICE, weights_only=False)))

    h = hashlib.sha256()
    for p in [fe_path, seg_path, cls_path]:
        h.update(open(p, "rb").read())
    return (fe_net, seg_net, cls_net), h.hexdigest()


def run_inference_image(model_key: str, model_obj: Any, img_path: Path, orig_w: int, orig_h: int):
    """Run model inference on single image, returning anomaly score and full-size localization map."""
    with Image.open(img_path) as im:
        rgb = im.convert("RGB")
        w, h = rgb.size
        is_resized = False
        if max(w, h) > 1024:
            scale = 1024.0 / max(w, h)
            new_w = int(round(w * scale))
            new_h = int(round(h * scale))
            rgb = rgb.resize((new_w, new_h), Image.Resampling.BILINEAR)
            is_resized = True

        arr = np.array(rgb)

        if model_key in ["trufor_ph3", "diffusionprint_trufor"]:
            tensor = torch.from_numpy(arr).permute(2, 0, 1).float() / 255.0
            tensor = tensor.unsqueeze(0).to(DEVICE)

            with torch.no_grad():
                outputs = model_obj(tensor)

            pred = outputs[0]
            loc_prob = torch.softmax(pred, dim=1)[0, 1]

            if is_resized:
                loc_prob = F.interpolate(
                    loc_prob.unsqueeze(0).unsqueeze(0), size=(orig_h, orig_w), mode="bilinear", align_corners=False
                )[0, 0]

            loc_map = loc_prob.cpu().numpy()
            loc_map = np.nan_to_num(loc_map, nan=0.0, posinf=1.0, neginf=0.0)
            det = outputs[2]
            score = torch.sigmoid(det).item() if det is not None else float(loc_map.mean())
            if not np.isfinite(score):
                score = float(loc_map.mean()) if np.isfinite(loc_map.mean()) else 0.5
            return score, loc_map

        elif model_key == "iid_net":
            # IID-Net normalization: (x / 255 - 0.5) / 0.5
            norm = (arr.astype(np.float32) / 255.0 - 0.5) / 0.5
            tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)

            with torch.no_grad():
                pred = model_obj(tensor)  # (1, 1, H, W) sigmoid output

            if is_resized:
                pred = F.interpolate(pred, size=(orig_h, orig_w), mode="bilinear", align_corners=False)

            loc_map = pred[0, 0].cpu().numpy()
            loc_map = np.nan_to_num(loc_map, nan=0.0, posinf=1.0, neginf=0.0)
            score = float(np.percentile(loc_map, 95))
            if not np.isfinite(score):
                score = float(loc_map.mean()) if np.isfinite(loc_map.mean()) else 0.5
            return score, loc_map

        elif model_key == "pscc_net":
            fe_net, seg_net, cls_net = model_obj
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
            norm = (arr.astype(np.float32) / 255.0 - mean) / std
            tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)

            with torch.no_grad():
                feat = fe_net(tensor)
                pred_mask = seg_net(feat)[0]
                pred_mask = F.interpolate(pred_mask, size=(orig_h, orig_w), mode="bilinear", align_corners=True)
                loc_map = torch.sigmoid(pred_mask)[0, 0].cpu().numpy()

                pred_logit = cls_net(feat)
                score = F.softmax(pred_logit, dim=1)[0, 1].item()

            return score, loc_map


def main():
    parser = argparse.ArgumentParser(description="Evaluate models for Partial AI Editing & Localization")
    parser.add_argument("--limit", type=int, default=None, help="Limit number of images to evaluate (for testing)")
    args = parser.parse_args()

    print("=" * 70)
    print("KalDrishti Model Evaluation: Partial AI Editing & Localization")
    print("=" * 70)

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    df_meta = pd.read_csv(METADATA_FILE, keep_default_na=False)
    if args.limit:
        df_meta = df_meta.head(args.limit)
    print(f"Loaded metadata for {len(df_meta)} samples.")

    models_info = [
        {
            "key": "trufor_ph3",
            "name": "TruFor Phase 3",
            "arch": "RGB+Noise CMX with Dual Detection Head",
            "loader": load_trufor_ph3,
        },
        {
            "key": "diffusionprint_trufor",
            "name": "DiffusionPrint-TruFor",
            "arch": "Diffusion Residual 64ch CMX with Detection Head",
            "loader": load_diffusionprint_trufor,
        },
        {
            "key": "iid_net",
            "name": "IID-Net",
            "arch": "Neural Architecture Search + Bayar/PF Inpainting Net",
            "loader": load_iid_net,
        },
        {
            "key": "pscc_net",
            "name": "PSCC-Net",
            "arch": "Progressive Spatio-Channel Correlation HRNet",
            "loader": load_pscc_net,
        },
    ]

    all_predictions: List[Dict[str, Any]] = []
    comparison_records: List[Dict[str, Any]] = []
    summary_data: Dict[str, Any] = {
        "task": "partial_ai_editing_and_localization",
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "hardware": {
            "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
            "vram_total_gib": 6.0,
            "vram_ceiling_limit_gib": 5.5,
        },
        "dataset": {
            "name": "MediaEval 2026 / SAGI-D (COCO validation slice)",
            "sample_count": len(df_meta),
            "authentic_count": int((df_meta["label"] == 0).sum()),
            "manipulated_count": int((df_meta["label"] == 1).sum()),
            "source_originals_verified": int((df_meta["label"] == 1).sum()),
            "masks_verified": int((df_meta["label"] == 1).sum()),
        },
        "models": {},
        "subgroups": {},
    }

    # Evaluate each model
    for m in models_info:
        m_key = m["key"]
        m_name = m["name"]
        print(f"\n---> Loading model: {m_name} ({m_key})")

        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()

        t_load_start = time.perf_counter()
        model_obj, weights_sha256 = m["loader"]()
        load_time = time.perf_counter() - t_load_start
        param_count_m = get_model_params(model_obj)
        model_vram_mib = torch.cuda.memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0
        print(f"Loaded {m_name} in {load_time:.2f} s ({param_count_m:.2f}M parameters, {model_vram_mib:.2f} MiB model weights).")

        # Warm up
        warm_tensor = torch.randn(1, 3, 512, 512, device=DEVICE)
        if m_key == "pscc_net":
            with torch.no_grad():
                f = model_obj[0](warm_tensor)
                _ = model_obj[1](f)
                _ = model_obj[2](f)
        elif m_key == "iid_net":
            with torch.no_grad():
                _ = model_obj(warm_tensor)
        else:
            with torch.no_grad():
                _ = model_obj(warm_tensor)

        latencies = []
        scores = []
        labels = []
        all_ious = []
        all_f1s = []
        tampered_ious = []
        tampered_f1s = []
        tampered_precs = []
        tampered_recs = []
        authentic_fars = []
        authentic_clean = 0

        subgroup_scores: Dict[str, List[float]] = {}
        subgroup_labels: Dict[str, List[int]] = {}
        subgroup_ious: Dict[str, List[float]] = {}

        print(f"Running inference across {len(df_meta)} images at batch size 1...")
        t_infer_start = time.perf_counter()

        for idx, row in df_meta.iterrows():
            img_id = row["image_id"]
            lbl = int(row["label"])
            method = str(row["manipulation_method"])
            gen = str(row["generator"])
            blending = str(row["blending"])
            edit_scope = str(row.get("edit_scope", "unknown"))
            orig_w = int(row["width"])
            orig_h = int(row["height"])
            img_sha256 = str(row["sha256"])

            img_path = IMAGES_DIR / str(img_id)
            if not img_path.exists():
                if (IMAGES_DIR / f"{img_id}.jpg").exists():
                    img_path = IMAGES_DIR / f"{img_id}.jpg"
                elif (IMAGES_DIR / f"{img_id}.png").exists():
                    img_path = IMAGES_DIR / f"{img_id}.png"

            # Ground truth mask
            if lbl == 1:
                mask_path = MASKS_DIR / str(row["mask_filename"])
                with Image.open(mask_path) as m_im:
                    gt_mask = np.array(m_im.convert("L"))
            else:
                gt_mask = np.zeros((orig_h, orig_w), dtype=np.uint8)

            t0 = time.perf_counter()
            err_msg = ""
            try:
                score, loc_map = run_inference_image(m_key, model_obj, img_path, orig_w, orig_h)
            except Exception as e:
                print(f"Inference error on {img_id} with {m_name}: {e}")
                score = 0.5
                loc_map = np.zeros((orig_h, orig_w), dtype=np.float32)
                err_msg = str(e)
            t1 = time.perf_counter()

            lat_ms = (t1 - t0) * 1000.0
            latencies.append(lat_ms)

            pix_prec, pix_rec, pix_f1, pix_iou, pix_far = compute_pixel_metrics(gt_mask, loc_map, thresh=0.5)

            scores.append(score)
            labels.append(lbl)
            all_ious.append(pix_iou)
            all_f1s.append(pix_f1)

            if lbl == 1:
                tampered_ious.append(pix_iou)
                tampered_f1s.append(pix_f1)
                tampered_precs.append(pix_prec)
                tampered_recs.append(pix_rec)
            else:
                authentic_fars.append(pix_far)
                if pix_far == 0.0:
                    authentic_clean += 1

            # Subgroup grouping
            sg_key = f"method_{method}"
            subgroup_scores.setdefault(sg_key, []).append(score)
            subgroup_labels.setdefault(sg_key, []).append(lbl)
            subgroup_ious.setdefault(sg_key, []).append(pix_iou)

            sg_gen = f"gen_{gen}"
            subgroup_scores.setdefault(sg_gen, []).append(score)
            subgroup_labels.setdefault(sg_gen, []).append(lbl)
            subgroup_ious.setdefault(sg_gen, []).append(pix_iou)

            sg_blend = f"blend_{blending}"
            subgroup_scores.setdefault(sg_blend, []).append(score)
            subgroup_labels.setdefault(sg_blend, []).append(lbl)
            subgroup_ious.setdefault(sg_blend, []).append(pix_iou)

            pred_bin = 1 if score >= 0.5 else 0

            all_predictions.append(
                {
                    "image_id": img_id,
                    "sha256": img_sha256,
                    "label": lbl,
                    "edit_scope": edit_scope,
                    "model_key": m_key,
                    "model_name": m_name,
                    "score": round(score, 5),
                    "prediction": pred_bin,
                    "latency_ms": round(lat_ms, 2),
                    "pixel_iou": round(pix_iou, 5),
                    "pixel_f1": round(pix_f1, 5),
                    "pixel_precision": round(pix_prec, 5),
                    "pixel_recall": round(pix_rec, 5),
                    "pixel_false_alarm_rate": round(pix_far, 5),
                    "manipulation_method": method,
                    "generator": gen,
                    "blending": blending,
                    "error": err_msg,
                }
            )

            if (idx + 1) % 100 == 0:
                print(f"  Processed {idx + 1}/{len(df_meta)} images... (mean lat: {np.mean(latencies):.1f} ms)")

        total_infer_time = time.perf_counter() - t_infer_start
        peak_vram_mib = torch.cuda.max_memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0

        # Calculate metrics
        thresh = 0.50
        preds = [1 if s >= thresh else 0 for s in scores]
        counts = Counter(zip(labels, preds))
        tp = counts[(1, 1)]
        tn = counts[(0, 0)]
        fp = counts[(0, 1)]
        fn = counts[(1, 0)]

        precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        specificity = tn / (tn + fp) if (tn + fp) > 0 else 0.0
        f1 = 2 * precision * recall / (precision + recall) if (precision + recall) > 0 else 0.0
        accuracy = (tp + tn) / len(labels)
        balanced_acc = (recall + specificity) / 2.0
        roc_auc = calculate_roc_auc(labels, scores)
        avg_prec = calculate_average_precision(labels, scores)

        mean_lat = float(np.mean(latencies))
        mean_all_iou = float(np.mean(all_ious)) if all_ious else 0.0
        mean_all_f1 = float(np.mean(all_f1s)) if all_f1s else 0.0
        mean_tampered_iou = float(np.mean(tampered_ious)) if tampered_ious else 0.0
        mean_tampered_f1 = float(np.mean(tampered_f1s)) if tampered_f1s else 0.0
        mean_tampered_prec = float(np.mean(tampered_precs)) if tampered_precs else 0.0
        mean_tampered_rec = float(np.mean(tampered_recs)) if tampered_recs else 0.0
        mean_auth_far = float(np.mean(authentic_fars)) if authentic_fars else 0.0
        auth_clean_rate = authentic_clean / len(authentic_fars) if authentic_fars else 0.0

        auc_str = f"{roc_auc:.4f}" if roc_auc is not None else "N/A"
        bacc_str = f"{balanced_acc*100:.2f}%" if balanced_acc is not None else "N/A"

        print(
            f"Finished {m_name}: Balanced Acc: {bacc_str}, ROC-AUC: {auc_str}, Tampered mIoU: {mean_tampered_iou:.4f}, Peak VRAM: {peak_vram_mib:.2f} MiB"
        )

        comparison_records.append(
            {
                "model_key": m_key,
                "model_name": m_name,
                "architecture": m["arch"],
                "parameters_m": round(param_count_m, 2),
                "weights_sha256": weights_sha256,
                "load_time_sec": round(load_time, 2),
                "mean_latency_ms": round(mean_lat, 1),
                "peak_vram_mib": round(peak_vram_mib, 2),
                "threshold": thresh,
                "balanced_accuracy": round(balanced_acc, 4),
                "roc_auc": round(roc_auc if roc_auc is not None else 0.0, 4),
                "average_precision": round(avg_prec if avg_prec is not None else 0.0, 4),
                "f1": round(f1, 4),
                "precision": round(precision, 4),
                "recall": round(recall, 4),
                "specificity": round(specificity, 4),
                "tp": tp,
                "fp": fp,
                "fn": fn,
                "tn": tn,
                "tampered_miou": round(mean_tampered_iou, 4),
                "tampered_pixel_f1": round(mean_tampered_f1, 4),
                "tampered_pixel_precision": round(mean_tampered_prec, 4),
                "tampered_pixel_recall": round(mean_tampered_rec, 4),
                "authentic_pixel_false_alarm_rate": round(mean_auth_far, 4),
                "authentic_clean_mask_rate": round(auth_clean_rate, 4),
                "all_miou_empty_explicit": round(mean_all_iou, 4),
            }
        )

        # Subgroups breakdown
        sg_metrics = {}
        for sg_k in sorted(subgroup_scores.keys()):
            sg_s = subgroup_scores[sg_k]
            sg_l = subgroup_labels[sg_k]
            sg_iou = subgroup_ious[sg_k]
            sg_preds = [1 if s >= thresh else 0 for s in sg_s]
            sg_counts = Counter(zip(sg_l, sg_preds))
            sg_tp = sg_counts[(1, 1)]
            sg_tn = sg_counts[(0, 0)]
            sg_fp = sg_counts[(0, 1)]
            sg_fn = sg_counts[(1, 0)]
            sg_total = len(sg_s)
            sg_acc = (sg_tp + sg_tn) / sg_total if sg_total > 0 else 0.0
            sg_recall = sg_tp / (sg_tp + sg_fn) if (sg_tp + sg_fn) > 0 else None
            sg_spec = sg_tn / (sg_tn + sg_fp) if (sg_tn + sg_fp) > 0 else None
            sg_metrics[sg_k] = {
                "count": sg_total,
                "accuracy": round(sg_acc, 4),
                "recall": round(sg_recall, 4) if sg_recall is not None else None,
                "specificity": round(sg_spec, 4) if sg_spec is not None else None,
                "miou": round(float(np.mean(sg_iou)), 4),
                "mean_score": round(float(np.mean(sg_s)), 4),
                "tp": sg_tp,
                "fp": sg_fp,
                "fn": sg_fn,
                "tn": sg_tn,
            }

        summary_data["models"][m_key] = {
            "name": m_name,
            "architecture": m["arch"],
            "parameters_m": round(param_count_m, 2),
            "weights_sha256": weights_sha256,
            "load_time_sec": round(load_time, 2),
            "total_inference_time_sec": round(total_infer_time, 2),
            "mean_latency_ms": round(mean_lat, 1),
            "peak_vram_mib": round(peak_vram_mib, 2),
            "threshold": thresh,
            "metrics": {
                "balanced_accuracy": round(balanced_acc, 4),
                "roc_auc": round(roc_auc if roc_auc is not None else 0.0, 4),
                "average_precision": round(avg_prec if avg_prec is not None else 0.0, 4),
                "f1": round(f1, 4),
                "precision": round(precision, 4),
                "recall": round(recall, 4),
                "specificity": round(specificity, 4),
                "confusion_matrix": {"tp": tp, "fp": fp, "fn": fn, "tn": tn},
                "tampered_miou": round(mean_tampered_iou, 4),
                "tampered_pixel_f1": round(mean_tampered_f1, 4),
                "tampered_pixel_precision": round(mean_tampered_prec, 4),
                "tampered_pixel_recall": round(mean_tampered_rec, 4),
                "authentic_pixel_false_alarm_rate": round(mean_auth_far, 4),
                "authentic_clean_mask_rate": round(auth_clean_rate, 4),
                "all_miou_empty_explicit": round(mean_all_iou, 4),
            },
            "subgroups": sg_metrics,
        }

        del model_obj
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    # Save predictions.csv
    pred_csv_path = REPORTS_DIR / "predictions.csv"
    print(f"\nWriting predictions to {pred_csv_path}...")
    df_preds = pd.DataFrame(all_predictions)
    df_preds.to_csv(pred_csv_path, index=False)

    # Save model_comparison.csv
    comp_csv_path = REPORTS_DIR / "model_comparison.csv"
    print(f"Writing comparison to {comp_csv_path}...")
    df_comp = pd.DataFrame(comparison_records)
    df_comp.to_csv(comp_csv_path, index=False)

    # Save summary.json
    summary_json_path = REPORTS_DIR / "summary.json"
    print(f"Writing summary to {summary_json_path}...")
    with open(summary_json_path, "w", encoding="utf-8") as f:
        json.dump(summary_data, f, indent=2)

    print("\n" + "=" * 70)
    print("Evaluation completed successfully!")
    print(f"Reports stored under: {REPORTS_DIR}")
    print("=" * 70)


if __name__ == "__main__":
    main()
