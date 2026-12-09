import sys
import json
from pathlib import Path
import os
import codecs
from PIL import Image
import numpy as np
import cv2
import torch

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
TEST_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_INPUT", r"C:\Users\bhavy\Music\testing"))
OUT_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_OUTPUT", REPO_ROOT / "reports" / "testing_6_photos"))
VIZ_DIR = OUT_DIR / "visual_evidence"

device = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
print(f"Stage 3: Running TruFor Phase 3 on {device}...")

trufor_impl = REPO_ROOT / "models_impl" / "trufor"
if str(trufor_impl) not in sys.path:
    sys.path.insert(0, str(trufor_impl))
from config import _C as trufor_cfg
from models.cmx.builder_np_conf import myEncoderDecoder as confcmx

trufor_cfg.defrost()
trufor_cfg.merge_from_file(str(trufor_impl / "trufor.yaml"))
trufor_cfg.MODEL.EXTRA.NP_OUT_CHANNELS = 1
trufor_cfg.freeze()

trufor_weights = REPO_ROOT / ".local" / "models" / "traditional_manipulation" / "trufor_ph3" / "trufor.pth.tar"
torch.serialization.add_safe_globals([
    codecs.encode, np.core.multiarray.scalar, np.dtype, type(np.dtype("float32")), type(np.dtype("float64"))
])
trufor_ckpt = torch.load(trufor_weights, map_location="cpu", weights_only=True)
raw = trufor_ckpt.get("state_dict", trufor_ckpt.get("model", trufor_ckpt)) if isinstance(trufor_ckpt, dict) else trufor_ckpt
clean_sd = {k[len("module."):] if k.startswith("module.") else k: v for k, v in raw.items()}
trufor_model = confcmx(cfg=trufor_cfg)
trufor_model.load_state_dict(clean_sd, strict=True)
trufor_model = trufor_model.to(device).eval()

image_files = sorted(list(TEST_DIR.glob("*.jpeg")) + list(TEST_DIR.glob("*.jpg")) + list(TEST_DIR.glob("*.png")))
results = {}

for idx, p in enumerate(image_files):
    stem = f"photo_{idx+1}"
    pil_img = Image.open(p).convert("RGB")
    orig_w, orig_h = pil_img.size
    img_bgr = cv2.imread(str(p))
    
    # Cap max dimension to 1024 for memory safety
    if max(orig_w, orig_h) > 1024:
        scale = 1024.0 / max(orig_w, orig_h)
        eval_w, eval_h = int(orig_w * scale), int(orig_h * scale)
        eval_img = pil_img.resize((eval_w, eval_h), Image.Resampling.BILINEAR)
    else:
        eval_img = pil_img
        
    arr = np.array(eval_img)
    tensor = torch.from_numpy(arr).permute(2, 0, 1).float() / 255.0
    tensor = tensor.unsqueeze(0).to(device)
    
    with torch.inference_mode():
        outputs = trufor_model(tensor)
        loc_prob = torch.softmax(outputs[0], dim=1)[0, 1]
        loc_map = loc_prob.cpu().numpy()
        det = outputs[2]
        trufor_score = float(torch.sigmoid(det).item()) if det is not None else float(loc_map.mean())
        
    norm_map = np.clip(loc_map, 0, 1)
    heat_color = cv2.applyColorMap((norm_map * 255).astype(np.uint8), cv2.COLORMAP_JET)
    heat_color_resized = cv2.resize(heat_color, (orig_w, orig_h))
    trufor_overlay = cv2.addWeighted(img_bgr, 0.60, heat_color_resized, 0.40, 0)
    cv2.imwrite(str(VIZ_DIR / f"{stem}_trufor_overlay.jpg"), trufor_overlay)
    
    results[p.name] = {
        "trufor_integrity_score": round(trufor_score, 4),
        "max_anomaly_cluster": round(float(norm_map.max()), 4),
        "mean_anomaly_score": round(float(norm_map.mean()), 4),
        "area_flagged_ratio": round(float((norm_map > 0.50).mean()), 4)
    }
    print(f"  [{idx+1}/6] {p.name}: TruFor Integrity={trufor_score:.4f}, FlaggedArea={results[p.name]['area_flagged_ratio']*100:.1f}%")

with open(OUT_DIR / "stage3_trufor.json", "w") as f:
    json.dump(results, f, indent=2)
print("Stage 3 complete! Saved to stage3_trufor.json")
