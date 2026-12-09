"""Comprehensive forensic evaluation script for Use Case 2: Traditional Image Manipulation and Localization.
Evaluates four distinct architectures locally on the IMD2020 benchmark (1,233 images):
1. TruFor Phase 3 (GRIP UNINA) - RGB + Noiseprint++ Transformer
2. PSCC-Net (CVPR 2021) - Spatio-Channel Correlation HRNet
3. MVSS-Net (ICCV 2021) - Multi-View Multi-Scale Supervised ResNet-50
4. ManTra-Net (CVPR 2019) - Manipulation Trace Feature Extractor + ConvLSTM Anomaly Detector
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
DATASET_DIR = REPO_ROOT / "datasets" / "traditional_manipulation"
IMAGES_DIR = DATASET_DIR / "images"
MASKS_DIR = DATASET_DIR / "masks"
ORIGINALS_DIR = DATASET_DIR / "source_originals"
METADATA_FILE = DATASET_DIR / "metadata.csv"
REPORTS_DIR = REPO_ROOT / "reports" / "traditional_manipulation"
MODELS_DIR = REPO_ROOT / ".local" / "models" / "traditional_manipulation"

TRUFOR_IMPL = REPO_ROOT / "models_impl" / "trufor"
PSCC_IMPL = REPO_ROOT / "models_impl" / "pscc_net"
MVSS_IMPL = REPO_ROOT / "models_impl" / "mvss_net"
MANTRA_IMPL = REPO_ROOT / "models_impl" / "mantra_net"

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
    pred_bin = (pred_map >= thresh).astype(np.uint8)
    gt_bin = (gt_mask > 127).astype(np.uint8)

    tp = int(np.logical_and(gt_bin == 1, pred_bin == 1).sum())
    fp = int(np.logical_and(gt_bin == 0, pred_bin == 1).sum())
    fn = int(np.logical_and(gt_bin == 1, pred_bin == 0).sum())
    tn = int(np.logical_and(gt_bin == 0, pred_bin == 0).sum())

    gt_sum = int(gt_bin.sum())
    pred_sum = int(pred_bin.sum())

    if gt_sum == 0:  # Authentic image
        pixel_far = float(fp / (fp + tn)) if (fp + tn) > 0 else 0.0
        if pred_sum == 0:
            return 1.0, 1.0, 1.0, 1.0, 0.0
        else:
            return 0.0, 0.0, 0.0, 0.0, pixel_far
    else:  # Tampered image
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
        for prefix in ["models", "utils", "config", "mvssnet", "mantranet"]:
            if mod == prefix or mod.startswith(f"{prefix}."):
                del sys.modules[mod]
                break
    for p in [str(TRUFOR_IMPL), str(PSCC_IMPL), str(MVSS_IMPL), str(MANTRA_IMPL)]:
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
    model.load_state_dict(clean_state(ckpt), strict=True)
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


def load_mvss_net():
    activate_impl_env(MVSS_IMPL)
    from mvssnet import get_mvss

    model = get_mvss(backbone='resnet50', pretrained_base=False, nclass=1, sobel=True, constrain=True, n_input=3)
    weights_path = MODELS_DIR / "mvss_net" / "mvssnet_casia.pt"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(clean_state(ckpt), strict=True)
    model = model.to(DEVICE).eval()
    return model, compute_file_sha256(weights_path)


def load_mantra_net():
    activate_impl_env(MANTRA_IMPL)
    from mantranet import MantraNet

    model = MantraNet(device=DEVICE)
    weights_path = MODELS_DIR / "mantra_net" / "MantraNetv4.pt"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(clean_state(ckpt), strict=True)
    model = model.to(DEVICE).eval()
    return model, compute_file_sha256(weights_path)


def run_inference_image(model_key: str, model_obj: Any, img_path: Path, orig_w: int, orig_h: int):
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

        if model_key == "trufor_ph3":
            tensor = torch.from_numpy(arr).permute(2, 0, 1).float() / 255.0
            tensor = tensor.unsqueeze(0).to(DEVICE)
            with torch.no_grad():
                outputs = model_obj(tensor)
            pred = outputs[0]
            loc_prob = torch.softmax(pred, dim=1)[0, 1]
            if is_resized or loc_prob.shape != (orig_h, orig_w):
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
                loc_map = np.nan_to_num(loc_map, nan=0.0, posinf=1.0, neginf=0.0)
                pred_logit = cls_net(feat)
                score = F.softmax(pred_logit, dim=1)[0, 1].item()
            if not np.isfinite(score):
                score = float(loc_map.mean()) if np.isfinite(loc_map.mean()) else 0.5
            return score, loc_map

        elif model_key == "mvss_net":
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
            norm = (arr.astype(np.float32) / 255.0 - mean) / std
            tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)
            with torch.no_grad():
                edge, outputs = model_obj(tensor)
                if is_resized or outputs.shape[-2:] != (orig_h, orig_w):
                    outputs = F.interpolate(outputs, size=(orig_h, orig_w), mode="bilinear", align_corners=False)
                seg = torch.sigmoid(outputs).squeeze().cpu().numpy()
                loc_map = np.nan_to_num(seg, nan=0.0, posinf=1.0, neginf=0.0)
                score = float(np.percentile(loc_map, 99.5))
            if not np.isfinite(score):
                score = float(loc_map.mean()) if np.isfinite(loc_map.mean()) else 0.5
            return score, loc_map

        elif model_key == "mantra_net":
            np_img = arr.astype(np.float32)
            tensor = torch.from_numpy(np_img).unsqueeze(0).permute(0, 3, 1, 2).to(DEVICE)
            with torch.no_grad():
                out = model_obj(tensor)
                if is_resized or out.shape[-2:] != (orig_h, orig_w):
                    out = F.interpolate(out, size=(orig_h, orig_w), mode="bilinear", align_corners=False)
                loc_map = out.squeeze().cpu().numpy()
                loc_map = np.nan_to_num(loc_map, nan=0.0, posinf=1.0, neginf=0.0)
                score = float(np.percentile(loc_map, 99.5))
            if not np.isfinite(score):
                score = float(loc_map.mean()) if np.isfinite(loc_map.mean()) else 0.5
            return score, loc_map


def main():
    parser = argparse.ArgumentParser(description="Evaluate models for Traditional Image Manipulation & Localization")
    parser.add_argument("--limit", type=int, default=None, help="Limit number of images to evaluate (for testing)")
    args = parser.parse_args()

    print("=" * 75, flush=True)
    print("KalDrishti Model Evaluation: Traditional Image Manipulation & Localization", flush=True)
    print("=" * 75, flush=True)

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "models").mkdir(parents=True, exist_ok=True)
    df_meta = pd.read_csv(METADATA_FILE, keep_default_na=False)
    if args.limit:
        df_meta = df_meta.head(args.limit)
    print(f"Loaded metadata for {len(df_meta)} samples ({int((df_meta['label'] == 0).sum())} authentic, {int((df_meta['label'] == 1).sum())} tampered).", flush=True)

    models_info = [
        {
            "key": "trufor_ph3",
            "name": "TruFor Phase 3",
            "arch": "RGB + Noiseprint++ CMX Transformer",
            "loader": load_trufor_ph3,
        },
        {
            "key": "pscc_net",
            "name": "PSCC-Net",
            "arch": "Progressive Spatio-Channel Correlation HRNet",
            "loader": load_pscc_net,
        },
        {
            "key": "mvss_net",
            "name": "MVSS-Net",
            "arch": "Multi-View Multi-Scale Supervised ResNet-50",
            "loader": load_mvss_net,
        },
        {
            "key": "mantra_net",
            "name": "ManTra-Net",
            "arch": "IMTFE Residual Trace Extractor + ConvLSTM Anomaly Net",
            "loader": load_mantra_net,
        },
    ]

    all_predictions: List[Dict[str, Any]] = []
    comparison_records: List[Dict[str, Any]] = []
    summary_data: Dict[str, Any] = {
        "task": "traditional_manipulation_and_localization",
        "use_case": "Use Case 2: Splicing/Compositing, Copy-Move, Retouching, and Object Removal",
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "hardware": {
            "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
            "vram_total_gib": 6.0,
            "vram_ceiling_limit_gib": 5.5,
        },
        "dataset": {
            "name": "IMD2020 Real-Life Manipulated Images Benchmark",
            "authors": "Adam Novozámský, Babak Mahdian, Stanislav Saic (WACV 2020)",
            "sample_count": len(df_meta),
            "authentic_count": int((df_meta["label"] == 0).sum()),
            "tampered_count": int((df_meta["label"] == 1).sum()),
            "source_originals_paired": int(df_meta[df_meta["label"] == 1]["source_original_present"].sum()),
            "masks_verified": int(df_meta["mask_present"].sum()),
        },
        "models": {},
        "subgroups": {},
    }

    # Evaluate each model sequentially
    for m in models_info:
        m_key = m["key"]
        m_name = m["name"]
        print(f"\n=======================================================", flush=True)
        print(f"Loading Model [{m_name}] ({m_key})...", flush=True)
        print(f"=======================================================", flush=True)

        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()

        t_load_start = time.perf_counter()
        model_obj, weights_sha256 = m["loader"]()
        load_time = time.perf_counter() - t_load_start
        param_count_m = get_model_params(model_obj)
        model_vram_mib = torch.cuda.memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0
        print(f"Loaded {m_name} in {load_time:.2f}s ({param_count_m:.2f}M parameters, {model_vram_mib:.2f} MiB model weights).", flush=True)

        # Warm up
        warm_tensor = torch.zeros(1, 3, 512, 512, device=DEVICE)
        with torch.no_grad():
            if m_key == "trufor_ph3":
                model_obj(warm_tensor)
            elif m_key == "pscc_net":
                model_obj[1](model_obj[0](warm_tensor))
            elif m_key == "mvss_net":
                model_obj(warm_tensor)
            elif m_key == "mantra_net":
                model_obj(warm_tensor)

        scores: List[float] = []
        labels: List[int] = []
        latencies_ms: List[float] = []
        ious: List[float] = []
        pixel_f1s: List[float] = []
        pixel_precs: List[float] = []
        pixel_recs: List[float] = []
        pixel_fars: List[float] = []
        clean_masks: List[int] = []

        subgroup_scores: Dict[str, List[float]] = {}
        subgroup_labels: Dict[str, List[int]] = {}
        subgroup_ious: Dict[str, List[float]] = {}

        t_eval_start = time.perf_counter()
        for idx, row in df_meta.iterrows():
            img_rel_path = row["image_path"]
            mask_rel_path = row["mask_path"]
            img_full_path = REPO_ROOT / img_rel_path
            mask_full_path = REPO_ROOT / mask_rel_path
            label = int(row["label"])
            orig_w = int(row["width"])
            orig_h = int(row["height"])
            manip_type = row["manipulation_type"]
            img_format = row["format"]

            # Load mask
            with Image.open(mask_full_path) as m_im:
                gt_mask = np.array(m_im.convert("L"))

            t0 = time.perf_counter()
            err_msg = ""
            try:
                score, loc_map = run_inference_image(m_key, model_obj, img_full_path, orig_w, orig_h)
            except Exception as e:
                score = 0.5
                loc_map = np.zeros((orig_h, orig_w), dtype=np.float32)
                err_msg = str(e)
                print(f"Error on {img_full_path.name}: {e}")

            latency = (time.perf_counter() - t0) * 1000
            latencies_ms.append(latency)

            # Compute pixel metrics
            prec, rec, f1, iou, pixel_far = compute_pixel_metrics(gt_mask, loc_map, thresh=0.5)

            scores.append(score)
            labels.append(label)
            ious.append(iou)
            pixel_f1s.append(f1)
            pixel_precs.append(prec)
            pixel_recs.append(rec)
            pixel_fars.append(pixel_far)

            is_clean = 1 if (label == 0 and (loc_map >= 0.5).sum() == 0) else 0
            clean_masks.append(is_clean)

            # Record subgroup metrics
            for sg_key in [manip_type, f"format_{img_format}"]:
                if sg_key not in subgroup_scores:
                    subgroup_scores[sg_key] = []
                    subgroup_labels[sg_key] = []
                    subgroup_ious[sg_key] = []
                subgroup_scores[sg_key].append(score)
                subgroup_labels[sg_key].append(label)
                if label == 1:
                    subgroup_ious[sg_key].append(iou)

            pred_binary = 1 if score >= 0.5 else 0
            all_predictions.append({
                "sample_id": row["sample_id"],
                "filename": row["filename"],
                "sha256": row["sha256"],
                "ground_truth_label": label,
                "class_name": row["class_name"],
                "manipulation_type": manip_type,
                "model_key": m_key,
                "model_name": m_name,
                "raw_score": round(score, 6),
                "threshold": 0.50,
                "predicted_label": pred_binary,
                "is_correct": int(pred_binary == label),
                "pixel_iou": round(iou, 6),
                "pixel_f1": round(f1, 6),
                "pixel_far": round(pixel_far, 6),
                "latency_ms": round(latency, 2),
                "error": err_msg,
            })

            if (idx + 1) % 100 == 0 or (idx + 1) == len(df_meta):
                elapsed = time.perf_counter() - t_eval_start
                rate = (idx + 1) / max(elapsed, 0.1)
                print(f"  Processed {idx + 1}/{len(df_meta)} images ({rate:.1f} img/s) - Latency: {np.mean(latencies_ms[-50:]):.1f} ms", flush=True)

        peak_vram_mib = torch.cuda.max_memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0

        # Calculate Image-Level Metrics at tau = 0.50
        tp = sum(l == 1 and s >= 0.5 for l, s in zip(labels, scores))
        fp = sum(l == 0 and s >= 0.5 for l, s in zip(labels, scores))
        fn = sum(l == 1 and s < 0.5 for l, s in zip(labels, scores))
        tn = sum(l == 0 and s < 0.5 for l, s in zip(labels, scores))

        sensitivity = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        specificity = tn / (tn + fp) if (tn + fp) > 0 else 0.0
        precision_img = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        f1_img = 2 * tp / (2 * tp + fp + fn) if (2 * tp + fp + fn) > 0 else 0.0
        balanced_acc = (sensitivity + specificity) / 2.0
        roc_auc = calculate_roc_auc(labels, scores) or 0.5
        pr_auc = calculate_average_precision(labels, scores) or 0.0

        # Pixel-Level Metrics
        # Tampered mIoU and F1 strictly over manipulated samples
        tampered_indices = [i for i, l in enumerate(labels) if l == 1]
        authentic_indices = [i for i, l in enumerate(labels) if l == 0]

        tampered_miou = float(np.mean([ious[i] for i in tampered_indices])) if len(tampered_indices) > 0 else 0.0
        tampered_pixel_f1 = float(np.mean([pixel_f1s[i] for i in tampered_indices])) if len(tampered_indices) > 0 else 0.0
        tampered_pixel_prec = float(np.mean([pixel_precs[i] for i in tampered_indices])) if len(tampered_indices) > 0 else 0.0
        tampered_pixel_rec = float(np.mean([pixel_recs[i] for i in tampered_indices])) if len(tampered_indices) > 0 else 0.0

        authentic_pixel_far = float(np.mean([pixel_fars[i] for i in authentic_indices])) if len(authentic_indices) > 0 else 0.0
        authentic_clean_rate = float(np.mean([clean_masks[i] for i in authentic_indices])) if len(authentic_indices) > 0 else 0.0

        print(f"\nResults for {m_name}:", flush=True)
        print(f"  Balanced Acc: {balanced_acc * 100:.2f}% | ROC-AUC: {roc_auc:.4f} | PR-AUC: {pr_auc:.4f} | F1: {f1_img:.4f}", flush=True)
        print(f"  Specificity: {specificity * 100:.2f}% | Tampered Recall: {sensitivity * 100:.2f}%", flush=True)
        print(f"  Tampered mIoU: {tampered_miou:.4f} | Tampered Pixel F1: {tampered_pixel_f1:.4f}", flush=True)
        print(f"  Authentic Clean Rate: {authentic_clean_rate * 100:.2f}% | Authentic Pixel FAR: {authentic_pixel_far * 100:.2f}%", flush=True)
        print(f"  Peak VRAM: {peak_vram_mib:.2f} MiB | Mean Latency: {np.mean(latencies_ms):.1f} ms", flush=True)

        # Determine model weight file size
        w_size_mb = 0.0
        if m_key == "trufor_ph3":
            w_size_mb = (MODELS_DIR / "trufor_ph3" / "trufor.pth.tar").stat().st_size / (1024 * 1024)
        elif m_key == "pscc_net":
            w_size_mb = sum((MODELS_DIR / "pscc_net" / f).stat().st_size for f in ["HRNet.pth", "NLCDetection.pth", "DetectionHead.pth"]) / (1024 * 1024)
        elif m_key == "mvss_net":
            w_size_mb = (MODELS_DIR / "mvss_net" / "mvssnet_casia.pt").stat().st_size / (1024 * 1024)
        elif m_key == "mantra_net":
            w_size_mb = (MODELS_DIR / "mantra_net" / "MantraNetv4.pt").stat().st_size / (1024 * 1024)

        comp_record = {
            "model_key": m_key,
            "model_name": m_name,
            "architecture": m["arch"],
            "params_m": round(param_count_m, 2),
            "weights_mib": round(w_size_mb, 2),
            "load_time_sec": round(load_time, 2),
            "mean_latency_ms": round(float(np.mean(latencies_ms)), 1),
            "peak_vram_mib": round(peak_vram_mib, 2),
            "balanced_accuracy_pct": round(balanced_acc * 100, 2),
            "roc_auc": round(roc_auc, 4),
            "pr_auc": round(pr_auc, 4),
            "f1_score": round(f1_img, 4),
            "specificity_pct": round(specificity * 100, 2),
            "recall_pct": round(sensitivity * 100, 2),
            "tampered_miou": round(tampered_miou, 4),
            "tampered_pixel_f1": round(tampered_pixel_f1, 4),
            "tampered_pixel_precision": round(tampered_pixel_prec, 4),
            "tampered_pixel_recall": round(tampered_pixel_rec, 4),
            "authentic_pixel_far_pct": round(authentic_pixel_far * 100, 2),
            "authentic_clean_rate_pct": round(authentic_clean_rate * 100, 2),
            "tp": tp,
            "fp": fp,
            "fn": fn,
            "tn": tn,
        }
        comparison_records.append(comp_record)

        # Subgroup metrics in summary_data
        summary_data["models"][m_key] = comp_record
        summary_data["subgroups"][m_key] = {}
        for sg_k, sg_sc in subgroup_scores.items():
            sg_lb = subgroup_labels[sg_k]
            sg_rec = sum(l == 1 and s >= 0.5 for l, s in zip(sg_lb, sg_sc)) / max(sum(l == 1 for l in sg_lb), 1)
            sg_spec = sum(l == 0 and s < 0.5 for l, s in zip(sg_lb, sg_sc)) / max(sum(l == 0 for l in sg_lb), 1)
            sg_miou = float(np.mean(subgroup_ious[sg_k])) if subgroup_ious.get(sg_k) else 0.0
            summary_data["subgroups"][m_key][sg_k] = {
                "count": len(sg_lb),
                "recall_pct": round(sg_rec * 100, 2),
                "specificity_pct": round(sg_spec * 100, 2),
                "tampered_miou": round(sg_miou, 4),
            }

        del model_obj
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    # Save outputs
    print("\n=======================================================", flush=True)
    print("Writing Evaluation Reports and Tables...", flush=True)
    print("=======================================================", flush=True)

    df_comp = pd.DataFrame(comparison_records)
    comp_csv = REPORTS_DIR / "model_comparison.csv"
    df_comp.to_csv(comp_csv, index=False)
    print(f"Saved: {comp_csv}", flush=True)

    df_preds = pd.DataFrame(all_predictions)
    preds_csv = REPORTS_DIR / "predictions.csv"
    df_preds.to_csv(preds_csv, index=False)
    print(f"Saved: {preds_csv}", flush=True)

    summary_json = REPORTS_DIR / "summary.json"
    with open(summary_json, "w", encoding="utf-8") as f:
        json.dump(summary_data, f, indent=2)
    print(f"Saved: {summary_json}", flush=True)


if __name__ == "__main__":
    main()
