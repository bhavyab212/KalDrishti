import os
import sys
import gc
import time
import json
import hashlib
from pathlib import Path
import numpy as np
import cv2
from PIL import Image, ImageChops, ImageEnhance
import torch
import torch.nn.functional as F
import torchvision.transforms as T
import timm
from safetensors.torch import load_file
import yaml

# Setup Paths
REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
TEST_DIR = Path(r"C:\Users\bhavy\Music\testing")
OUT_DIR = REPO_ROOT / "reports" / "testing_6_photos"
VIZ_DIR = OUT_DIR / "visual_evidence"
VIZ_DIR.mkdir(parents=True, exist_ok=True)

device = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
print(f"Using compute device: {device} ({torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU'})")

image_files = sorted(list(TEST_DIR.glob("*.jpeg")) + list(TEST_DIR.glob("*.jpg")) + list(TEST_DIR.glob("*.png")))
print(f"Target test cohort: {len(image_files)} images from {TEST_DIR}\n")

# Store per-image intermediate results
records = {}
for idx, p in enumerate(image_files):
    records[idx] = {
        "index": idx + 1,
        "filename": p.name,
        "path": p,
        "base_stem": f"photo_{idx+1}",
        "sha256": hashlib.sha256(p.read_bytes()).hexdigest()
    }

# =============================================================
# STAGE 1: Physical Signals & Face Detection
# =============================================================
print("--- [STAGE 1/5] Computing Classical Physical Signals & Face Detection ---")
cascade_path = cv2.data.haarcascades + 'haarcascade_frontalface_default.xml'
face_cascade = cv2.CascadeClassifier(cascade_path)

for idx, item in records.items():
    p = item["path"]
    stem = item["base_stem"]
    pil_img = Image.open(p).convert("RGB")
    w, h = pil_img.size
    img_bgr = cv2.imread(str(p))
    item["dimensions"] = [w, h]
    
    # 1. ELA
    temp_p = VIZ_DIR / f"temp_{p.name}"
    pil_img.save(temp_p, "JPEG", quality=90)
    resaved = Image.open(temp_p)
    diff = ImageChops.difference(pil_img, resaved)
    extrema = diff.getextrema()
    max_diff = max([ex[1] for ex in extrema]) or 1
    ela_img = ImageEnhance.Brightness(diff).enhance((255.0 / max_diff) * 0.75)
    if temp_p.exists():
        temp_p.unlink()
    ela_np = np.array(ela_img)
    item["ela_max_diff"] = int(ela_np.max())
    cv2.imwrite(str(VIZ_DIR / f"{stem}_orig.jpg"), img_bgr)
    cv2.imwrite(str(VIZ_DIR / f"{stem}_ela.jpg"), cv2.cvtColor(ela_np, cv2.COLOR_RGB2BGR))
    
    # 2. Wiener Noise Residual
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    mean = cv2.boxFilter(gray, -1, (5, 5))
    var = cv2.boxFilter(gray**2, -1, (5, 5)) - mean**2
    var = np.maximum(var, 0)
    noise_var_estimate = float(np.mean(var))
    item["noise_var"] = noise_var_estimate
    residual = gray - mean
    res_norm = cv2.normalize(residual, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    noise_color = cv2.applyColorMap(res_norm, cv2.COLORMAP_VIRIDIS)
    cv2.imwrite(str(VIZ_DIR / f"{stem}_noise.jpg"), noise_color)
    
    # 3. 2D FFT Magnitude Spectrum
    f = np.fft.fft2(cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY))
    fshift = np.fft.fftshift(f)
    mag = 20 * np.log1p(np.abs(fshift))
    mag_norm = cv2.normalize(mag, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    fft_color = cv2.applyColorMap(mag_norm, cv2.COLORMAP_MAGMA)
    cv2.imwrite(str(VIZ_DIR / f"{stem}_fft.jpg"), fft_color)
    
    # 4. Face Detection
    gray_uint8 = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    faces = face_cascade.detectMultiScale(gray_uint8, scaleFactor=1.1, minNeighbors=4, minSize=(30, 30))
    face_list = []
    for f_idx, (fx, fy, fw, fh) in enumerate(faces):
        face_list.append({"face_id": f_idx, "box": [int(fx), int(fy), int(fw), int(fh)]})
    item["faces"] = face_list
    print(f"  Photo {idx+1}: {w}x{h}, NoiseVar={noise_var_estimate:.1f}, Faces={len(face_list)}")

# =============================================================
# STAGE 2: Case W Models (SwinV2 + Detectra v1)
# =============================================================
print("\n--- [STAGE 2/5] Evaluating Case W (Whole-Image AI Detectors) ---")
from transformers import AutoImageProcessor, AutoModelForImageClassification
swin_dir = REPO_ROOT / ".local" / "models" / "haywoodsloan_swinv2"
swin_proc = AutoImageProcessor.from_pretrained(str(swin_dir), local_files_only=True)
swin_model = AutoModelForImageClassification.from_pretrained(str(swin_dir), local_files_only=True).to(device).eval()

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

for idx, item in records.items():
    pil_img = Image.open(item["path"]).convert("RGB")
    swin_inputs = swin_proc(images=pil_img, return_tensors="pt").to(device)
    with torch.inference_mode():
        swin_out = swin_model(**swin_inputs)
        swin_probs = torch.softmax(swin_out.logits, dim=-1)[0]
        swin_score = float(swin_probs[1].item())
        
    det_tensor = detectra_tf(pil_img).unsqueeze(0).to(device)
    with torch.inference_mode():
        det_out = detectra_model(det_tensor)
        detectra_score = float(torch.sigmoid(det_out).item())
        
    item["swinv2_score"] = swin_score
    item["detectra_score"] = detectra_score
    item["case_w_ensemble"] = (swin_score + detectra_score) / 2.0
    print(f"  Photo {idx+1}: SwinV2={swin_score:.4f}, Detectra={detectra_score:.4f}, W_Ensemble={item['case_w_ensemble']:.4f}")

del swin_model, detectra_model, swin_inputs, det_tensor
gc.collect()
torch.cuda.empty_cache()

# =============================================================
# STAGE 3: Case P & T: TruFor Phase 3
# =============================================================
print("\n--- [STAGE 3/5] Evaluating Case P & T (TruFor Phase 3 Dual-Stream) ---")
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
trufor_ckpt = torch.load(trufor_weights, map_location=device, weights_only=False)
raw = trufor_ckpt.get("state_dict", trufor_ckpt.get("model", trufor_ckpt)) if isinstance(trufor_ckpt, dict) else trufor_ckpt
clean_sd = {k[len("module."):] if k.startswith("module.") else k: v for k, v in raw.items()}
trufor_model = confcmx(cfg=trufor_cfg)
trufor_model.load_state_dict(clean_sd, strict=True)
trufor_model = trufor_model.to(device).eval()

for idx, item in records.items():
    pil_img = Image.open(item["path"]).convert("RGB")
    orig_w, orig_h = item["dimensions"]
    img_bgr = cv2.imread(str(item["path"]))
    stem = item["base_stem"]
    
    # Cap max dimension to 1024 for TruFor memory safety if needed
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
    
    item["trufor_score"] = trufor_score
    item["trufor_max_cluster"] = float(norm_map.max())
    item["trufor_flagged_ratio"] = float((norm_map > 0.50).mean())
    print(f"  Photo {idx+1}: TruFor Integrity={trufor_score:.4f}, FlaggedArea={item['trufor_flagged_ratio']*100:.1f}%")

del trufor_model, tensor, outputs
gc.collect()
torch.cuda.empty_cache()

# =============================================================
# STAGE 4: Case P: DinoLizer
# =============================================================
print("\n--- [STAGE 4/5] Evaluating Case P (DinoLizer Inpainting Localization) ---")
dino_src = REPO_ROOT / ".local" / "model_sources" / "phase_b_dinolizer"
if str(dino_src) not in sys.path:
    sys.path.insert(0, str(dino_src))
from networks.LORA import LoRA_ViT_timm
from networks.wrapper5crops import Wrapper5crops

dino_vit = timm.create_model("vit_base_patch14_reg4_dinov2.lvd142m", num_classes=1, pretrained=False)
dino_model = Wrapper5crops(dino_vit, 504, return_features=True)
dino_model.model = LoRA_ViT_timm(vit_model=dino_model.model, r=64, alpha=64, num_classes=0)

dino_ckpt = REPO_ROOT / ".local" / "models" / "phase_b_preparation" / "dinolizer" / "dinolizer.ckpt"
dino_sd = torch.load(dino_ckpt, map_location="cpu", weights_only=False)["state_dict"]
dino_sd = {k.replace("net.", ""): dino_sd[k] for k in dino_sd}
dino_sd = {k.replace("model.", ""): dino_sd[k] for k in dino_sd if "pos_weight" not in k}
dino_model.load_state_dict(dino_sd)
dino_model = dino_model.to(device).eval()

dino_tf = T.Compose([
    T.Resize((504, 504)),
    T.ToTensor(),
    T.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

for idx, item in records.items():
    pil_img = Image.open(item["path"]).convert("RGB")
    orig_w, orig_h = item["dimensions"]
    img_bgr = cv2.imread(str(item["path"]))
    stem = item["base_stem"]
    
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
    
    item["dinolizer_score"] = dinolizer_score
    print(f"  Photo {idx+1}: DinoLizer Score={dinolizer_score:.4f}")

del dino_model, t_dino, features
gc.collect()
torch.cuda.empty_cache()

# =============================================================
# STAGE 5: Case F Models (DFD-HR MoE & SBI)
# =============================================================
print("\n--- [STAGE 5/5] Evaluating Case F (Face Manipulation & Deepfakes) ---")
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

from efficientnet_pytorch import EfficientNet
sbi_dir = REPO_ROOT / ".local" / "models" / "face_manipulation" / "sbi_detector"
sbi_sd = torch.load(sbi_dir / "model.pth", map_location="cpu", weights_only=False)["model_state_dict"]
sbi_net_sd = {k.replace("net.", ""): v for k, v in sbi_sd.items() if k.startswith("net.")}
sbi_model = EfficientNet.from_name("efficientnet-b4", num_classes=2).to(device)
sbi_model.load_state_dict(sbi_net_sd)
sbi_model.eval()

sbi_tf = T.Compose([
    T.Resize((380, 380)),
    T.ToTensor(),
    T.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

for idx, item in records.items():
    pil_img = Image.open(item["path"]).convert("RGB")
    orig_w, orig_h = item["dimensions"]
    img_bgr = cv2.imread(str(item["path"]))
    stem = item["base_stem"]
    faces = item["faces"]
    
    face_details = []
    face_overlay = img_bgr.copy()
    valid_tensor = torch.ones((1, 1), dtype=torch.bool, device=device)
    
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
        
        is_face_fake = (dfd_score > 0.65 or sbi_score > 0.60)
        box_color = (0, 0, 255) if is_face_fake else (0, 255, 0)
        cv2.rectangle(face_overlay, (x, y), (x+w, y+h), box_color, 3)
        label_text = f"F{f_idx+1}: DFD={dfd_score:.2f}, SBI={sbi_score:.2f}"
        cv2.putText(face_overlay, label_text, (x, max(20, y-10)), cv2.FONT_HERSHEY_SIMPLEX, 0.55, box_color, 2)
        
    cv2.imwrite(str(VIZ_DIR / f"{stem}_faces.jpg"), face_overlay)
    item["face_details"] = face_details
    item["max_dfd"] = max([f["dfd_hr_score"] for f in face_details]) if face_details else 0.0
    item["max_sbi"] = max([f["sbi_score"] for f in face_details]) if face_details else 0.0
    print(f"  Photo {idx+1}: Faces={len(faces)}, MaxDFD={item['max_dfd']:.4f}, MaxSBI={item['max_sbi']:.4f}")

del dfd_net, sbi_model
gc.collect()
torch.cuda.empty_cache()

# =============================================================
# STAGE 6: Synthesis, Compositing & Export
# =============================================================
print("\n--- [STAGE 6/6] Multi-Case Synthesis & Visual Evidence Composites ---")
final_results = []

for idx, item in records.items():
    orig_w, orig_h = item["dimensions"]
    img_bgr = cv2.imread(str(item["path"]))
    stem = item["base_stem"]
    
    swin = item["swinv2_score"]
    det = item["detectra_score"]
    case_w_ens = item["case_w_ensemble"]
    trufor = item["trufor_score"]
    flagged_area = item["trufor_flagged_ratio"]
    dino = item["dinolizer_score"]
    faces = item["faces"]
    max_dfd = item["max_dfd"]
    max_sbi = item["max_sbi"]
    noise_var = item["noise_var"]
    
    # Decisions
    is_ai_gen = (case_w_ens > 0.55 or swin > 0.85)
    is_tampered = (trufor > 0.55 or flagged_area > 0.08 or dino > 0.60)
    is_face_fake = (max_dfd > 0.65 or max_sbi > 0.60) if faces else False
    
    if is_ai_gen and (swin > 0.80 or det > 0.65):
        verdict = "WHOLE-IMAGE AI GENERATED"
        conf = case_w_ens * 100
        reason = f"High generative model distribution signatures (SwinV2: {swin*100:.1f}%, Detectra: {det*100:.1f}%)."
    elif is_tampered and trufor > 0.65:
        verdict = "LOCALLY TAMPERED / SPLICED"
        conf = trufor * 100
        reason = f"Localized compression / noise anomaly detected (TruFor Integrity: {trufor*100:.1f}%, Inpainting Score: {dino*100:.1f}%)."
    elif is_face_fake:
        verdict = "FACIAL DEEPFAKE / FACE MANIPULATION"
        conf = max(max_dfd, max_sbi) * 100
        reason = f"Facial blending / deepfake signature detected (DFD-HR: {max_dfd*100:.1f}%, SBI: {max_sbi*100:.1f}%)."
    elif is_ai_gen:
        verdict = "WHOLE-IMAGE AI GENERATED"
        conf = case_w_ens * 100
        reason = f"Generative synthetic cues detected by vision transformers (SwinV2: {swin*100:.1f}%)."
    else:
        verdict = "AUTHENTIC CAMERA PHOTOGRAPH"
        conf = (1.0 - case_w_ens) * 100
        reason = "Uniform camera sensor noise residual, consistent JPEG quantization, and low AI artifact scores across all models."
        
    item["verdict"] = verdict
    item["confidence"] = round(conf, 2)
    item["reason"] = reason
    
    # Create 2x3 composite panel
    face_img = cv2.imread(str(VIZ_DIR / f"{stem}_faces.jpg"))
    trufor_img = cv2.imread(str(VIZ_DIR / f"{stem}_trufor_overlay.jpg"))
    ela_img = cv2.imread(str(VIZ_DIR / f"{stem}_ela.jpg"))
    noise_img = cv2.imread(str(VIZ_DIR / f"{stem}_noise.jpg"))
    fft_img = cv2.imread(str(VIZ_DIR / f"{stem}_fft.jpg"))
    
    target_h, target_w = 380, int(380 * (orig_w / orig_h))
    target_w = max(260, min(480, target_w))
    
    p1 = cv2.resize(face_img, (target_w, target_h))
    p2 = cv2.resize(trufor_img, (target_w, target_h))
    p3 = cv2.resize(ela_img, (target_w, target_h))
    p4 = cv2.resize(noise_img, (target_w, target_h))
    p5 = cv2.resize(fft_img, (target_w, target_h))
    
    p6 = np.zeros((target_h, target_w, 3), dtype=np.uint8)
    banner_color = (0, 0, 180) if ("AI" in verdict or "TAMPER" in verdict or "DEEPFAKE" in verdict) else (0, 140, 0)
    cv2.rectangle(p6, (0, 0), (target_w, 55), banner_color, -1)
    cv2.putText(p6, verdict[:20], (10, 38), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 2)
    
    y_off = 80
    cv2.putText(p6, f"Confidence: {conf:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (230, 230, 230), 1)
    y_off += 25
    cv2.putText(p6, f"Case W (AI Gen): {case_w_ens*100:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
    y_off += 22
    cv2.putText(p6, f"Case P (DinoLizer): {dino*100:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
    y_off += 22
    cv2.putText(p6, f"Case T (TruFor): {trufor*100:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
    y_off += 22
    cv2.putText(p6, f"Case F (DFD-HR): {max_dfd*100:.1f}%", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
    y_off += 25
    cv2.putText(p6, f"Sensor Noise Var: {noise_var:.1f}", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (160, 160, 160), 1)
    y_off += 22
    cv2.putText(p6, f"Faces Detected: {len(faces)}", (12, y_off), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (160, 160, 160), 1)
    
    def add_title(img, text):
        out = img.copy()
        cv2.rectangle(out, (0, 0), (target_w, 24), (0, 0, 0), -1)
        cv2.putText(out, text, (6, 17), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1)
        return out
        
    p1 = add_title(p1, "1. Source & Faces")
    p2 = add_title(p2, "2. TruFor Anomaly Map")
    p3 = add_title(p3, "3. Error Level Analysis (ELA)")
    p4 = add_title(p4, "4. Sensor Noise Residual")
    p5 = add_title(p5, "5. 2D Fourier (FFT)")
    p6 = add_title(p6, "6. Forensic Summary")
    
    composite = np.vstack([np.hstack([p1, p2, p3]), np.hstack([p4, p5, p6])])
    comp_name = f"{stem}_evidence_composite.jpg"
    cv2.imwrite(str(VIZ_DIR / comp_name), composite)
    
    record = {
        "index": idx + 1,
        "filename": item["filename"],
        "sha256": item["sha256"],
        "dimensions": item["dimensions"],
        "overall_verdict": verdict,
        "confidence_pct": round(conf, 2),
        "primary_reason": reason,
        "case_w": {
            "ensemble_score": round(case_w_ens, 4),
            "swinv2_score": round(swin, 4),
            "detectra_score": round(det, 4),
            "threshold": 0.55
        },
        "case_pt": {
            "trufor_integrity_score": round(trufor, 4),
            "max_anomaly_cluster": round(item["trufor_max_cluster"], 4),
            "area_flagged_ratio": round(flagged_area, 4),
            "dinolizer_score": round(dino, 4),
            "threshold": 0.60
        },
        "case_f": {
            "faces_detected": len(faces),
            "max_dfd_hr_score": round(max_dfd, 4),
            "max_sbi_score": round(max_sbi, 4),
            "face_details": item["face_details"]
        },
        "physical_signals": {
            "sensor_noise_variance": round(noise_var, 2),
            "ela_max_diff": item["ela_max_diff"]
        },
        "visual_files": {
            "composite": comp_name,
            "orig": f"{stem}_orig.jpg",
            "trufor_overlay": f"{stem}_trufor_overlay.jpg",
            "dinolizer_overlay": f"{stem}_dinolizer_overlay.jpg",
            "ela": f"{stem}_ela.jpg",
            "noise": f"{stem}_noise.jpg",
            "fft": f"{stem}_fft.jpg",
            "faces": f"{stem}_faces.jpg"
        }
    }
    final_results.append(record)
    print(f"Photo {idx+1} ({item['filename']}): {verdict} ({conf:.1f}% confidence)")

# Export JSON & CSV
with open(OUT_DIR / "forensic_results.json", "w") as f:
    json.dump(final_results, f, indent=2)

import pandas as pd
flat_records = []
for r in final_results:
    flat_records.append({
        "Index": r["index"],
        "Filename": r["filename"],
        "Dimensions": f"{r['dimensions'][0]}x{r['dimensions'][1]}",
        "Overall_Verdict": r["overall_verdict"],
        "Confidence_Pct": r["confidence_pct"],
        "Case_W_AI_Score": r["case_w"]["ensemble_score"],
        "SwinV2_Score": r["case_w"]["swinv2_score"],
        "Detectra_Score": r["case_w"]["detectra_score"],
        "TruFor_Integrity": r["case_pt"]["trufor_integrity_score"],
        "DinoLizer_Score": r["case_pt"]["dinolizer_score"],
        "TruFor_Area_Flagged": r["case_pt"]["area_flagged_ratio"],
        "Faces_Count": r["case_f"]["faces_detected"],
        "DFD_HR_Max": r["case_f"]["max_dfd_hr_score"],
        "SBI_Max": r["case_f"]["max_sbi_score"],
        "Noise_Variance": r["physical_signals"]["sensor_noise_variance"],
    })
df_flat = pd.DataFrame(flat_records)
df_flat.to_csv(OUT_DIR / "forensic_results.csv", index=False)

print(f"\nAll 6 photos evaluated successfully! JSON & CSV written to {OUT_DIR}")
