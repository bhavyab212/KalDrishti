import os
import zipfile
import hashlib
import urllib.request
from pathlib import Path

MODELS_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\.local\models\partial_ai_edit")
MODELS_DIR.mkdir(parents=True, exist_ok=True)

def download_with_progress(url, dest_path):
    dest_path = Path(dest_path)
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    if dest_path.exists() and dest_path.stat().st_size > 1000:
        print(f"Already exists: {dest_path} ({dest_path.stat().st_size} bytes)")
        return
    print(f"Downloading {url} to {dest_path}...")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req) as resp, open(dest_path, "wb") as f:
        total = int(resp.headers.get("content-length", 0))
        done = 0
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            if total > 0 and done % (10 * 1024 * 1024) < 1024 * 1024:
                print(f"  {done / (1024*1024):.1f} / {total / (1024*1024):.1f} MB ({(done/total)*100:.1f}%)")
    print(f"Completed {dest_path.name}: {dest_path.stat().st_size} bytes")

def get_hashes(path):
    md5 = hashlib.md5()
    sha256 = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            md5.update(chunk)
            sha256.update(chunk)
    return md5.hexdigest(), sha256.hexdigest()

# 1. TruFor Phase 3
trufor_dir = MODELS_DIR / "trufor_ph3"
trufor_zip = trufor_dir / "TruFor_weights.zip"
download_with_progress("https://www.grip.unina.it/download/prog/TruFor/TruFor_weights.zip", trufor_zip)
print("Extracting TruFor_weights.zip...")
with zipfile.ZipFile(trufor_zip, "r") as z:
    z.extractall(trufor_dir)
print("TruFor Phase 3 files:", os.listdir(trufor_dir))

# 2. DiffusionPrint-TruFor
dp_dir = MODELS_DIR / "diffusionprint_trufor"
dp_weight = dp_dir / "trufor_diffusionprint_tgif.pth"
download_with_progress(
    "https://huggingface.co/giakoupg/diffusionprint/resolve/main/trufor_diffusionprint_tgif.pth",
    dp_weight
)

# 3. TruFor Phase 2
ph2_dir = MODELS_DIR / "trufor_ph2"
ph2_weight = ph2_dir / "trufor_ph2.pth.tar"
download_with_progress(
    "https://huggingface.co/benjaik/trufor-ph2/resolve/main/weights/best.pth.tar",
    ph2_weight
)

# 4. PSCC-Net
pscc_dir = MODELS_DIR / "pscc_net"
download_with_progress(
    "https://raw.githubusercontent.com/proteus1991/PSCC-Net/main/checkpoint/HRNet_checkpoint/HRNet.pth",
    pscc_dir / "HRNet.pth"
)
download_with_progress(
    "https://raw.githubusercontent.com/proteus1991/PSCC-Net/main/checkpoint/NLCDetection_checkpoint/NLCDetection.pth",
    pscc_dir / "NLCDetection.pth"
)
download_with_progress(
    "https://raw.githubusercontent.com/proteus1991/PSCC-Net/main/checkpoint/DetectionHead_checkpoint/DetectionHead.pth",
    pscc_dir / "DetectionHead.pth"
)

# Print all hashes
print("\n--- MODEL WEIGHT VERIFICATION ---")
for model_name, path in [
    ("TruFor Phase 3", trufor_dir / "trufor.pth.tar"),
    ("DiffusionPrint-TruFor", dp_weight),
    ("TruFor Phase 2", ph2_weight),
    ("PSCC-Net (HRNet)", pscc_dir / "HRNet.pth"),
    ("PSCC-Net (NLCDetection)", pscc_dir / "NLCDetection.pth"),
    ("PSCC-Net (DetectionHead)", pscc_dir / "DetectionHead.pth"),
]:
    if path.exists():
        md5, sha = get_hashes(path)
        print(f"{model_name}:")
        print(f"  Path: {path}")
        print(f"  Size: {path.stat().st_size} bytes ({path.stat().st_size / (1024*1024):.2f} MB)")
        print(f"  MD5: {md5}")
        print(f"  SHA-256: {sha}")
    else:
        print(f"{model_name}: MISSING at {path}")
