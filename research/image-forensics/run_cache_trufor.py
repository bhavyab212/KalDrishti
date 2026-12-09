"""Compute real TruFor Phase 3 predictions on Case T (IMD2020 Traditional Manipulation Benchmark) and cache results.
Uses verified TruFor Phase 3 dual-stream RGB + Noiseprint++ CMX Transformer.
"""
import sys
import time
from pathlib import Path
import numpy as np
import pandas as pd
from PIL import Image
import torch
import torch.nn.functional as F

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

TRUFOR_IMPL = REPO_ROOT / "models_impl" / "trufor"
if str(TRUFOR_IMPL) not in sys.path:
    sys.path.insert(0, str(TRUFOR_IMPL))

from config import _C as config
from models.cmx.builder_np_conf import myEncoderDecoder as confcmx

DEVICE = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
CASE_T_DIR = REPO_ROOT / "datasets" / "traditional_manipulation"
CACHE_DIR = REPO_ROOT / ".local" / "phase_b_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
CACHE_FILE = CACHE_DIR / "trufor_predictions_case_t.csv"


def calc_pixel_metrics(pred_mask: np.ndarray, gt_mask: np.ndarray, threshold: float = 0.5) -> dict:
    pred_bin = (pred_mask >= threshold).astype(np.uint8)
    gt_bin = (gt_mask > 0).astype(np.uint8)

    intersection = np.logical_and(pred_bin, gt_bin).sum()
    union = np.logical_or(pred_bin, gt_bin).sum()
    iou = float(intersection / union) if union > 0 else (1.0 if gt_bin.sum() == 0 and pred_bin.sum() == 0 else 0.0)

    pred_sum = pred_bin.sum()
    gt_sum = gt_bin.sum()
    dice = float(2.0 * intersection / (pred_sum + gt_sum)) if (pred_sum + gt_sum) > 0 else (1.0 if gt_sum == 0 and pred_sum == 0 else 0.0)

    precision = float(intersection / pred_sum) if pred_sum > 0 else (1.0 if gt_sum == 0 else 0.0)
    recall = float(intersection / gt_sum) if gt_sum > 0 else 0.0

    bg = (gt_bin == 0)
    far = float(np.logical_and(pred_bin, bg).sum() / bg.sum()) if bg.sum() > 0 else 0.0

    return {
        "pixel_iou": iou,
        "pixel_f1": dice,
        "pixel_precision": precision,
        "pixel_recall": recall,
        "pixel_far": far,
    }


def main():
    print(f"[TruFor] Initializing TruFor Phase 3 on {DEVICE}...")
    t0 = time.time()
    yaml_path = TRUFOR_IMPL / "trufor.yaml"
    config.defrost()
    config.merge_from_file(str(yaml_path))
    config.MODEL.EXTRA.NP_OUT_CHANNELS = 1
    config.freeze()

    model = confcmx(cfg=config)
    weights_path = REPO_ROOT / ".local" / "models" / "traditional_manipulation" / "trufor_ph3" / "trufor.pth.tar"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    state_dict = {k[len("module."):] if k.startswith("module.") else k: v for k, v in ckpt["state_dict"].items()}
    model.load_state_dict(state_dict, strict=True)
    model = model.to(DEVICE).eval()
    print(f"[TruFor] Model loaded in {time.time() - t0:.2f}s.")

    df_meta = pd.read_csv(CASE_T_DIR / "metadata.csv")
    img_dir = CASE_T_DIR / "images"
    print(f"[TruFor] Processing {len(df_meta)} images from {CASE_T_DIR}...")

    records = []
    t_start = time.time()

    for idx, row in df_meta.iterrows():
        p = img_dir / row["filename"]
        try:
            with Image.open(p) as im:
                rgb = im.convert("RGB")
                orig_w, orig_h = rgb.size
                w, h = orig_w, orig_h
                if max(w, h) > 1024:
                    scale = 1024.0 / max(w, h)
                    rgb = rgb.resize((int(round(w * scale)), int(round(h * scale))), Image.Resampling.BILINEAR)

                arr = np.array(rgb)
                tensor = torch.from_numpy(arr).permute(2, 0, 1).float().unsqueeze(0).to(DEVICE) / 255.0

            with torch.inference_mode():
                pred, conf, det, npp = model(tensor)
                loc_prob = torch.softmax(pred, dim=1)[0, 1]
                if loc_prob.shape != (orig_h, orig_w):
                    loc_prob = F.interpolate(
                        loc_prob.unsqueeze(0).unsqueeze(0), size=(orig_h, orig_w), mode="bilinear", align_corners=False
                    )[0, 0]
                loc_map = loc_prob.cpu().numpy()
                loc_map = np.nan_to_num(loc_map, nan=0.0, posinf=1.0, neginf=0.0)
                score = torch.sigmoid(det).item() if det is not None else float(loc_map.mean())

            if row["label"] == 1 and pd.notna(row["mask_path"]):
                gt_p = REPO_ROOT / row["mask_path"]
                gt_mask = np.array(Image.open(gt_p).convert("L")) if gt_p.exists() else np.zeros((orig_h, orig_w), dtype=np.uint8)
            else:
                gt_mask = np.zeros((orig_h, orig_w), dtype=np.uint8)

            pm = calc_pixel_metrics(loc_map, gt_mask, threshold=0.5)

            records.append({
                "sample_id": row["sample_id"],
                "filename": row["filename"],
                "sha256": row["sha256"],
                "trufor_score": score,
                "trufor_iou": pm["pixel_iou"],
                "trufor_f1": pm["pixel_f1"],
                "trufor_precision": pm["pixel_precision"],
                "trufor_recall": pm["pixel_recall"],
                "trufor_far": pm["pixel_far"],
                "latency_ms": (time.time() - t_start) * 1000 / (idx + 1)
            })
        except Exception as e:
            print(f"Error on {row['filename']}: {e}")
            records.append({
                "sample_id": row["sample_id"],
                "filename": row["filename"],
                "sha256": row["sha256"],
                "trufor_score": 0.5,
                "trufor_iou": 0.0,
                "trufor_f1": 0.0,
                "trufor_precision": 0.0,
                "trufor_recall": 0.0,
                "trufor_far": 0.0,
                "latency_ms": 0.0
            })

        if (idx + 1) % 200 == 0 or (idx + 1) == len(df_meta):
            elapsed = time.time() - t_start
            print(f"[TruFor] {idx + 1}/{len(df_meta)} images processed ({elapsed:.1f}s, {(elapsed)/(idx+1)*1000:.1f}ms/img)")

    df_out = pd.DataFrame(records)
    df_out.to_csv(CACHE_FILE, index=False)
    print(f"[TruFor] Done! Saved {len(df_out)} predictions to {CACHE_FILE}")


if __name__ == "__main__":
    main()
