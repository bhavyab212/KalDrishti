"""Compute real RelayFormer predictions on Case T (IMD2020 Traditional Manipulation Benchmark) and cache results.
Uses official RelayFormer architecture with complete checkpoint loading and merged LoRA weights.
"""
import sys
import time
from pathlib import Path
import numpy as np
import pandas as pd
from PIL import Image
import torch
import torch.nn.functional as F
import torchvision.transforms as T

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

RELAYFORMER_SRC = REPO_ROOT / ".local" / "model_sources" / "phase_b_RelayFormer"
if str(RELAYFORMER_SRC) not in sys.path:
    sys.path.insert(0, str(RELAYFORMER_SRC))

from models.RelayFormer import RelayFormer

DEVICE = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
CASE_T_DIR = REPO_ROOT / "datasets" / "traditional_manipulation"
CACHE_DIR = REPO_ROOT / ".local" / "phase_b_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
CACHE_FILE = CACHE_DIR / "relayformer_predictions_case_t.csv"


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
    print(f"[RelayFormer] Initializing official RelayFormer on {DEVICE}...")
    t0 = time.time()
    ckpt_path = REPO_ROOT / ".local" / "models" / "phase_b_preparation" / "relayformer" / "image-only.pth"

    model = RelayFormer(input_size=1024, patch_size=528, vit_pretrain_path=str(ckpt_path))
    ckpt = torch.load(str(ckpt_path), map_location="cpu", weights_only=False)
    model.load_state_dict(ckpt["model"], strict=True)
    model.merge_lora()
    model = model.to(DEVICE).eval()
    print(f"[RelayFormer] Model fully loaded and LoRA merged in {time.time() - t0:.2f}s.")

    transform = T.Compose([
        T.Resize((1024, 1024)),
        T.ToTensor(),
        T.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
    ])

    df_meta = pd.read_csv(CASE_T_DIR / "metadata.csv")
    img_dir = CASE_T_DIR / "images"
    print(f"[RelayFormer] Processing {len(df_meta)} images from {CASE_T_DIR}...")

    records = []
    t_start = time.time()
    orig_shape_t = torch.tensor([[1024, 1024]], device=DEVICE)
    clip_len_t = torch.tensor([1], device=DEVICE)

    for idx, row in df_meta.iterrows():
        p = img_dir / row["filename"]
        try:
            img = Image.open(p).convert("RGB")
            orig_w, orig_h = img.size
            t_img = transform(img).unsqueeze(0).to(DEVICE)
            with torch.inference_mode():
                pred = model(t_img, origin_shape=orig_shape_t, clip_len=clip_len_t)
                pred_prob = torch.sigmoid(pred)
                pred_resized = F.interpolate(pred_prob, size=(orig_h, orig_w), mode="bilinear", align_corners=False)[0, 0].cpu().numpy()

            score = float(np.mean(np.sort(pred_resized.ravel())[-max(int(pred_resized.size * 0.01), 1):]))

            if row["label"] == 1 and pd.notna(row["mask_path"]):
                gt_p = REPO_ROOT / row["mask_path"]
                gt_mask = np.array(Image.open(gt_p).convert("L")) if gt_p.exists() else np.zeros((orig_h, orig_w), dtype=np.uint8)
            else:
                gt_mask = np.zeros((orig_h, orig_w), dtype=np.uint8)

            pm = calc_pixel_metrics(pred_resized, gt_mask, threshold=0.5)

            records.append({
                "sample_id": row["sample_id"],
                "filename": row["filename"],
                "sha256": row["sha256"],
                "relayformer_score": score,
                "relayformer_iou": pm["pixel_iou"],
                "relayformer_f1": pm["pixel_f1"],
                "relayformer_precision": pm["pixel_precision"],
                "relayformer_recall": pm["pixel_recall"],
                "relayformer_far": pm["pixel_far"],
                "latency_ms": (time.time() - t_start) * 1000 / (idx + 1)
            })
        except Exception as e:
            print(f"Error on {row['filename']}: {e}")
            records.append({
                "sample_id": row["sample_id"],
                "filename": row["filename"],
                "sha256": row["sha256"],
                "relayformer_score": 0.5,
                "relayformer_iou": 0.0,
                "relayformer_f1": 0.0,
                "relayformer_precision": 0.0,
                "relayformer_recall": 0.0,
                "relayformer_far": 0.0,
                "latency_ms": 0.0
            })

        if (idx + 1) % 200 == 0 or (idx + 1) == len(df_meta):
            elapsed = time.time() - t_start
            print(f"[RelayFormer] {idx + 1}/{len(df_meta)} images processed ({elapsed:.1f}s, {(elapsed)/(idx+1)*1000:.1f}ms/img)")

    df_out = pd.DataFrame(records)
    df_out.to_csv(CACHE_FILE, index=False)
    print(f"[RelayFormer] Done! Saved {len(df_out)} predictions to {CACHE_FILE}")


if __name__ == "__main__":
    main()
