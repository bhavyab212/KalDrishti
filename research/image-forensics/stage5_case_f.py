import sys
import json
import yaml
from pathlib import Path
import os
from PIL import Image
import numpy as np
import cv2
import torch
import torchvision.transforms as T
from safetensors.torch import load_file
from efficientnet_pytorch import EfficientNet

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
TEST_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_INPUT", r"C:\Users\bhavy\Music\testing"))
OUT_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_OUTPUT", REPO_ROOT / "reports" / "testing_6_photos"))
VIZ_DIR = OUT_DIR / "visual_evidence"

device = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
print(f"Stage 5: Running Case F (DFD-HR MoE & SBI) on {device}...")

mars_src = REPO_ROOT / ".local" / "model_sources" / "phase_b_mars" / "src"
if str(mars_src) not in sys.path:
    sys.path.insert(0, str(mars_src))
from mars.models.dfd_hr.detector import DFDHRDetector

dfd_cfg_path = REPO_ROOT / ".local" / "models" / "phase_b_preparation" / "dfd_hr" / "config.yaml"
with open(dfd_cfg_path, "r") as f:
    dfd_cfg = yaml.safe_load(f)

dfd_det = DFDHRDetector.from_config(dfd_cfg)
dfd_net = dfd_det.build_network()
dfd_weights = REPO_ROOT / ".local" / "models" / "phase_b_preparation" / "dfd_hr" / "model.safetensors"
dfd_net.load_state_dict(load_file(str(dfd_weights)), strict=False)
dfd_net = dfd_net.to(device).eval()

dfd_tf = T.Compose([
    T.Resize((448, 448)),
    T.ToTensor(),
    T.Normalize(mean=[0.48145466, 0.4578275, 0.40821073], std=[0.26862954, 0.26130258, 0.27577711])
])

sbi_dir = REPO_ROOT / ".local" / "models" / "face_manipulation" / "sbi_detector"
sbi_sd = torch.load(sbi_dir / "model.pth", map_location="cpu", weights_only=True)["model_state_dict"]
sbi_net_sd = {k.replace("net.", ""): v for k, v in sbi_sd.items() if k.startswith("net.")}
sbi_model = EfficientNet.from_name("efficientnet-b4", num_classes=2).to(device)
sbi_model.load_state_dict(sbi_net_sd)
sbi_model.eval()

sbi_tf = T.Compose([
    T.Resize((380, 380)),
    T.ToTensor(),
    T.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

with open(OUT_DIR / "stage1_physical.json") as f:
    stg1 = json.load(f)

stg1_map = {item["filename"]: item for item in stg1}
image_files = sorted(list(TEST_DIR.glob("*.jpeg")) + list(TEST_DIR.glob("*.jpg")) + list(TEST_DIR.glob("*.png")))
results = {}
valid_tensor = torch.ones((1, 1), dtype=torch.bool, device=device)

for idx, p in enumerate(image_files):
    stem = f"photo_{idx+1}"
    pil_img = Image.open(p).convert("RGB")
    orig_w, orig_h = pil_img.size
    img_bgr = cv2.imread(str(p))
    faces = stg1_map[p.name]["faces"]
    
    face_details = []
    face_overlay = img_bgr.copy()
    
    for f_idx, f_info in enumerate(faces):
        x, y, w, h = f_info["box"]
        pad_x = int(w * 0.15)
        pad_y = int(h * 0.15)
        x1 = max(0, x - pad_x)
        y1 = max(0, y - pad_y)
        x2 = min(orig_w, x + w + pad_x)
        y2 = min(orig_h, y + h + pad_y)
        face_crop_pil = pil_img.crop((x1, y1, x2, y2))
        
        # DFD-HR
        dfd_tensor = dfd_tf(face_crop_pil).unsqueeze(0).unsqueeze(0).to(device)
        with torch.inference_mode():
            dfd_out = dfd_net(dfd_tensor, valid_tensor)
            dfd_score = float(torch.softmax(dfd_out.logits, dim=-1)[0, 1].item())
            
        # SBI
        sbi_tensor = sbi_tf(face_crop_pil).unsqueeze(0).to(device)
        with torch.inference_mode():
            sbi_logits = sbi_model(sbi_tensor)
            sbi_score = float(torch.softmax(sbi_logits, dim=-1)[0, 1].item())
            
        face_details.append({
            "face_id": f_idx,
            "box": [x, y, w, h],
            "dfd_hr_score": round(dfd_score, 4),
            "sbi_score": round(sbi_score, 4)
        })
        
        is_fake = (dfd_score > 0.65 or sbi_score > 0.60)
        box_color = (0, 0, 255) if is_fake else (0, 255, 0)
        cv2.rectangle(face_overlay, (x, y), (x+w, y+h), box_color, 3)
        label_text = f"F{f_idx+1}: DFD={dfd_score:.2f}, SBI={sbi_score:.2f}"
        cv2.putText(face_overlay, label_text, (x, max(20, y-10)), cv2.FONT_HERSHEY_SIMPLEX, 0.55, box_color, 2)
        
    cv2.imwrite(str(VIZ_DIR / f"{stem}_faces.jpg"), face_overlay)
    max_dfd = max([f["dfd_hr_score"] for f in face_details]) if face_details else 0.0
    max_sbi = max([f["sbi_score"] for f in face_details]) if face_details else 0.0
    
    results[p.name] = {
        "faces_detected": len(faces),
        "max_dfd_hr_score": round(max_dfd, 4),
        "max_sbi_score": round(max_sbi, 4),
        "face_details": face_details
    }
    print(f"  [{idx+1}/6] {p.name}: Faces={len(faces)}, MaxDFD={max_dfd:.4f}, MaxSBI={max_sbi:.4f}")

with open(OUT_DIR / "stage5_case_f.json", "w") as f:
    json.dump(results, f, indent=2)
print("Stage 5 complete! Saved to stage5_case_f.json")
