"""Download weights for MVSS-Net and ManTraNet and set up traditional manipulation models.
"""

import hashlib
import os
import re
import shutil
import time
from pathlib import Path
import requests

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
MODELS_DIR = REPO_ROOT / ".local" / "models" / "traditional_manipulation"

MVSS_DIR = MODELS_DIR / "mvss_net"
MANTRA_DIR = MODELS_DIR / "mantra_net"
TRUFOR_DIR = MODELS_DIR / "trufor_ph3"
PSCC_DIR = MODELS_DIR / "pscc_net"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def setup_trufor_and_pscc():
    TRUFOR_DIR.mkdir(parents=True, exist_ok=True)
    PSCC_DIR.mkdir(parents=True, exist_ok=True)

    src_trufor = REPO_ROOT / ".local" / "models" / "partial_ai_edit" / "trufor_ph3" / "trufor.pth.tar"
    dst_trufor = TRUFOR_DIR / "trufor.pth.tar"
    if src_trufor.exists() and not dst_trufor.exists():
        print(f"Linking/copying TruFor weights to {dst_trufor}...")
        shutil.copy2(src_trufor, dst_trufor)

    src_pscc = REPO_ROOT / ".local" / "models" / "partial_ai_edit" / "pscc_net" / "pscc_net.pth"
    dst_pscc = PSCC_DIR / "pscc_net.pth"
    if src_pscc.exists() and not dst_pscc.exists():
        print(f"Linking/copying PSCC-Net weights to {dst_pscc}...")
        shutil.copy2(src_pscc, dst_pscc)


def download_mvssnet():
    MVSS_DIR.mkdir(parents=True, exist_ok=True)
    dst_path = MVSS_DIR / "mvssnet_casia.pt"
    if dst_path.exists() and dst_path.stat().st_size > 500 * 1024 * 1024:
        print(f"MVSS-Net weights already exist: {dst_path} ({dst_path.stat().st_size} bytes)")
        return

    print("Downloading MVSS-Net weights (mvssnet_casia.pt) from Google Drive...")
    s = requests.Session()
    r = s.get('https://drive.usercontent.google.com/download?id=1MHoe91a24GiBMG2JYoghPRDd4Ro6RIVq&export=download')
    action = re.search(r'<form[^>]*action=[\x22\x27]([^\x22\x27]+)[\x22\x27]', r.text).group(1)
    inputs = dict(re.findall(r'<input[^>]+name=[\x22\x27]([^\x22\x27]+)[\x22\x27][^>]+value=[\x22\x27]([^\x22\x27]+)[\x22\x27]', r.text))
    dl = s.get(action, params=inputs, stream=True)

    total = int(dl.headers.get('Content-Length', 588270735))
    downloaded = 0
    t0 = time.time()
    last_print = t0
    with open(dst_path, "wb") as f:
        for chunk in dl.iter_content(chunk_size=1024 * 1024):
            if chunk:
                f.write(chunk)
                downloaded += len(chunk)
                if time.time() - last_print > 5.0 or downloaded == total:
                    elapsed = time.time() - t0
                    rate = (downloaded / 1024 / 1024) / max(elapsed, 0.1)
                    pct = (downloaded / total) * 100
                    print(f"MVSS-Net: {downloaded / 1024 / 1024:.1f} MB / {total / 1024 / 1024:.1f} MB ({pct:.1f}%) at {rate:.2f} MB/s")
                    last_print = time.time()

    print(f"MVSS-Net download complete: {dst_path.stat().st_size} bytes, SHA256: {sha256_file(dst_path)}")


def download_mantranet():
    MANTRA_DIR.mkdir(parents=True, exist_ok=True)
    dst_path = MANTRA_DIR / "MantraNetv4.pt"
    if dst_path.exists() and dst_path.stat().st_size > 14 * 1024 * 1024:
        print(f"ManTraNet weights already exist: {dst_path} ({dst_path.stat().st_size} bytes)")
        return

    print("Downloading ManTraNet weights (MantraNetv4.pt)...")
    url = "https://raw.githubusercontent.com/RonyAbecidan/ManTraNet-pytorch/master/MantraNet/MantraNetv4.pt"
    r = requests.get(url, stream=True)
    if r.status_code != 200:
        url = "https://raw.githubusercontent.com/RonyAbecidan/ManTraNet-pytorch/main/MantraNet/MantraNetv4.pt"
        r = requests.get(url, stream=True)

    total = int(r.headers.get('Content-Length', 15234242))
    downloaded = 0
    with open(dst_path, "wb") as f:
        for chunk in r.iter_content(chunk_size=1024 * 1024):
            if chunk:
                f.write(chunk)
                downloaded += len(chunk)

    print(f"ManTraNet download complete: {dst_path.stat().st_size} bytes, SHA256: {sha256_file(dst_path)}")


if __name__ == "__main__":
    setup_trufor_and_pscc()
    download_mantranet()
    download_mvssnet()
