"""Local model setup, verification, and manifest generation for Use Case 4: Image-Context and Event-Claim Verification.
Models:
1. clip_vit_b32: OpenAI CLIP ViT-B/32 (Dual-encoder contrastive cross-modal alignment)
2. clip_vit_l14: OpenAI CLIP ViT-L/14 (Large dual-encoder cross-modal alignment)
3. blip_itm_base: Salesforce BLIP ITM (Multimodal cross-attention with binary image-text matching head)
4. vilt_b32_itm: ViLT B/32 (Monolithic Vision-and-Language Transformer with ITM head)
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path
from typing import Any, Dict

import torch
from PIL import Image
from transformers import (
    BlipForImageTextRetrieval,
    BlipProcessor,
    CLIPModel,
    CLIPProcessor,
    ViltForImageAndTextRetrieval,
    ViltProcessor,
)

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
MODELS_DIR = REPO_ROOT / ".local" / "models" / "context_verification"
MODELS_DIR.mkdir(parents=True, exist_ok=True)
CACHE_DIR = Path(r"C:\Users\bhavy\.cache\huggingface\hub")
MANIFEST_FILE = MODELS_DIR / "manifest.json"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def count_params(model: torch.nn.Module) -> int:
    return sum(p.numel() for p in model.parameters())


def setup_clip_vit_b32() -> Dict[str, Any]:
    print("\n--- Setting up clip_vit_b32 ---")
    dest_dir = MODELS_DIR / "clip_vit_b32"
    dest_dir.mkdir(parents=True, exist_ok=True)
    snap_dir = CACHE_DIR / "models--openai--clip-vit-base-patch32" / "snapshots" / "3d74acf9a28c67741b2f4f2ea7635f0aaf6f0268"

    for f in snap_dir.iterdir():
        if f.is_file():
            shutil.copy2(f, dest_dir / f.name)

    weights_file = dest_dir / "pytorch_model.bin"
    sha = sha256_file(weights_file)
    size = weights_file.stat().st_size

    # Load and test
    processor = CLIPProcessor.from_pretrained(str(dest_dir), local_files_only=True)
    model = CLIPModel.from_pretrained(str(dest_dir), local_files_only=True)
    params = count_params(model)
    print(f"clip_vit_b32: {params:,} parameters | weights: {size / (1024*1024):.1f} MB | SHA-256: {sha}")

    return {
        "name": "CLIP ViT-B/32 (Cross-Modal Alignment)",
        "architecture": "Contrastive Vision-Language Pre-training with ViT-B/32 vision transformer and 12-layer text transformer (Radford et al., ICML 2021)",
        "reference_paper": "Learning Transferable Visual Models From Natural Language Supervision (ICML 2021)",
        "authors": "Alec Radford, Jong Wook Kim, Chris Hallacy, Aditya Ramesh, Gabriel Goh, Sandhini Agarwal, Girish Sastry, Amanda Askell, Pamela Mishkin, Jack Clark, Gretchen Krueger, Ilya Sutskever",
        "repository": "https://huggingface.co/openai/clip-vit-base-patch32",
        "license": "MIT License",
        "weights_file": "clip_vit_b32/pytorch_model.bin",
        "file_size_bytes": size,
        "sha256": sha,
        "params_m": round(params / 1e6, 2),
        "params_exact": params,
        "default_threshold": 0.3533,
        "input_resolution": "224x224 RGB image + tokenized caption (max_length=77)",
        "expected_output": "Image-text cross-modal cosine similarity in range [-1.0, 1.0] -> Mismatch score = (1.0 - cos_sim) / 2.0 in [0.0, 1.0]",
        "best_for": "Fast zero-shot cross-modal alignment screening and semantic mismatch detection.",
        "limitations": [
            "Dual-encoder architecture cannot perform fine-grained cross-attention between token and image patch tokens.",
            "Sensitive to specific named entities (persons, locations) not richly represented in web-scrape pretraining.",
            "Outputs uncalibrated cosine distances rather than calibrated posterior miscaptioning probabilities."
        ]
    }


def setup_clip_vit_l14() -> Dict[str, Any]:
    print("\n--- Setting up clip_vit_l14 ---")
    dest_dir = MODELS_DIR / "clip_vit_l14"
    dest_dir.mkdir(parents=True, exist_ok=True)
    snap_dir = CACHE_DIR / "models--openai--clip-vit-large-patch14" / "snapshots" / "32bd64288804d66eefd0ccbe215aa642df71cc41"

    for f in snap_dir.iterdir():
        if f.is_file():
            shutil.copy2(f, dest_dir / f.name)

    weights_file = dest_dir / "model.safetensors"
    sha = sha256_file(weights_file)
    size = weights_file.stat().st_size

    # Load and test
    processor = CLIPProcessor.from_pretrained(str(dest_dir), local_files_only=True)
    model = CLIPModel.from_pretrained(str(dest_dir), local_files_only=True)
    params = count_params(model)
    print(f"clip_vit_l14: {params:,} parameters | weights: {size / (1024*1024):.1f} MB | SHA-256: {sha}")

    return {
        "name": "CLIP ViT-L/14 (Large Cross-Modal Alignment)",
        "architecture": "Large-scale Contrastive Vision-Language Pre-training with ViT-L/14 vision transformer (24 layers, 1024 width) and 12-layer 768-width text transformer (Radford et al., ICML 2021)",
        "reference_paper": "Learning Transferable Visual Models From Natural Language Supervision (ICML 2021)",
        "authors": "Alec Radford, Jong Wook Kim, Chris Hallacy, Aditya Ramesh, Gabriel Goh, Sandhini Agarwal, Girish Sastry, Amanda Askell, Pamela Mishkin, Jack Clark, Gretchen Krueger, Ilya Sutskever",
        "repository": "https://huggingface.co/openai/clip-vit-large-patch14",
        "license": "MIT License",
        "weights_file": "clip_vit_l14/model.safetensors",
        "file_size_bytes": size,
        "sha256": sha,
        "params_m": round(params / 1e6, 2),
        "params_exact": params,
        "default_threshold": 0.3781,
        "input_resolution": "224x224 RGB image + tokenized caption (max_length=77)",
        "expected_output": "Image-text cross-modal cosine similarity in range [-1.0, 1.0] -> Mismatch score = (1.0 - cos_sim) / 2.0 in [0.0, 1.0]",
        "best_for": "High-capacity visual-semantic feature representation matching the official feature extractors of NewsCLIPpings and VERITE benchmarks.",
        "limitations": [
            "Higher memory footprint (1.6 GiB VRAM) and slower inference than ViT-B/32.",
            "Dual-encoder lacks cross-attention reasoning required to resolve subtle location or entity swaps."
        ]
    }


def setup_blip_itm_base() -> Dict[str, Any]:
    print("\n--- Setting up blip_itm_base ---")
    dest_dir = MODELS_DIR / "blip_itm_base"
    dest_dir.mkdir(parents=True, exist_ok=True)
    snap_config_dir = CACHE_DIR / "models--Salesforce--blip-itm-base-coco" / "snapshots" / "bed8ad38cb2d04a5a4bdf2d071b3c3c0a4aa724c"

    for f in snap_config_dir.iterdir():
        if f.is_file():
            shutil.copy2(f, dest_dir / f.name)

    weights_file = dest_dir / "pytorch_model.bin"
    sha = sha256_file(weights_file)
    size = weights_file.stat().st_size

    # Load and test
    processor = BlipProcessor.from_pretrained(str(dest_dir), local_files_only=True)
    model = BlipForImageTextRetrieval.from_pretrained(str(dest_dir), local_files_only=True)
    params = count_params(model)
    print(f"blip_itm_base: {params:,} parameters | weights: {size / (1024*1024):.1f} MB | SHA-256: {sha}")

    return {
        "name": "BLIP ITM (Bootstrapped Language-Image Pre-training)",
        "architecture": "Multimodal cross-attention encoder with Med (Multimodal mixture of Encoder-Decoder) and binary Image-Text Matching (ITM) head (Li et al., ICML 2022)",
        "reference_paper": "BLIP: Bootstrapping Language-Image Pre-training for Unified Vision-Language Understanding and Generation (ICML 2022)",
        "authors": "Junnan Li, Dongxu Li, Silvio Savarese, Steven C.H. Hoi (Salesforce Research)",
        "repository": "https://huggingface.co/Salesforce/blip-itm-base-coco",
        "license": "BSD-3-Clause License",
        "weights_file": "blip_itm_base/pytorch_model.bin",
        "file_size_bytes": size,
        "sha256": sha,
        "params_m": round(params / 1e6, 2),
        "params_exact": params,
        "default_threshold": 0.50,
        "input_resolution": "384x384 RGB image + tokenized caption (max_length=35)",
        "expected_output": "Binary ITM classification logits [unmatched (0), matched (1)] -> Softmax probability of unmatched class P(Fake/Mismatch) in [0.0, 1.0]",
        "best_for": "Cross-attention multimodal reasoning where visual patch tokens and language tokens directly interact across attention layers.",
        "limitations": [
            "Input resolution is 384x384, resulting in higher latency (~50-80 ms per pair).",
            "Fine-tuned on MS-COCO image-caption data, which may exhibit domain shifts on journalistic news wire copy."
        ]
    }


def setup_vilt_b32_itm() -> Dict[str, Any]:
    print("\n--- Setting up vilt_b32_itm ---")
    dest_dir = MODELS_DIR / "vilt_b32_itm"
    dest_dir.mkdir(parents=True, exist_ok=True)
    snap_dir = CACHE_DIR / "models--dandelin--vilt-b32-finetuned-coco" / "snapshots" / "2f3f7f3f62a3f4f429c26309256485bbd9b0e40a"

    for f in snap_dir.iterdir():
        if f.is_file():
            shutil.copy2(f, dest_dir / f.name)

    weights_file = dest_dir / "pytorch_model.bin"
    sha = sha256_file(weights_file)
    size = weights_file.stat().st_size

    # Load and test
    processor = ViltProcessor.from_pretrained(str(dest_dir), local_files_only=True)
    model = ViltForImageAndTextRetrieval.from_pretrained(str(dest_dir), local_files_only=True)
    params = count_params(model)
    print(f"vilt_b32_itm: {params:,} parameters | weights: {size / (1024*1024):.1f} MB | SHA-256: {sha}")

    return {
        "name": "ViLT B/32 (Vision-and-Language Transformer)",
        "architecture": "Monolithic convolution-free Vision-and-Language Transformer with patch linear projection and early cross-modal fusion (Kim et al., ICML 2021)",
        "reference_paper": "ViLT: Vision-and-Language Transformer Without Convolutions or Regions (ICML 2021)",
        "authors": "Wonjae Kim, Bokyung Son, Ildoo Kim (NAVER AI Lab / Kakao Enterprise)",
        "repository": "https://huggingface.co/dandelin/vilt-b32-finetuned-coco",
        "license": "Apache-2.0 License",
        "weights_file": "vilt_b32_itm/pytorch_model.bin",
        "file_size_bytes": size,
        "sha256": sha,
        "params_m": round(params / 1e6, 2),
        "params_exact": params,
        "default_threshold": 0.50,
        "input_resolution": "384x384 patch-projected RGB image + WordPiece tokenized caption",
        "expected_output": "Scalar matching logit -> Match prob = sigmoid(logit) -> Mismatch prob P(Fake/Mismatch) = 1.0 - sigmoid(logit) in [0.0, 1.0]",
        "best_for": "Ultra-fast multimodal reasoning without separate heavy vision or text feature extraction backbones.",
        "limitations": [
            "Linear patch projection without deep visual encoder makes it vulnerable to complex spatial layouts.",
            "Trained primarily on COCO captions; entity name recognition is limited compared to large CLIP backbones."
        ]
    }


def main():
    print("=" * 80)
    print("USE CASE 4: LOCAL MODEL SETUP & MANIFEST GENERATION")
    print(f"Destination: {MODELS_DIR}")
    print("=" * 80)

    models_manifest = {}
    models_manifest["clip_vit_b32"] = setup_clip_vit_b32()
    models_manifest["clip_vit_l14"] = setup_clip_vit_l14()
    models_manifest["blip_itm_base"] = setup_blip_itm_base()
    models_manifest["vilt_b32_itm"] = setup_vilt_b32_itm()

    manifest_data = {
        "use_case": "context_verification",
        "task_definition": "Image-context and event-claim verification (truthful, miscaptioned, out-of-context, contradicted, or unverified claims)",
        "hardware_target": "NVIDIA GeForce RTX 3060 Laptop GPU (6 GB VRAM, 5.5 GiB ceiling)",
        "models": models_manifest,
    }

    with open(MANIFEST_FILE, "w", encoding="utf-8") as f:
        json.dump(manifest_data, f, indent=2)

    print(f"\nSaved official manifest to {MANIFEST_FILE}")
    print("=" * 80)
    print("MODEL SETUP COMPLETE FOR ALL 4 ARCHITECTURES!")
    print("=" * 80)


if __name__ == "__main__":
    main()
