import sys
import json
from pathlib import Path
import os
from PIL import Image
import numpy as np
import cv2
import torch
import torch.nn.functional as F
import torchvision.transforms as T
import timm

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
TEST_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_INPUT", r"C:\Users\bhavy\Music\testing"))
OUT_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_OUTPUT", REPO_ROOT / "reports" / "testing_6_photos"))
VIZ_DIR = OUT_DIR / "visual_evidence"

device = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
print(f"Stage 4: Running DinoLizer on {device}...")

dino_src = REPO_ROOT / ".local" / "model_sources" / "phase_b_dinolizer"
if str(dino_src) not in sys.path:
    sys.path.insert(0, str(dino_src))
from networks.LORA import LoRA_ViT_timm
from networks.wrapper5crops import Wrapper5crops

dino_vit = timm.create_model("vit_base_patch14_reg4_dinov2.lvd142m", num_classes=1, pretrained=False)
dino_model = Wrapper5crops(dino_vit, 504, return_features=True)
dino_model.model = LoRA_ViT_timm(vit_model=dino_model.model, r=64, alpha=64, num_classes=0)

dino_ckpt = REPO_ROOT / ".local" / "models" / "phase_b_preparation" / "dinolizer" / "dinolizer.ckpt"
dino_sd = torch.load(dino_ckpt, map_location="cpu", weights_only=True)["state_dict"]
dino_sd = {k.replace("net.", ""): dino_sd[k] for k in dino_sd}
dino_sd = {k.replace("model.", ""): dino_sd[k] for k in dino_sd if "pos_weight" not in k}
dino_model.load_state_dict(dino_sd)
dino_model = dino_model.to(device).eval()

dino_tf = T.Compose([
    T.Resize((504, 504)),
    T.ToTensor(),
    T.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

image_files = sorted(list(TEST_DIR.glob("*.jpeg")) + list(TEST_DIR.glob("*.jpg")) + list(TEST_DIR.glob("*.png")))
results = {}

for idx, p in enumerate(image_files):
    stem = f"photo_{idx+1}"
    pil_img = Image.open(p).convert("RGB")
    orig_w, orig_h = pil_img.size
    img_bgr = cv2.imread(str(p))
    
    t_dino = dino_tf(pil_img).unsqueeze(0).to(device)
    with torch.inference_mode():
        _, features = dino_model(t_dino)
        patch_logits = dino_model.cls_head(features[:, 5:, :])
        probs = torch.softmax(patch_logits, dim=-1)[0]
        diff_prob = probs[:, 2].reshape(1, 1, 36, 36)
        diff_map = F.interpolate(diff_prob, size=(orig_h, orig_w), mode="bilinear", align_corners=False)[0, 0].cpu().numpy()
        dinolizer_score = float(np.percentile(diff_map, 95))
        
    dino_color = cv2.applyColorMap((np.clip(diff_map, 0, 1) * 255).astype(np.uint8), cv2.COLORMAP_TURBO)
    dino_overlay = cv2.addWeighted(img_bgr, 0.60, dino_color, 0.40, 0)
    cv2.imwrite(str(VIZ_DIR / f"{stem}_dinolizer_overlay.jpg"), dino_overlay)
    
    results[p.name] = {
        "dinolizer_score": round(dinolizer_score, 4)
    }
    print(f"  [{idx+1}/6] {p.name}: DinoLizer Score={dinolizer_score:.4f}")

with open(OUT_DIR / "stage4_dinolizer.json", "w") as f:
    json.dump(results, f, indent=2)
print("Stage 4 complete! Saved to stage4_dinolizer.json")
