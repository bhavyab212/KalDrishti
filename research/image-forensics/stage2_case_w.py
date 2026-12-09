import json
from pathlib import Path
import os
from PIL import Image
import torch
import torchvision.transforms as T
import timm
from transformers import AutoImageProcessor, AutoModelForImageClassification
from safetensors.torch import load_file

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
TEST_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_INPUT", r"C:\Users\bhavy\Music\testing"))
OUT_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_OUTPUT", REPO_ROOT / "reports" / "testing_6_photos"))

device = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
print(f"Stage 2: Running Case W (SwinV2 + Detectra) on {device}...")

swin_dir = REPO_ROOT / ".local" / "models" / "haywoodsloan_swinv2"
swin_proc = AutoImageProcessor.from_pretrained(str(swin_dir), local_files_only=True)
swin_model = AutoModelForImageClassification.from_pretrained(str(swin_dir), local_files_only=True).to(device).eval()
swin_ai_index, = (int(index) for index, label in swin_model.config.id2label.items()
                 if label.casefold() == "artificial")

detectra_dir = REPO_ROOT / ".local" / "models" / "detectra_v1"
detectra_model = timm.create_model("vit_small_patch16_384.augreg_in21k_ft_in1k", pretrained=False, num_classes=1)
state = load_file(str(detectra_dir / "model.safetensors"), device="cpu")
if state and all(key.startswith("vit.") for key in state):
    state = {key[len("vit."):]: value for key, value in state.items()}
detectra_model.load_state_dict(state, strict=True)
detectra_model = detectra_model.to(device).eval()

detectra_tf = T.Compose([
    T.Resize(440),
    T.CenterCrop(384),
    T.ToTensor(),
    T.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

image_files = sorted(list(TEST_DIR.glob("*.jpeg")) + list(TEST_DIR.glob("*.jpg")) + list(TEST_DIR.glob("*.png")))
results = {}

for idx, p in enumerate(image_files):
    pil_img = Image.open(p).convert("RGB")
    swin_inputs = swin_proc(images=pil_img, return_tensors="pt").to(device)
    with torch.inference_mode():
        swin_out = swin_model(**swin_inputs)
        swin_probs = torch.softmax(swin_out.logits, dim=-1)[0]
        swin_score = float(swin_probs[swin_ai_index].item())
        swin_real_score = float(swin_probs[1 - swin_ai_index].item())
        
        det_out = detectra_model(detectra_tf(pil_img).unsqueeze(0).to(device))
        detectra_score = float(torch.sigmoid(det_out).item())
        
    ens_score = (swin_score + detectra_score) / 2.0
    results[p.name] = {
        "swinv2_score": round(swin_score, 4),
        "swinv2_real_score": round(swin_real_score, 4),
        "detectra_score": round(detectra_score, 4),
        "case_w_ensemble": round(ens_score, 4)
    }
    print(f"  [{idx+1}/6] {p.name}: SwinV2={swin_score:.4f}, Detectra={detectra_score:.4f}, W_Ensemble={ens_score:.4f}")

with open(OUT_DIR / "stage2_case_w.json", "w") as f:
    json.dump(results, f, indent=2)
print("Stage 2 complete! Saved to stage2_case_w.json")
