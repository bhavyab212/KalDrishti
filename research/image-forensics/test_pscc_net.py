import sys
import os
import time
from pathlib import Path
import torch
import torch.nn as nn
import torch.nn.functional as F
import numpy as np
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
PSCC_IMPL = REPO_ROOT / "models_impl" / "pscc_net"
if str(PSCC_IMPL) not in sys.path:
    sys.path.insert(0, str(PSCC_IMPL))

from models.seg_hrnet import get_seg_model
from models.seg_hrnet_config import get_hrnet_cfg
from models.NLCDetection import NLCDetection
from models.detection_head import DetectionHead
from utils.config import get_pscc_args

def clean_state(raw):
    s = raw.get("state_dict", raw.get("model", raw)) if isinstance(raw, dict) else raw
    return {k[len("module."):] if k.startswith("module.") else k: v for k, v in s.items()}

device = "cuda:0" if torch.cuda.is_available() else "cpu"
print(f"Testing PSCC-Net on device: {device}")

if "cuda" in device:
    torch.cuda.reset_peak_memory_stats()
    torch.cuda.empty_cache()

args = get_pscc_args()

# 1. Backbone FENet
fe_cfg = get_hrnet_cfg()
fe_net = get_seg_model(fe_cfg)
fe_path = REPO_ROOT / ".local" / "models" / "partial_ai_edit" / "pscc_net" / "HRNet.pth"
state = clean_state(torch.load(fe_path, map_location=device, weights_only=False))
fe_net.load_state_dict(state, strict=True)
fe_net = fe_net.to(device).eval()

# 2. Localization head SegNet
seg_net = NLCDetection(args)
seg_path = REPO_ROOT / ".local" / "models" / "partial_ai_edit" / "pscc_net" / "NLCDetection.pth"
state = clean_state(torch.load(seg_path, map_location=device, weights_only=False))
seg_net.load_state_dict(state, strict=True)
seg_net = seg_net.to(device).eval()

# 3. Classification head ClsNet
cls_net = DetectionHead(args)
cls_path = REPO_ROOT / ".local" / "models" / "partial_ai_edit" / "pscc_net" / "DetectionHead.pth"
state = clean_state(torch.load(cls_path, map_location=device, weights_only=False))
cls_net.load_state_dict(state, strict=True)
cls_net = cls_net.to(device).eval()

print("All 3 PSCC-Net networks loaded with clean state dicts!")

# Sample image
sample_img_path = list((REPO_ROOT / "datasets" / "partial_ai_edit" / "images").glob("*.jpg"))[0]
with Image.open(sample_img_path) as im:
    rgb = im.convert("RGB")
    W, H = rgb.size
    arr = np.array(rgb).astype(np.float32) / 255.0
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    norm = (arr - mean) / std
    tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(device)

start = time.perf_counter()
with torch.no_grad():
    feat = fe_net(tensor)
    pred_mask = seg_net(feat)[0]
    pred_mask = F.interpolate(pred_mask, size=(H, W), mode="bilinear", align_corners=True)
    mask_prob = torch.sigmoid(pred_mask)[0, 0].cpu().numpy()
    
    pred_logit = cls_net(feat)
    prob_fake = F.softmax(pred_logit, dim=1)[0, 1].item()

elapsed = time.perf_counter() - start

print(f"Inference elapsed: {elapsed*1000:.2f} ms")
print(f"Localization mask shape: {mask_prob.shape}, range: [{mask_prob.min():.4f}, {mask_prob.max():.4f}]")
print(f"Manipulation probability (fake class): {prob_fake:.4f}")

if "cuda" in device:
    peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024)
    print(f"Peak VRAM allocated: {peak_vram:.2f} MiB")
