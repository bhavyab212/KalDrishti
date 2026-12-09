import os
import urllib.request
from pathlib import Path

BASE_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\models_impl")
TRUFOR_DIR = BASE_DIR / "trufor"
PSCC_DIR = BASE_DIR / "pscc_net"

TRUFOR_DIR.mkdir(parents=True, exist_ok=True)
PSCC_DIR.mkdir(parents=True, exist_ok=True)

def fetch_file(raw_url, dest_path):
    dest_path = Path(dest_path)
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    if dest_path.exists() and dest_path.stat().st_size > 10:
        return
    req = urllib.request.Request(raw_url, headers={"User-Agent": "Mozilla/5.0"})
    content = urllib.request.urlopen(req).read()
    dest_path.write_bytes(content)
    print(f"Fetched {dest_path.name} ({len(content)} bytes)")

# TruFor files from grip-unina/TruFor
trufor_repo = "https://raw.githubusercontent.com/grip-unina/TruFor/main/test_docker/src"
trufor_files = [
    ("config.py", TRUFOR_DIR / "config.py"),
    ("trufor.yaml", TRUFOR_DIR / "trufor.yaml"),
    ("models/__init__.py", TRUFOR_DIR / "models" / "__init__.py"),
    ("models/DnCNN.py", TRUFOR_DIR / "models" / "DnCNN.py"),
    ("models/cmx/__init__.py", TRUFOR_DIR / "models" / "cmx" / "__init__.py"),
    ("models/cmx/builder_np_conf.py", TRUFOR_DIR / "models" / "cmx" / "builder_np_conf.py"),
    ("models/cmx/net_utils.py", TRUFOR_DIR / "models" / "cmx" / "net_utils.py"),
    ("models/cmx/layer_utils.py", TRUFOR_DIR / "models" / "cmx" / "layer_utils.py"),
    ("models/cmx/decoders/MLPDecoder.py", TRUFOR_DIR / "models" / "cmx" / "decoders" / "MLPDecoder.py"),
    ("models/cmx/encoders/dual_segformer.py", TRUFOR_DIR / "models" / "cmx" / "encoders" / "dual_segformer.py"),
]

for rel_path, dest in trufor_files:
    fetch_file(f"{trufor_repo}/{rel_path}", dest)

# Create empty __init__.py files where needed
for p in [
    TRUFOR_DIR / "models" / "cmx" / "decoders" / "__init__.py",
    TRUFOR_DIR / "models" / "cmx" / "encoders" / "__init__.py",
]:
    p.parent.mkdir(parents=True, exist_ok=True)
    if not p.exists():
        p.write_bytes(b"")

# PSCC-Net files from proteus1991/PSCC-Net
pscc_repo = "https://raw.githubusercontent.com/proteus1991/PSCC-Net/main"
pscc_files = [
    ("models/seg_hrnet.py", PSCC_DIR / "models" / "seg_hrnet.py"),
    ("models/seg_hrnet_config.py", PSCC_DIR / "models" / "seg_hrnet_config.py"),
    ("models/NLCDetection.py", PSCC_DIR / "models" / "NLCDetection.py"),
    ("models/detection_head.py", PSCC_DIR / "models" / "detection_head.py"),
    ("utils/config.py", PSCC_DIR / "utils" / "config.py"),
]

for rel_path, dest in pscc_files:
    fetch_file(f"{pscc_repo}/{rel_path}", dest)

for p in [
    PSCC_DIR / "__init__.py",
    PSCC_DIR / "models" / "__init__.py",
    PSCC_DIR / "utils" / "__init__.py",
]:
    p.parent.mkdir(parents=True, exist_ok=True)
    if not p.exists():
        p.write_bytes(b"")

print("All implementation files successfully written!")
