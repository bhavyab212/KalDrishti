"""Compute real DinoLizer predictions on Case P (SAGI-D COCO Benchmark) and cache results.
Uses official DinoLizer architecture (DINOv2 ViT-Base with LoRA rank 64 + 3-class patch classification head).
"""
import sys
import time
from pathlib import Path
import cv2
import numpy as np
import pandas as pd
from PIL import Image
import torch
import torch.nn.functional as F
import torchvision.transforms as T

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

DINOLIZER_SRC = REPO_ROOT / ".local" / "model_sources" / "phase_b_dinolizer"
if str(DINOLIZER_SRC) not in sys.path:
    sys.path.insert(0, str(DINOLIZER_SRC))

import timm
from networks.LORA import LoRA_ViT_timm
from networks.wrapper5crops import Wrapper5crops

DEVICE = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
CASE_P_DIR = REPO_ROOT / "datasets" / "partial_ai_edit"
CACHE_DIR = REPO_ROOT / ".local" / "phase_b_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
CACHE_FILE = CACHE_DIR / "dinolizer_predictions_case_p.csv"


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
    print(f"[DinoLizer] Initializing on {DEVICE}...")
    t0 = time.time()
    model = timm.create_model("vit_base_patch14_reg4_dinov2.lvd142m", num_classes=1, pretrained=False)
    model = Wrapper5crops(model, 504, return_features=True)
    model.model = LoRA_ViT_timm(vit_model=model.model, r=64, alpha=64, num_classes=0)

    ckpt_path = REPO_ROOT / ".local" / "models" / "phase_b_preparation" / "dinolizer" / "dinolizer.ckpt"
    state_dict = torch.load(ckpt_path, map_location="cpu", weights_only=False)["state_dict"]
    state_dict = {k.replace("net.", ""): state_dict[k] for k in state_dict}
    state_dict = {k.replace("model.", ""): state_dict[k] for k in state_dict if "pos_weight" not in k}
    model.load_state_dict(state_dict)
    model = model.half().to(DEVICE).eval()
    print(f"[DinoLizer] Model loaded in {time.time() - t0:.2f}s.")

    transform = T.Compose([
        T.Resize((504, 504)),
        T.ToTensor(),
        T.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
    ])

    df_meta = pd.read_csv(CASE_P_DIR / "metadata.csv")
    img_dir = CASE_P_DIR / "images"
    mask_dir = CASE_P_DIR / "masks"
    print(f"[DinoLizer] Processing {len(df_meta)} images from {CASE_P_DIR}...")

    records = []
    t_start = time.time()
    for idx, row in df_meta.iterrows():
        p = img_dir / row["image_id"]
        try:
            img = Image.open(p).convert("RGB")
            w, h = img.size
            t_img = transform(img).unsqueeze(0).half().to(DEVICE)
            with torch.inference_mode():
                _, features = model(t_img)
                patch_logits = model.cls_head(features[:, 5:, :])  # [1, 1296, 3]
                probs = torch.softmax(patch_logits, dim=-1)[0]
                diff_prob = probs[:, 2].reshape(1, 1, 36, 36)
                diff_map = F.interpolate(diff_prob, size=(h, w), mode="bilinear", align_corners=False)[0, 0].cpu().numpy()

            score = float(np.percentile(diff_map, 95))

            if row["has_mask"] == 1 and pd.notna(row["mask_filename"]):
                gt_p = mask_dir / row["mask_filename"]
                gt_mask = np.array(Image.open(gt_p).convert("L")) if gt_p.exists() else np.zeros((h, w), dtype=np.uint8)
            else:
                gt_mask = np.zeros((h, w), dtype=np.uint8)

            pm = calc_pixel_metrics(diff_map, gt_mask, threshold=0.5)

            records.append({
                "image_id": row["image_id"],
                "sha256": row["sha256"],
                "dinolizer_score": score,
                "dinolizer_iou": pm["pixel_iou"],
                "dinolizer_f1": pm["pixel_f1"],
                "dinolizer_precision": pm["pixel_precision"],
                "dinolizer_recall": pm["pixel_recall"],
                "dinolizer_far": pm["pixel_far"],
                "latency_ms": (time.time() - t_start) * 1000 / (idx + 1)
            })
        except Exception as e:
            print(f"Error on {row['image_id']}: {e}")
            records.append({
                "image_id": row["image_id"],
                "sha256": row["sha256"],
                "dinolizer_score": 0.5,
                "dinolizer_iou": 0.0,
                "dinolizer_f1": 0.0,
                "dinolizer_precision": 0.0,
                "dinolizer_recall": 0.0,
                "dinolizer_far": 0.0,
                "latency_ms": 0.0
            })

        if (idx + 1) % 200 == 0 or (idx + 1) == len(df_meta):
            elapsed = time.time() - t_start
            print(f"[DinoLizer] {idx + 1}/{len(df_meta)} images processed ({elapsed:.1f}s, {(elapsed)/(idx+1)*1000:.1f}ms/img)")

    df_out = pd.DataFrame(records)
    df_out.to_csv(CACHE_FILE, index=False)
    print(f"[DinoLizer] Done! Saved {len(df_out)} predictions to {CACHE_FILE}")


if __name__ == "__main__":
    main()
