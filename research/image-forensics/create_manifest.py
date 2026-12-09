"""Generate manifest.json for traditional manipulation models.
"""

import hashlib
import json
from pathlib import Path

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
MODELS_DIR = REPO_ROOT / ".local" / "models" / "traditional_manipulation"
MANIFEST_FILE = MODELS_DIR / "manifest.json"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def build_manifest():
    manifest = {
        "use_case": "traditional_manipulation",
        "task_definition": "Traditional image manipulation and localization (splicing, copy-move, retouching, object removal)",
        "hardware_target": "NVIDIA GeForce RTX 3060 Laptop GPU (6 GB VRAM, 5.5 GiB ceiling)",
        "models": {
            "trufor_ph3": {
                "name": "TruFor Phase 3",
                "architecture": "Dual-branch Vision Transformer (CMX) + Noiseprint++ camera sensor noise stream",
                "reference_paper": "TruFor: Leveraging RGB and Noise-to-Image Mappings for Image Forgery Detection and Localization (CVPR 2023)",
                "authors": "Fabrizio Guillaro, Denisa Pasquini, Davide Cozzolino, Gaetano Poggi, Luisa Verdoliva (GRIP UNINA)",
                "repository": "https://github.com/grip-unina/TruFor",
                "license": "Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0)",
                "weights_file": "trufor_ph3/trufor.pth.tar",
                "file_size_bytes": (MODELS_DIR / "trufor_ph3" / "trufor.pth.tar").stat().st_size,
                "sha256": sha256_file(MODELS_DIR / "trufor_ph3" / "trufor.pth.tar"),
                "params_m": 68.70,
                "default_threshold": 0.50,
                "input_resolution": "native/dynamic (normalized ImageNet)",
                "expected_output": "Global anomaly probability [0, 1] + dense pixel localization map [0, 1]",
            },
            "pscc_net": {
                "name": "PSCC-Net",
                "architecture": "Progressive Spatio-Channel Correlation Network with HRNet backbone",
                "reference_paper": "PSCC-Net: Progressive Spatio-Channel Correlation Network for Image Manipulation Detection and Localization (CVPR 2021)",
                "authors": "Hao Liu, Chenqi Kong, Xiaosen Wang, Zhendong Mao, Shilin Wang, Yang Liu",
                "repository": "https://github.com/proteus1991/PSCC-Net",
                "license": "MIT License",
                "weights_files": [
                    "pscc_net/HRNet.pth",
                    "pscc_net/NLCDetection.pth",
                    "pscc_net/DetectionHead.pth",
                ],
                "file_size_bytes": sum((MODELS_DIR / f).stat().st_size for f in [
                    Path("pscc_net/HRNet.pth"),
                    Path("pscc_net/NLCDetection.pth"),
                    Path("pscc_net/DetectionHead.pth"),
                ]),
                "sha256": sha256_file(MODELS_DIR / "pscc_net" / "HRNet.pth"),
                "params_m": 3.67,
                "default_threshold": 0.50,
                "input_resolution": "native/dynamic (normalized ImageNet)",
                "expected_output": "Global binary classification probability [0, 1] + dense pixel localization map [0, 1]",
            },
            "mvss_net": {
                "name": "MVSS-Net",
                "architecture": "Multi-View Multi-Scale Supervised Network (ResNet-50 + Bayar noise conv + Sobel edges + Dual Attention)",
                "reference_paper": "Image Manipulation Detection by Multi-View Multi-Scale Supervision (ICCV 2021)",
                "authors": "Chengbo Dong, Xinru Chen, Ruohan Hu, Juan Cao, Shengwei Zeng",
                "repository": "https://github.com/dong03/MVSS-Net",
                "license": "Apache-2.0 License",
                "weights_file": "mvss_net/mvssnet_casia.pt",
                "file_size_bytes": (MODELS_DIR / "mvss_net" / "mvssnet_casia.pt").stat().st_size,
                "sha256": sha256_file(MODELS_DIR / "mvss_net" / "mvssnet_casia.pt"),
                "params_m": 48.60,
                "default_threshold": 0.50,
                "input_resolution": "native/dynamic (normalized ImageNet)",
                "expected_output": "Global tampering score (max pooling over sigmoid logits) + dense pixel localization map [0, 1]",
            },
            "mantra_net": {
                "name": "ManTra-Net",
                "architecture": "Manipulation Tracing Network (IMTFE residual convs + ConvLSTM local anomaly detector)",
                "reference_paper": "ManTra-Net: Manipulation Tracing Network for Detection and Localization of Image Forgeries with Anomalous Features (CVPR 2019)",
                "authors": "Yue Wu, Wael AbdAlmageed, Premkumar Natarajan (USC ISI)",
                "repository": "https://github.com/RonyAbecidan/ManTraNet-pytorch",
                "license": "MIT License",
                "weights_file": "mantra_net/MantraNetv4.pt",
                "file_size_bytes": (MODELS_DIR / "mantra_net" / "MantraNetv4.pt").stat().st_size,
                "sha256": sha256_file(MODELS_DIR / "mantra_net" / "MantraNetv4.pt"),
                "params_m": 3.81,
                "default_threshold": 0.50,
                "input_resolution": "native/dynamic (raw [0, 255] float tensor)",
                "expected_output": "Global tampering score (max pooling over anomaly likelihood) + dense pixel localization map [0, 1]",
            },
        },
    }

    with open(MANIFEST_FILE, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(f"Saved manifest.json to {MANIFEST_FILE}")


if __name__ == "__main__":
    build_manifest()
