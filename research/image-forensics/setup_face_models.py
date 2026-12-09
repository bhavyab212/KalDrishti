"""Setup model weights and manifest.json for Use Case 3: Face Manipulation in Still Images.
"""

from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path
import torch
from huggingface_hub import hf_hub_download

MODELS_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\.local\models\face_manipulation")
MODELS_DIR.mkdir(parents=True, exist_ok=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def setup():
    print("Setting up Face Manipulation models...")
    models_info = {}

    # 1. MesoNet-4
    print("1. MesoNet-4...")
    meso_src = hf_hub_download("isabelle2000/mesonet-pytorch", "meso4_weights.pth")
    meso_dir = MODELS_DIR / "mesonet4"
    meso_dir.mkdir(parents=True, exist_ok=True)
    meso_dst = meso_dir / "model.pth"
    shutil.copyfile(meso_src, meso_dst)
    sd_meso = torch.load(meso_dst, map_location="cpu", weights_only=False)
    meso_params = sum(p.numel() for p in sd_meso.values() if isinstance(p, torch.Tensor))

    models_info["mesonet4"] = {
        "name": "MesoNet-4",
        "architecture": "Meso-4 compact 4-block mesoscopic convolutional network (Afchar et al., WIFS 2018)",
        "reference_paper": "MesoNet: a Compact Facial Video Forgery Detection Network (IEEE WIFS 2018)",
        "authors": "Darius Afchar, Vincent Nozick, Junichi Yamagishi, Isao Echizen",
        "repository": "https://huggingface.co/isabelle2000/mesonet-pytorch",
        "license": "MIT License",
        "weights_file": "mesonet4/model.pth",
        "file_size_bytes": meso_dst.stat().st_size,
        "sha256": sha256_file(meso_dst),
        "params_m": round(meso_params / 1e6, 4),
        "params_exact": meso_params,
        "default_threshold": 0.50,
        "input_resolution": "256x256 RGB",
        "expected_output": "Binary classification logits [Real, Fake] -> P(Fake) via softmax",
        "best_for": "Ultra-lightweight mesoscopic facial compression anomaly screening with near-zero latency.",
    }

    # 2. EfficientNet-B0 (FF++ C23)
    print("2. EfficientNet-B0 (FF++ C23)...")
    eff_src = hf_hub_download("Xicor9/efficientnet-b0-ffpp-c23", "efficientnet_b0_ffpp_c23.pth")
    eff_dir = MODELS_DIR / "efficientnet_ffpp"
    eff_dir.mkdir(parents=True, exist_ok=True)
    eff_dst = eff_dir / "model.pth"
    shutil.copyfile(eff_src, eff_dst)
    sd_eff = torch.load(eff_dst, map_location="cpu", weights_only=False)
    eff_params = sum(p.numel() for p in sd_eff.values() if isinstance(p, torch.Tensor))

    models_info["efficientnet_ffpp"] = {
        "name": "EfficientNet-B0 (FF++ C23)",
        "architecture": "Inverted residual convolutional neural network with compound scaling (Tan & Le, ICML 2019)",
        "reference_paper": "EfficientNet: Rethinking Model Scaling for Convolutional Neural Networks (ICML 2019)",
        "authors": "Mingxing Tan, Quoc V. Le; Fine-tuned on FaceForensics++ C23 by Himanshu Kashyap (Xicor9)",
        "repository": "https://huggingface.co/Xicor9/efficientnet-b0-ffpp-c23",
        "license": "MIT License",
        "weights_file": "efficientnet_ffpp/model.pth",
        "file_size_bytes": eff_dst.stat().st_size,
        "sha256": sha256_file(eff_dst),
        "params_m": round(eff_params / 1e6, 2),
        "params_exact": eff_params,
        "default_threshold": 0.50,
        "input_resolution": "224x224 RGB (ImageNet normalized)",
        "expected_output": "Binary classification logits [Real, Fake] -> P(Fake) via softmax",
        "best_for": "Balanced edge-efficient deepfake detection on compressed facial images with rapid inference.",
    }

    # 3. XceptionNet (FF++ C23)
    print("3. XceptionNet (FF++ C23)...")
    xc_src = hf_hub_download("Yashexe/Deep_fake_detection-Xception", "xception_fine_tune_25-frames.pth")
    xc_dir = MODELS_DIR / "xception_ffpp"
    xc_dir.mkdir(parents=True, exist_ok=True)
    xc_dst = xc_dir / "model.pth"
    shutil.copyfile(xc_src, xc_dst)
    sd_xc = torch.load(xc_dst, map_location="cpu", weights_only=False)
    xc_params = sum(p.numel() for p in sd_xc.values() if isinstance(p, torch.Tensor))

    models_info["xception_ffpp"] = {
        "name": "XceptionNet (FF++ C23)",
        "architecture": "Depthwise Separable Convolutional Network (Chollet, CVPR 2017; Rossler et al., ICCV 2019)",
        "reference_paper": "FaceForensics++: Learning to Detect Manipulated Facial Images (ICCV 2019)",
        "authors": "Andreas Rossler, Davide Cozzolino, Luisa Verdoliva, Christian Riess, Justus Thies, Matthias Niessner",
        "repository": "https://huggingface.co/Yashexe/Deep_fake_detection-Xception",
        "license": "MIT License",
        "weights_file": "xception_ffpp/model.pth",
        "file_size_bytes": xc_dst.stat().st_size,
        "sha256": sha256_file(xc_dst),
        "params_m": round(xc_params / 1e6, 2),
        "params_exact": xc_params,
        "default_threshold": 0.50,
        "input_resolution": "299x299 RGB (Normalized [-1, 1])",
        "expected_output": "Binary classification logits [Real, Fake] -> P(Fake) via softmax",
        "best_for": "Standard forensic baseline for face swap, reenactment, and compression artifact detection.",
    }

    # 4. SBI (Self-Blended Images Detector)
    print("4. SBI (Self-Blended Images / EfficientNet-B4)...")
    sbi_src = hf_hub_download("ahasirly/deepfake-sbi-weights", "exp003_best_model.pth")
    sbi_dir = MODELS_DIR / "sbi_detector"
    sbi_dir.mkdir(parents=True, exist_ok=True)
    sbi_dst = sbi_dir / "model.pth"
    shutil.copyfile(sbi_src, sbi_dst)
    sd_sbi_full = torch.load(sbi_dst, map_location="cpu", weights_only=False)
    sd_sbi = sd_sbi_full["model_state_dict"]
    sbi_params = sum(p.numel() for p in sd_sbi.values() if isinstance(p, torch.Tensor))

    models_info["sbi_detector"] = {
        "name": "SBI (Self-Blended Images / EfficientNet-B4)",
        "architecture": "Self-Blended Images boundary anomaly detector with EfficientNet-B4 backbone (Shiohara & Matsuo, CVPR 2022)",
        "reference_paper": "Detecting Deepfakes with Self-Blended Images (IEEE CVPR 2022)",
        "authors": "Kaede Shiohara, Toshihiko Matsuo (University of Tokyo / LY Corporation)",
        "repository": "https://huggingface.co/ahasirly/deepfake-sbi-weights",
        "license": "Apache-2.0 License",
        "weights_file": "sbi_detector/model.pth",
        "file_size_bytes": sbi_dst.stat().st_size,
        "sha256": sha256_file(sbi_dst),
        "params_m": round(sbi_params / 1e6, 2),
        "params_exact": sbi_params,
        "default_threshold": 0.50,
        "input_resolution": "380x380 RGB (ImageNet normalized)",
        "expected_output": "Binary classification logits [Real, Fake] -> P(Fake) via softmax",
        "best_for": "Generalizable blending boundary artifact detection invariant to specific deepfake generator architectures.",
    }

    manifest = {
        "use_case": "face_manipulation",
        "task_definition": "Face manipulation detection in still images (identity/face swaps, expression reenactment, facial attribute edits, and synthesized faces)",
        "hardware_target": "NVIDIA GeForce RTX 3060 Laptop GPU (6 GB VRAM, 5.5 GiB ceiling)",
        "models": models_info,
    }

    manifest_path = MODELS_DIR / "manifest.json"
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(f"Manifest successfully created at {manifest_path}")
    for mid, info in models_info.items():
        print(f"  - {mid}: {info['name']} | {info['params_m']}M params | SHA-256: {info['sha256'][:16]}...")


if __name__ == "__main__":
    setup()
