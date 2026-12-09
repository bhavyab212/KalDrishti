import math
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import torch
import torch.nn as nn
import torch.nn.functional as F
import torchvision.transforms as T
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
opensdi_src = REPO_ROOT / ".local" / "model_sources" / "phase_b_OpenSDI"
if str(opensdi_src) not in sys.path:
    sys.path.insert(0, str(opensdi_src))
from model.MaskCLIP import MaskCLIP


class MLP(nn.Module):
    def __init__(self, in_features, hidden_features, out_features, num_layers=3):
        super().__init__()
        layers = []
        for i in range(num_layers):
            in_f = in_features if i == 0 else hidden_features
            out_f = out_features if i == num_layers - 1 else hidden_features
            layers.append(nn.Linear(in_f, out_f))
        self.layers = nn.ModuleList(layers)

    def forward(self, x):
        for i, l in enumerate(self.layers):
            x = l(x)
            if i < len(self.layers) - 1:
                x = F.gelu(x)
        return x


class PixMLP(nn.Module):
    def __init__(self, in_channels, hidden_channels, out_channels, num_layers=3):
        super().__init__()
        layers = []
        for i in range(num_layers):
            in_c = in_channels if i == 0 else hidden_channels
            out_c = out_channels if i == num_layers - 1 else hidden_channels
            layers.append(nn.Conv2d(in_c, out_c, 1))
        self.layers = nn.ModuleList(layers)

    def forward(self, x):
        for i, l in enumerate(self.layers):
            x = l(x)
            if i < len(self.layers) - 1:
                x = F.gelu(x)
        return x


class SANMaskDecoder(nn.Module):
    def __init__(self):
        super().__init__()
        self.query_mlp = MLP(768, 256, 256, 3)
        self.pix_mlp = PixMLP(768, 256, 256, 3)
        self.refiner = nn.Sequential(
            nn.ConvTranspose2d(256, 256, 2, 2),
            nn.GroupNorm(1, 256),
            nn.GELU(),
            nn.Conv2d(256, 256, 3, padding=1),
            nn.GELU(),
            nn.ConvTranspose2d(256, 256, 2, 2),
            nn.GroupNorm(1, 256),
            nn.GELU(),
            nn.Conv2d(256, 256, 3, padding=1),
        )

    def forward(self, query, pixel_features):
        q = self.query_mlp(query)
        if q.dim() == 2:
            q = q.unsqueeze(1)
        p = self.pix_mlp(pixel_features)
        p = self.refiner(p)
        return torch.einsum("bqc,bchw->bqhw", q, p)


def calc_pixel_metrics(pred_mask: np.ndarray, gt_mask: np.ndarray, threshold: float = 0.5):
    pred_bin = (pred_mask >= threshold).astype(bool)
    gt_bin = (gt_mask > 0).astype(bool)
    tp = np.logical_and(pred_bin, gt_bin).sum()
    fp = np.logical_and(pred_bin, ~gt_bin).sum()
    fn = np.logical_and(~pred_bin, gt_bin).sum()
    tn = np.logical_and(~pred_bin, ~gt_bin).sum()

    denom_iou = tp + fp + fn
    iou = float(tp / denom_iou) if denom_iou > 0 else (1.0 if (tp == 0 and fp == 0 and fn == 0) else 0.0)
    denom_f1 = 2 * tp + fp + fn
    f1 = float(2 * tp / denom_f1) if denom_f1 > 0 else (1.0 if (tp == 0 and fp == 0 and fn == 0) else 0.0)
    prec = float(tp / (tp + fp)) if (tp + fp) > 0 else 0.0
    rec = float(tp / (tp + fn)) if (tp + fn) > 0 else 0.0
    far = float(fp / (fp + tn)) if (fp + tn) > 0 else 0.0
    return {
        "pixel_iou": iou,
        "pixel_f1": f1,
        "pixel_precision": prec,
        "pixel_recall": rec,
        "pixel_far": far,
    }


def main():
    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    print(f"Loading MaskCLIP on {device}...")
    ckpt_path = (
        REPO_ROOT
        / ".local"
        / "models"
        / "phase_b_preparation"
        / "maskclip"
        / "MaskCLIP_sd15_20241103_17_45_16.pth"
    )
    model = MaskCLIP("ViTL-1024")
    model.aggregator.mask_decoder = SANMaskDecoder()
    model = model.to(device)
    ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    model.load_state_dict(ckpt["model"], strict=False)
    model.eval()

    meta_path = REPO_ROOT / "datasets" / "partial_ai_edit" / "metadata.csv"
    df_meta = pd.read_csv(meta_path)
    img_dir = REPO_ROOT / "datasets" / "partial_ai_edit" / "images"
    mask_dir = REPO_ROOT / "datasets" / "partial_ai_edit" / "masks"

    transform = T.Compose([
        T.Resize((1024, 1024)),
        T.ToTensor(),
        T.Normalize(
            mean=[0.48145466, 0.4578275, 0.40821073],
            std=[0.26862954, 0.26130258, 0.27577711],
        ),
    ])

    text = ["an image"] * 2
    with torch.no_grad():
        prompts, tokenized_prompts = model.prompt_learner(model.clip, text, device)
        text_features = model.encode_text(prompts, tokenized_prompts)
        text_features = torch.chunk(text_features, dim=0, chunks=2)
        text_features_mean = torch.stack(
            [text_features[0].mean(0), text_features[1].mean(0)], dim=0
        )
        text_features_mean = text_features_mean / text_features_mean.norm(
            dim=-1, keepdim=True
        )

    records = []
    t0 = time.time()
    n = len(df_meta)
    print(f"Running inference on {n} images...")

    for idx, row in df_meta.iterrows():
        p = img_dir / row["image_id"]
        try:
            img = Image.open(p).convert("RGB")
            w, h = img.size
            t_img = transform(img).unsqueeze(0).to(device)
            with torch.no_grad():
                clip_image = F.interpolate(
                    t_img, size=(224, 224), mode="bilinear", align_corners=True
                )
                model.clip.encode_image(clip_image)
                features = torch.stack([hook.output for hook in model.hooks], dim=2)
                selected_features = [
                    features[:, :, i, :] for i in model.selected_layers
                ]
                selected_features = torch.stack(selected_features, dim=2)
                N, B, L, C = selected_features.shape
                patch_features = selected_features[1:, :, :, :]
                patch_features = [
                    patch_features[:, :, i, :]
                    .permute(1, 2, 0)
                    .reshape(B, C, int(math.sqrt(N - 1)), int(math.sqrt(N - 1)))
                    for i in range(patch_features.shape[2])
                ]
                image_features = model.aggregator.forward_features(
                    t_img, patch_features
                )
                text_feat_proj = model.aggregator.text_projection(
                    text_features_mean.expand(image_features.shape[0], -1, -1)
                )[:, 1, :]
                mask_pred = model.aggregator.mask_decoder(
                    text_feat_proj, image_features
                )
                mask_pred = torch.sigmoid(mask_pred)
                mask_pred_resized = F.interpolate(
                    mask_pred, size=(h, w), mode="bilinear", align_corners=False
                )[0, 0].cpu().numpy()

            score = float(
                np.mean(
                    np.sort(mask_pred_resized.ravel())[
                        -int(mask_pred_resized.size * 0.01) :
                    ]
                )
            )

            # Ground truth mask
            if row["has_mask"] == 1 and pd.notna(row["mask_filename"]):
                gt_p = mask_dir / row["mask_filename"]
                gt_mask = (
                    np.array(Image.open(gt_p).convert("L"))
                    if gt_p.exists()
                    else np.zeros((h, w), dtype=np.uint8)
                )
            else:
                gt_mask = np.zeros((h, w), dtype=np.uint8)

            pm = calc_pixel_metrics(mask_pred_resized, gt_mask, threshold=0.5)

            records.append({
                "image_id": row["image_id"],
                "sha256": row["sha256"],
                "maskclip_score": score,
                "maskclip_iou": pm["pixel_iou"],
                "maskclip_f1": pm["pixel_f1"],
                "maskclip_precision": pm["pixel_precision"],
                "maskclip_recall": pm["pixel_recall"],
                "maskclip_far": pm["pixel_far"],
                "latency_ms": (time.time() - t0) * 1000 / (idx + 1),
            })
        except Exception as e:
            records.append({
                "image_id": row["image_id"],
                "sha256": row["sha256"],
                "maskclip_score": 0.5,
                "maskclip_iou": 0.0,
                "maskclip_f1": 0.0,
                "maskclip_precision": 0.0,
                "maskclip_recall": 0.0,
                "maskclip_far": 0.0,
                "latency_ms": 0.0,
            })

        if (idx + 1) % 100 == 0 or idx == n - 1:
            print(
                f"Processed {idx + 1}/{n} in {time.time() - t0:.1f}s (avg {(time.time() - t0)/(idx+1)*1000:.1f}ms/img)"
            )

    df_out = pd.DataFrame(records)
    cache_path = (
        REPO_ROOT
        / ".local"
        / "phase_b_cache"
        / "maskclip_predictions_case_p.csv"
    )
    df_out.to_csv(cache_path, index=False)
    print(f"Saved {len(df_out)} predictions to {cache_path}")


if __name__ == "__main__":
    main()
