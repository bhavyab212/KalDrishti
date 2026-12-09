r"""Unified evaluation script for testing all KalDrishti forensic models on D:\KalDrishti\custom_dataset.
Evaluates:
1. Whole-Image Screening: smaug_ai, haywoodsloan_swinv2, detectra_v1, image_aigi_commfor, image_aigi
2. Partial AI Inpainting: trufor_ph3, diffusionprint_trufor, iid_net, pscc_net
3. Traditional Manipulation: mvss_net, mantra_net
4. Face Manipulation: sbi_detector, efficientnet_ffpp, xception_ffpp, mesonet4
"""

from __future__ import annotations

import gc
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np
import pandas as pd
import torch
import torch.nn.functional as F
from PIL import Image
from sklearn.metrics import average_precision_score, roc_auc_score

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
CUSTOM_DATASET_DIR = Path(r"D:\KalDrishti\custom_dataset\kaldrishti")
AI_DIR = CUSTOM_DATASET_DIR / "ai-genrated"
ORIG_DIR = CUSTOM_DATASET_DIR / "original-image"
REPORTS_DIR = REPO_ROOT / "reports" / "custom_dataset"
REPORTS_DIR.mkdir(parents=True, exist_ok=True)

MODELS_DIR = REPO_ROOT / ".local" / "models"
TRUFOR_IMPL = REPO_ROOT / "models_impl" / "trufor"
IID_IMPL = REPO_ROOT / "models_impl" / "iid_net"
PSCC_IMPL = REPO_ROOT / "models_impl" / "pscc_net"
MVSS_IMPL = REPO_ROOT / "models_impl" / "mvss_net"
MANTRA_IMPL = REPO_ROOT / "models_impl" / "mantra_net"

DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"

sys.path.insert(0, str(REPO_ROOT))
from adapters import create_adapter
from registry import list_models


def compute_file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def calculate_roc_auc(labels: list[int], scores: list[float]) -> float | None:
    try:
        if len(set(labels)) < 2:
            return None
        return float(roc_auc_score(labels, scores))
    except Exception:
        return None


def calculate_average_precision(labels: list[int], scores: list[float]) -> float | None:
    try:
        if sum(labels) == 0:
            return None
        return float(average_precision_score(labels, scores))
    except Exception:
        return None


def clean_state(raw):
    s = raw.get("state_dict", raw.get("model", raw)) if isinstance(raw, dict) else raw
    return {k[len("module."):] if k.startswith("module.") else k: v for k, v in s.items()}


def activate_impl_env(target_dir: Path):
    for mod in list(sys.modules.keys()):
        for prefix in ["models", "utils", "config", "mvssnet", "iid_net", "mantranet"]:
            if mod == prefix or mod.startswith(f"{prefix}."):
                del sys.modules[mod]
                break
    for p in [str(TRUFOR_IMPL), str(IID_IMPL), str(PSCC_IMPL), str(MVSS_IMPL), str(MANTRA_IMPL)]:
        if p in sys.path:
            sys.path.remove(p)
    sys.path.insert(0, str(target_dir))


# Custom Model Loaders for Partial AI & Traditional Models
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
    weights_path = MODELS_DIR / "partial_ai_edit" / "trufor_ph3" / "trufor.pth.tar"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(clean_state(ckpt), strict=True)
    return model.to(DEVICE).eval(), 68.70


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
    weights_path = MODELS_DIR / "partial_ai_edit" / "diffusionprint_trufor" / "trufor_diffusionprint_tgif.pth"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(clean_state(ckpt), strict=True)
    return model.to(DEVICE).eval(), 68.73


def load_iid_net():
    activate_impl_env(IID_IMPL)
    from iid_net import IID_Net

    model = IID_Net()
    weights_path = MODELS_DIR / "partial_ai_edit" / "iid_net" / "IID_weights.pth"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(clean_state(ckpt), strict=True)
    return model.to(DEVICE).eval(), 5.79


def load_pscc_net():
    activate_impl_env(PSCC_IMPL)
    from models.seg_hrnet import get_seg_model
    from models.seg_hrnet_config import get_hrnet_cfg
    from models.NLCDetection import NLCDetection
    from models.detection_head import DetectionHead
    from utils.config import get_pscc_args

    args = get_pscc_args()
    fe_net = get_seg_model(get_hrnet_cfg()).eval().to(DEVICE)
    fe_net.load_state_dict(clean_state(torch.load(MODELS_DIR / "partial_ai_edit" / "pscc_net" / "HRNet.pth", map_location=DEVICE, weights_only=False)))

    seg_net = NLCDetection(args).eval().to(DEVICE)
    seg_net.load_state_dict(clean_state(torch.load(MODELS_DIR / "partial_ai_edit" / "pscc_net" / "NLCDetection.pth", map_location=DEVICE, weights_only=False)))

    cls_net = DetectionHead(args).eval().to(DEVICE)
    cls_net.load_state_dict(clean_state(torch.load(MODELS_DIR / "partial_ai_edit" / "pscc_net" / "DetectionHead.pth", map_location=DEVICE, weights_only=False)))
    return (fe_net, seg_net, cls_net), 3.67


def load_mvss_net():
    activate_impl_env(MVSS_IMPL)
    from mvssnet import get_mvss

    model = get_mvss(backbone="resnet50", pretrained_base=False, nclass=1, sobel=True, constrain=True, n_input=3)
    weights_path = MODELS_DIR / "traditional_manipulation" / "mvss_net" / "mvssnet_casia.pt"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(clean_state(ckpt), strict=True)
    return model.to(DEVICE).eval(), 146.88


def load_mantra_net():
    activate_impl_env(MANTRA_IMPL)
    from mantranet import MantraNet

    model = MantraNet(device=DEVICE)
    weights_path = MODELS_DIR / "traditional_manipulation" / "mantra_net" / "MantraNetv4.pt"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(clean_state(ckpt), strict=True)
    return model.to(DEVICE).eval(), 3.81


def run_localization_inference(model_key: str, model_obj: Any, img_path: Path) -> float:
    with Image.open(img_path) as im:
        rgb = im.convert("RGB")
        w, h = rgb.size
        # Cap resolution to 1024 for general models, 512 for mantra_net
        max_dim = 512 if model_key == "mantra_net" else 1024
        if max(w, h) > max_dim:
            scale = max_dim / float(max(w, h))
            rgb = rgb.resize((int(round(w * scale)), int(round(h * scale))), Image.Resampling.BILINEAR)
        arr = np.array(rgb)

    if model_key in ["trufor_ph3", "diffusionprint_trufor"]:
        tensor = torch.from_numpy(arr).permute(2, 0, 1).float() / 255.0
        tensor = tensor.unsqueeze(0).to(DEVICE)
        with torch.no_grad():
            outputs = model_obj(tensor)
        loc_prob = torch.softmax(outputs[0], dim=1)[0, 1]
        loc_map = loc_prob.cpu().numpy()
        det = outputs[2]
        score = torch.sigmoid(det).item() if det is not None else float(loc_map.mean())
        return float(score) if np.isfinite(score) else float(loc_map.mean())

    elif model_key == "iid_net":
        norm = (arr.astype(np.float32) / 255.0 - 0.5) / 0.5
        tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)
        with torch.no_grad():
            pred = model_obj(tensor)
        if isinstance(pred, (tuple, list)):
            pred = pred[0]
        loc_map = pred[0, 0].cpu().numpy()
        loc_map = np.nan_to_num(loc_map, nan=0.0, posinf=1.0, neginf=0.0)
        score = float(np.percentile(loc_map, 95))
        return float(score) if np.isfinite(score) else float(loc_map.mean())

    elif model_key == "pscc_net":
        fe_net, seg_net, cls_net = model_obj
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        norm = (arr.astype(np.float32) / 255.0 - mean) / std
        tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)
        with torch.no_grad():
            feat = fe_net(tensor)
            pred_logit = cls_net(feat)
            score = F.softmax(pred_logit, dim=1)[0, 1].item()
        return float(score) if np.isfinite(score) else 0.5

    elif model_key == "mvss_net":
        # Ensure dimensions are multiples of 32 to prevent ResNet-50 skip-connection rounding mismatch
        h, w = arr.shape[:2]
        new_w = max(32, (w // 32) * 32)
        new_h = max(32, (h // 32) * 32)
        if new_w != w or new_h != h:
            arr = np.array(Image.fromarray(arr).resize((new_w, new_h), Image.Resampling.BILINEAR))
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        norm = (arr.astype(np.float32) / 255.0 - mean) / std
        tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)
        with torch.no_grad():
            edge, outputs = model_obj(tensor)
            seg = torch.sigmoid(outputs).squeeze().cpu().numpy()
        score = float(np.percentile(seg, 99.5))
        return float(score) if np.isfinite(score) else float(seg.mean())

    elif model_key == "mantra_net":
        np_img = arr.astype(np.float32)
        tensor = torch.from_numpy(np_img).unsqueeze(0).permute(0, 3, 1, 2).to(DEVICE)
        with torch.no_grad():
            out = model_obj(tensor)
        loc_map = out.squeeze().cpu().numpy()
        loc_map = np.nan_to_num(loc_map, nan=0.0, posinf=1.0, neginf=0.0)
        score = float(np.percentile(loc_map, 99.5))
        return float(score) if np.isfinite(score) else float(loc_map.mean())

    return 0.5


def main():
    print("=" * 75)
    print("KalDrishti Custom Dataset Comprehensive Forensic Evaluation")
    print(f"Target Dataset: {CUSTOM_DATASET_DIR}")
    print(f"Device: {DEVICE}")
    print("=" * 75)

    # 1. Index Dataset
    records = []
    for f in sorted(AI_DIR.iterdir()):
        if f.suffix.lower() in [".jpg", ".jpeg", ".png", ".webp"]:
            with Image.open(f) as im:
                w, h = im.size
                fmt = im.format
            subtype = "whatsapp_mobile" if "whatsapp" in f.name.lower() else ("thumbnail_lowres" if max(w, h) <= 480 else "ai_generation_portrait")
            records.append({
                "file_name": f.name,
                "relative_path": str(f.relative_to(CUSTOM_DATASET_DIR.parent)),
                "full_path": str(f),
                "label": 1,
                "label_name": "ai_generated",
                "width": w,
                "height": h,
                "format": fmt,
                "size_kb": round(f.stat().st_size / 1024, 1),
                "sha256": compute_file_sha256(f),
                "subtype": subtype
            })

    for f in sorted(ORIG_DIR.iterdir()):
        if f.suffix.lower() in [".jpg", ".jpeg", ".png", ".webp"]:
            with Image.open(f) as im:
                w, h = im.size
                fmt = im.format
            records.append({
                "file_name": f.name,
                "relative_path": str(f.relative_to(CUSTOM_DATASET_DIR.parent)),
                "full_path": str(f),
                "label": 0,
                "label_name": "authentic",
                "width": w,
                "height": h,
                "format": fmt,
                "size_kb": round(f.stat().st_size / 1024, 1),
                "sha256": compute_file_sha256(f),
                "subtype": "authentic_camera_photo"
            })

    df_meta = pd.DataFrame(records)
    print(f"Indexed {len(df_meta)} images: {len(df_meta[df_meta['label'] == 1])} AI-generated vs {len(df_meta[df_meta['label'] == 0])} Authentic camera photos.")
    df_meta.to_csv(REPORTS_DIR / "dataset_manifest.csv", index=False)

    # 2. Define Model Roster
    specs = {s.model_id: s for s in list_models()}

    adapter_models = [
        # Whole Image Screening
        ("smaug_ai", "smaug_ai", 0.50, "Whole-Image Screening (Abacus.AI 3-Crop)"),
        ("haywoodsloan_swinv2", "haywoodsloan_swinv2", 0.50, "Whole-Image Screening (SwinV2-Base)"),
        ("detectra_v1", "detectra_v1", 0.65, "Whole-Image Screening (DeViT-S/16 384)"),
        ("image_aigi_commfor", "image_aigi_commfor", 0.50, "Whole-Image Screening (Community Forensics 384)"),
        ("image_aigi", "image_aigi", 0.50, "Whole-Image Screening (ViT dima806)"),
        # Face Forensics
        ("sbi_detector", "sbi_detector", 0.50, "Face Forensics (Self-Blended EfficientNet-B4)"),
        ("efficientnet_ffpp", "efficientnet_ffpp", 0.55, "Face Forensics (EfficientNet-B0 FF++)"),
        ("xception_ffpp", "xception_ffpp", 0.50, "Face Forensics (XceptionNet FF++)"),
        ("mesonet4", "mesonet4", 0.50, "Face Forensics (MesoNet-4)")
    ]

    custom_loader_models = [
        # Partial AI Inpainting & Localization
        ("trufor_ph3", "TruFor Phase 3 (RGB+Noiseprint++)", 0.50, "Partial AI Editing (Dual-Branch CMX)", load_trufor_ph3),
        ("diffusionprint_trufor", "DiffusionPrint-TruFor (64ch Fingerprint)", 0.50, "Partial AI Editing (Diffusion Residual CMX)", load_diffusionprint_trufor),
        ("iid_net", "IID-Net (NAS Inpainting Forensics)", 0.50, "Partial AI Editing (NAS Attention Net)", load_iid_net),
        ("pscc_net", "PSCC-Net (Spatio-Channel Correlation)", 0.50, "Partial AI Editing (HRNet Correlation)", load_pscc_net),
        # Traditional Manipulation
        ("mvss_net", "MVSS-Net (Multi-View Multi-Scale)", 0.50, "Traditional Manipulation (Multi-View ResNet50)", load_mvss_net),
        ("mantra_net", "ManTra-Net (Manipulation Tracing Net)", 0.50, "Traditional Manipulation (ConvLSTM Anomaly Net)", load_mantra_net)
    ]

    all_predictions: List[Dict[str, Any]] = []
    comparison_records: List[Dict[str, Any]] = []

    # Run Adapter Models
    for model_key, display_name, thresh, task_cat in adapter_models:
        if model_key not in specs:
            print(f"[SKIP] {model_key} not found in registry specs.")
            continue
        spec = specs[model_key]
        print(f"\nEvaluating Adapter Model: [{model_key}] ({task_cat})...", flush=True)
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()

        t0_load = time.perf_counter()
        adapter = create_adapter(spec, DEVICE)
        load_time = time.perf_counter() - t0_load

        scores, latencies = [], []
        for _, row in df_meta.iterrows():
            img_p = row["full_path"]
            t0 = time.perf_counter()
            try:
                res = adapter.predict(img_p)
                score = float(res["ai_score"])
            except Exception as e:
                print(f"  Error on {Path(img_p).name}: {e}")
                score = 0.5
            lat = (time.perf_counter() - t0) * 1000.0
            scores.append(score)
            latencies.append(lat)

            pred_bin = 1 if score >= thresh else 0
            all_predictions.append({
                "model_key": model_key,
                "task_category": task_cat,
                "file_name": row["file_name"],
                "ground_truth": row["label"],
                "raw_score": score,
                "threshold": thresh,
                "predicted": pred_bin,
                "correct": int(pred_bin == row["label"]),
                "latency_ms": round(lat, 2),
                "subtype": row["subtype"]
            })

        peak_vram = adapter.get_peak_vram_mb()
        if peak_vram == 0.0 and torch.cuda.is_available():
            peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024)
        adapter.close()

        # Metrics
        y_true = df_meta["label"].tolist()
        y_pred = [1 if s >= thresh else 0 for s in scores]
        tp = sum(1 for yt, yp in zip(y_true, y_pred) if yt == 1 and yp == 1)
        tn = sum(1 for yt, yp in zip(y_true, y_pred) if yt == 0 and yp == 0)
        fp = sum(1 for yt, yp in zip(y_true, y_pred) if yt == 0 and yp == 1)
        fn = sum(1 for yt, yp in zip(y_true, y_pred) if yt == 1 and yp == 0)

        acc = (tp + tn) / len(y_true)
        spec_val = tn / (tn + fp) if (tn + fp) > 0 else 0.0
        rec_val = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        bal_acc = (spec_val + rec_val) / 2.0
        prec_val = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        f1_val = 2 * prec_val * rec_val / (prec_val + rec_val) if (prec_val + rec_val) > 0 else 0.0
        roc_auc = calculate_roc_auc(y_true, scores)
        pr_auc = calculate_average_precision(y_true, scores)

        comp_rec = {
            "model_key": model_key,
            "display_name": display_name,
            "task_category": task_cat,
            "threshold": thresh,
            "accuracy_pct": round(acc * 100, 2),
            "balanced_accuracy_pct": round(bal_acc * 100, 2),
            "roc_auc": round(roc_auc, 4) if roc_auc is not None else None,
            "pr_auc": round(pr_auc, 4) if pr_auc is not None else None,
            "precision_pct": round(prec_val * 100, 2),
            "recall_pct": round(rec_val * 100, 2),
            "specificity_pct": round(spec_val * 100, 2),
            "f1_score_pct": round(f1_val * 100, 2),
            "tp": tp, "tn": tn, "fp": fp, "fn": fn,
            "mean_latency_ms": round(float(np.mean(latencies)), 2),
            "peak_vram_mib": round(float(peak_vram), 2),
            "load_time_sec": round(load_time, 2)
        }
        comparison_records.append(comp_rec)
        print(f"  --> Bal Acc: {comp_rec['balanced_accuracy_pct']}% | ROC-AUC: {comp_rec['roc_auc']} | Specificity: {comp_rec['specificity_pct']}% | Recall: {comp_rec['recall_pct']}% | Mean Latency: {comp_rec['mean_latency_ms']}ms | Peak VRAM: {comp_rec['peak_vram_mib']}MiB", flush=True)

    # Run Custom Loader Models (Localization / Inpainting / Traditional)
    for model_key, display_name, thresh, task_cat, loader_fn in custom_loader_models:
        print(f"\nEvaluating Custom Forensic Model: [{model_key}] ({task_cat})...", flush=True)
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()

        t0_load = time.perf_counter()
        model_obj, params_m = loader_fn()
        load_time = time.perf_counter() - t0_load

        scores, latencies = [], []
        for _, row in df_meta.iterrows():
            img_p = Path(row["full_path"])
            t0 = time.perf_counter()
            try:
                score = run_localization_inference(model_key, model_obj, img_p)
            except Exception as e:
                print(f"  Error on {img_p.name}: {e}")
                score = 0.5
            lat = (time.perf_counter() - t0) * 1000.0
            scores.append(score)
            latencies.append(lat)

            pred_bin = 1 if score >= thresh else 0
            all_predictions.append({
                "model_key": model_key,
                "task_category": task_cat,
                "file_name": row["file_name"],
                "ground_truth": row["label"],
                "raw_score": score,
                "threshold": thresh,
                "predicted": pred_bin,
                "correct": int(pred_bin == row["label"]),
                "latency_ms": round(lat, 2),
                "subtype": row["subtype"]
            })

        peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0
        del model_obj
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

        y_true = df_meta["label"].tolist()
        y_pred = [1 if s >= thresh else 0 for s in scores]
        tp = sum(1 for yt, yp in zip(y_true, y_pred) if yt == 1 and yp == 1)
        tn = sum(1 for yt, yp in zip(y_true, y_pred) if yt == 0 and yp == 0)
        fp = sum(1 for yt, yp in zip(y_true, y_pred) if yt == 0 and yp == 1)
        fn = sum(1 for yt, yp in zip(y_true, y_pred) if yt == 1 and yp == 0)

        acc = (tp + tn) / len(y_true)
        spec_val = tn / (tn + fp) if (tn + fp) > 0 else 0.0
        rec_val = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        bal_acc = (spec_val + rec_val) / 2.0
        prec_val = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        f1_val = 2 * prec_val * rec_val / (prec_val + rec_val) if (prec_val + rec_val) > 0 else 0.0
        roc_auc = calculate_roc_auc(y_true, scores)
        pr_auc = calculate_average_precision(y_true, scores)

        comp_rec = {
            "model_key": model_key,
            "display_name": display_name,
            "task_category": task_cat,
            "threshold": thresh,
            "accuracy_pct": round(acc * 100, 2),
            "balanced_accuracy_pct": round(bal_acc * 100, 2),
            "roc_auc": round(roc_auc, 4) if roc_auc is not None else None,
            "pr_auc": round(pr_auc, 4) if pr_auc is not None else None,
            "precision_pct": round(prec_val * 100, 2),
            "recall_pct": round(rec_val * 100, 2),
            "specificity_pct": round(spec_val * 100, 2),
            "f1_score_pct": round(f1_val * 100, 2),
            "tp": tp, "tn": tn, "fp": fp, "fn": fn,
            "mean_latency_ms": round(float(np.mean(latencies)), 2),
            "peak_vram_mib": round(float(peak_vram), 2),
            "load_time_sec": round(load_time, 2)
        }
        comparison_records.append(comp_rec)
        print(f"  --> Bal Acc: {comp_rec['balanced_accuracy_pct']}% | ROC-AUC: {comp_rec['roc_auc']} | Specificity: {comp_rec['specificity_pct']}% | Recall: {comp_rec['recall_pct']}% | Mean Latency: {comp_rec['mean_latency_ms']}ms | Peak VRAM: {comp_rec['peak_vram_mib']}MiB", flush=True)

    # 3. Save Artifacts
    df_comp = pd.DataFrame(comparison_records)
    df_comp.sort_values(by=["balanced_accuracy_pct", "roc_auc"], ascending=False, inplace=True)
    comp_csv = REPORTS_DIR / "model_comparison.csv"
    df_comp.to_csv(comp_csv, index=False)
    print(f"\nSaved comparison table: {comp_csv}")

    df_preds = pd.DataFrame(all_predictions)
    preds_csv = REPORTS_DIR / "predictions.csv"
    df_preds.to_csv(preds_csv, index=False)
    print(f"Saved predictions table: {preds_csv}")

    summary_data = {
        "dataset": "D:\\KalDrishti\\custom_dataset\\kaldrishti",
        "sample_count": len(df_meta),
        "ai_generated_count": int((df_meta["label"] == 1).sum()),
        "authentic_count": int((df_meta["label"] == 0).sum()),
        "models_evaluated_count": len(comparison_records),
        "device": DEVICE,
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "models": comparison_records
    }
    summary_json = REPORTS_DIR / "summary.json"
    with open(summary_json, "w", encoding="utf-8") as f:
        json.dump(summary_data, f, indent=2)
    print(f"Saved summary JSON: {summary_json}")
    print("\nCustom dataset evaluation run completed successfully!")


if __name__ == "__main__":
    main()
