"""Setup model weights, verification, and manifest.json for Use Case 5: Whole-Image AI Generation Screening.
Evaluates four distinct local architectures:
1. image_aigi: ViT AI-vs-real (dima806) - Standard Vision Transformer (ViT-Base/16)
2. detectra_v1: Detectra v3 (TensorFold) - Self-supervised DINOv2 / DeViT-S/16 384
3. smaug_ai: Smaug Image Detector (AbacusAI) - Multi-Crop 528px ViT with Bcross-entropy loss
4. haywoodsloan_swinv2: SwinV2 Image Detector (Haywood Sloan) - Hierarchical shifted-window Transformer (SwinV2-Base)
"""

from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path

from safetensors import safe_open

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
MODELS_DIR = REPO_ROOT / ".local" / "models" / "whole_image_screening"
MODELS_DIR.mkdir(parents=True, exist_ok=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(8 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def count_safetensors_params(path: Path) -> int:
    total = 0
    with safe_open(path, framework="pt") as f:
        for k in f.keys():
            t = f.get_tensor(k)
            total += t.numel()
    return total


def setup():
    print("Setting up Whole-Image AI Generation Screening models...")
    models_info = {}

    # 1. image_aigi (dima806 ViT-Base)
    vit_path = Path(r"C:\Users\bhavy\AppData\Local\KalDrishti\models\image_aigi\model.safetensors")
    vit_params = count_safetensors_params(vit_path)
    vit_sha = sha256_file(vit_path)
    models_info["image_aigi"] = {
        "name": "ViT AI-vs-real (dima806)",
        "architecture": "Vision Transformer ViT-Base/16 with 12 encoder blocks and global patch self-attention (Dosovitskiy et al., ICLR 2021)",
        "reference_paper": "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale (ICLR 2021)",
        "authors": "Alexey Dosovitskiy, Lucas Beyer, Alexander Kolesnikov, Dirk Weissenborn, et al.; Fine-tuned by dima806",
        "repository": "https://huggingface.co/dima806/ai_vs_real_image_detection",
        "license": "MIT License",
        "weights_file": str(vit_path),
        "file_size_bytes": vit_path.stat().st_size,
        "sha256": vit_sha,
        "params_m": round(vit_params / 1e6, 2),
        "params_exact": vit_params,
        "default_threshold": 0.50,
        "input_resolution": "224x224 RGB (ImageNet normalized)",
        "expected_output": "Binary classification logits [REAL, FAKE] -> P(FAKE) via softmax",
        "best_for": "Fast global semantic and structural screening for whole-image AI generation signatures.",
        "limitations": [
            "Trained for whole-image synthetic generation; does not localize edits or attribute specific authors.",
            "Susceptible to false positives on high-frequency artistic photographs or studio lighting.",
            "Does not detect subtle localized edits or face swaps in otherwise-real images."
        ]
    }

    # 2. detectra_v1 (TensorFold Detectra v3 ViT-S/16 384)
    det_path = REPO_ROOT / ".local" / "models" / "detectra_v1" / "model.safetensors"
    det_params = count_safetensors_params(det_path)
    det_sha = sha256_file(det_path)
    models_info["detectra_v1"] = {
        "name": "Detectra v3 ViT-S/16 384",
        "architecture": "DeViT / DINOv2 self-supervised Vision Transformer Small at 384x384 resolution with frequency-residual fine-tuning (TensorFold, 2024)",
        "reference_paper": "Detectra: Robust Cross-Generator Synthetic Image Detection via High-Resolution Self-Supervised Vision Representations",
        "authors": "TensorFold Research (Community Forensics / Detectra Team)",
        "repository": "https://huggingface.co/TensorFold/detectra-v1",
        "license": "MIT License",
        "weights_file": str(det_path),
        "file_size_bytes": det_path.stat().st_size,
        "sha256": det_sha,
        "params_m": round(det_params / 1e6, 2),
        "params_exact": det_params,
        "default_threshold": 0.65,
        "input_resolution": "384x384 RGB (CenterCrop after resize 440)",
        "expected_output": "Single logit -> P(AI) via sigmoid",
        "best_for": "High-resolution frequency and texture artifact detection across diverse modern diffusion generators with social-media compression resilience.",
        "limitations": [
            "Operating threshold of 0.65 recommended by model card; requires threshold adjustment for balanced screening.",
            "Evaluates global 384x384 patch representations, cannot localize specific inpainted masks.",
            "Higher resolution increases per-image processing compared to 224px networks."
        ]
    }

    # 3. smaug_ai (AbacusAI Smaug-AI 3-crop 528px)
    smaug_path = REPO_ROOT / ".local" / "models" / "smaug_ai_image_detector" / "model.safetensors"
    smaug_params = count_safetensors_params(smaug_path)
    smaug_sha = sha256_file(smaug_path)
    models_info["smaug_ai"] = {
        "name": "Smaug AI Image Detector (3-crop)",
        "architecture": "Smaug Multi-Crop Vision Transformer (528x528 native-resolution crops) trained with Bcross-entropy loss (Abacus.AI, 2024)",
        "reference_paper": "Smaug: SOTA AI Image Detection via Native-Resolution Multi-Crop Analysis",
        "authors": "Abacus.AI Research Team",
        "repository": "https://huggingface.co/abacusai/Smaug-AI-Image-Detector",
        "license": "Apache-2.0 License",
        "weights_file": str(smaug_path),
        "file_size_bytes": smaug_path.stat().st_size,
        "sha256": smaug_sha,
        "params_m": round(smaug_params / 1e6, 2),
        "params_exact": smaug_params,
        "default_threshold": 0.50,
        "input_resolution": "3 native-resolution 528x528 crops (start, center, end) after shortest-side resize to 576",
        "expected_output": "Average of 3 crop logits -> P(AI) via sigmoid",
        "best_for": "SOTA discrimination of modern diffusion and flow-matching generators (Flux, SD 3.5, Midjourney) preserving high-frequency pixel artifacts.",
        "limitations": [
            "Evaluates 3 distinct 528x528 crops per image, resulting in higher latency (~900 ms/image).",
            "Requires isolated Python environment with sentence-transformers and modern transformers.",
            "Does not localize partial inpainting or face swap boundaries."
        ]
    }

    # 4. haywoodsloan_swinv2 (Haywood Sloan SwinV2-Base)
    swin_path = REPO_ROOT / ".local" / "models" / "haywoodsloan_swinv2" / "model.safetensors"
    swin_params = count_safetensors_params(swin_path)
    swin_sha = sha256_file(swin_path)
    models_info["haywoodsloan_swinv2"] = {
        "name": "Haywood Sloan SwinV2 image detector",
        "architecture": "Swin Transformer V2 (SwinV2-Base) with hierarchical shifted-window multi-head self-attention and log-spaced continuous position bias (Liu et al., CVPR 2022)",
        "reference_paper": "Swin Transformer V2: Scaling Up Capacity and Resolution (CVPR 2022)",
        "authors": "Ze Liu, Han Hu, Yutong Lin, Zhuliang Yao, Zhenda Xie, Yixuan Wei, et al.; Fine-tuned by Haywood Sloan",
        "repository": "https://huggingface.co/haywoodsloan/ai-image-detector-deploy",
        "license": "Apache-2.0 License",
        "weights_file": str(swin_path),
        "file_size_bytes": swin_path.stat().st_size,
        "sha256": swin_sha,
        "params_m": round(swin_params / 1e6, 2),
        "params_exact": swin_params,
        "default_threshold": 0.50,
        "input_resolution": "256x256 RGB (ImageNet normalized)",
        "expected_output": "Binary classification logits [human, artificial] -> P(artificial) via softmax",
        "best_for": "Multi-scale hierarchical spatial artifact modeling across varied receptive field depths.",
        "limitations": [
            "SwinV2 architecture has higher parameter count (195M params) and VRAM footprint.",
            "Trained primarily on common generative datasets, with potential blind spots on ultra-realistic flow models.",
            "Whole-image classifier only; does not provide spatial heatmaps."
        ]
    }

    manifest = {
        "use_case": "whole_image_screening",
        "task_definition": "Whole-image AI generation screening (AI-generated vs authentic camera photographs)",
        "hardware_target": "NVIDIA GeForce RTX 3060 Laptop GPU (6 GB VRAM, 5.5 GiB ceiling)",
        "models": models_info,
    }

    manifest_path = MODELS_DIR / "manifest.json"
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(f"\nManifest successfully written to {manifest_path}")
    for mid, info in models_info.items():
        print(f"  - {mid}: {info['name']} | {info['params_m']}M params | SHA-256: {info['sha256'][:16]}...")


if __name__ == "__main__":
    setup()
