import json
import hashlib
from pathlib import Path
import os
import numpy as np
import cv2
from PIL import Image, ImageChops, ImageEnhance

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
TEST_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_INPUT", r"C:\Users\bhavy\Music\testing"))
OUT_DIR = Path(os.environ.get("KALDRISHTI_PHOTO_OUTPUT", REPO_ROOT / "reports" / "testing_6_photos"))
VIZ_DIR = OUT_DIR / "visual_evidence"
VIZ_DIR.mkdir(parents=True, exist_ok=True)

image_files = sorted(list(TEST_DIR.glob("*.jpeg")) + list(TEST_DIR.glob("*.jpg")) + list(TEST_DIR.glob("*.png")))
print(f"Stage 1: Processing {len(image_files)} images for physical signals & faces...")

cascade_path = cv2.data.haarcascades + 'haarcascade_frontalface_default.xml'
face_cascade = cv2.CascadeClassifier(cascade_path)

records = []

for idx, p in enumerate(image_files):
    stem = f"photo_{idx+1}"
    pil_img = Image.open(p).convert("RGB")
    w, h = pil_img.size
    img_bgr = cv2.imread(str(p))
    sha256 = hashlib.sha256(p.read_bytes()).hexdigest()
    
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
    cv2.imwrite(str(VIZ_DIR / f"{stem}_orig.jpg"), img_bgr)
    cv2.imwrite(str(VIZ_DIR / f"{stem}_ela.jpg"), cv2.cvtColor(ela_np, cv2.COLOR_RGB2BGR))
    
    # 2. Wiener Noise
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    mean = cv2.boxFilter(gray, -1, (5, 5))
    var = cv2.boxFilter(gray**2, -1, (5, 5)) - mean**2
    var = np.maximum(var, 0)
    noise_var = float(np.mean(var))
    residual = gray - mean
    res_norm = cv2.normalize(residual, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    noise_color = cv2.applyColorMap(res_norm, cv2.COLORMAP_VIRIDIS)
    cv2.imwrite(str(VIZ_DIR / f"{stem}_noise.jpg"), noise_color)
    
    # 3. 2D FFT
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
        
    records.append({
        "index": idx + 1,
        "filename": p.name,
        "path": str(p),
        "base_stem": stem,
        "sha256": sha256,
        "dimensions": [w, h],
        "noise_var": round(noise_var, 2),
        "ela_max_diff": int(ela_np.max()),
        "faces": face_list
    })
    print(f"  [{idx+1}/6] {p.name}: {w}x{h}, NoiseVar={noise_var:.1f}, Faces={len(face_list)}")

with open(OUT_DIR / "stage1_physical.json", "w") as f:
    json.dump(records, f, indent=2)
print("Stage 1 complete! Saved to stage1_physical.json")
