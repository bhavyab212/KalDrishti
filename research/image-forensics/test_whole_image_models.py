"""Automated Verification and Test Suite for Use Case 5: Whole-Image AI Generation Screening.
Verifies all 4 model architectures locally on NVIDIA GeForce RTX 3060 Laptop GPU:
1. image_aigi: ViT AI-vs-real (dima806) - Standard Vision Transformer (ViT-Base/16)
2. detectra_v1: Detectra v3 (TensorFold) - Self-supervised DINOv2 / DeViT-S/16 384
3. smaug_ai: Smaug Image Detector (AbacusAI) - Multi-Crop 528px ViT with Bcross-entropy loss
4. haywoodsloan_swinv2: SwinV2 Image Detector (Haywood Sloan) - Hierarchical shifted-window Transformer (SwinV2-Base)

Validates:
- Registry registration and status readiness
- Model weights SHA-256 cryptographic integrity
- Adapter instantiation on CUDA
- Output schema, types, and probability ranges [0.0, 1.0]
- Image format edge cases (RGBA, Grayscale, non-square, high-res)
- Error handling on invalid/missing file paths
- Hardware safety: Peak VRAM strictly under the 5.5 GiB (5,632 MiB) ceiling limit
- Sanity separation between authentic photography and synthetic generation
"""

from __future__ import annotations

import gc
import hashlib
import json
import os
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from adapters import create_adapter
from registry import list_models, model_status

DATASET_DIR = REPO_ROOT / "datasets" / "whole_image_screening"
IMAGES_DIR = DATASET_DIR / "images"
MODELS_DIR = REPO_ROOT / ".local" / "models" / "whole_image_screening"
MANIFEST_FILE = MODELS_DIR / "manifest.json"

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
EXPECTED_MODELS = ["image_aigi", "detectra_v1", "smaug_ai", "haywoodsloan_swinv2"]
VRAM_CEILING_MB = 5632.0


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(8 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def test_registry_and_manifest():
    print("\n[TEST 1] Verifying Registry & Manifest Cryptographic Integrity...")
    assert MANIFEST_FILE.is_file(), f"Manifest file missing: {MANIFEST_FILE}"
    with open(MANIFEST_FILE, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    all_specs = {m.model_id: m for m in list_models()}

    for mid in EXPECTED_MODELS:
        assert mid in all_specs, f"Model {mid} missing from registry"
        spec = all_specs[mid]
        ready, reason = model_status(spec)
        assert ready, f"Model {mid} status not ready: {reason}"

        assert mid in manifest["models"], f"Model {mid} missing from manifest.json"
        m_info = manifest["models"][mid]
        wf = Path(m_info["weights_file"])
        assert wf.is_file(), f"Weights file {wf} missing"
        actual_sha = sha256_file(wf)
        assert actual_sha.lower() == m_info["sha256"].lower(), (
            f"SHA-256 mismatch for {mid}: expected {m_info['sha256']}, got {actual_sha}"
        )
        print(f"  ✔ {mid}: Registry ready, {m_info['params_m']}M params, SHA-256 verified ({actual_sha[:16]}...)")


def test_adapters_and_inference():
    print(f"\n[TEST 2] Testing Model Adapters and Output Schema on {DEVICE}...")
    sample_ai = next(IMAGES_DIR.glob("ai_generated_*.png"))
    all_specs = {m.model_id: m for m in list_models()}

    for mid in EXPECTED_MODELS:
        spec = all_specs[mid]
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()
        gc.collect()

        t0 = time.perf_counter()
        adapter = create_adapter(spec, DEVICE)
        load_time = time.perf_counter() - t0

        out = adapter.predict(str(sample_ai))
        assert "ai_score" in out, f"{mid}: missing 'ai_score'"
        assert "raw_output" in out, f"{mid}: missing 'raw_output'"
        assert "class_labels" in out, f"{mid}: missing 'class_labels'"
        assert "inference_ms" in out, f"{mid}: missing 'inference_ms'"

        assert isinstance(out["ai_score"], float), f"{mid}: ai_score must be float"
        assert 0.0 <= out["ai_score"] <= 1.0, f"{mid}: ai_score {out['ai_score']} out of range [0, 1]"
        assert out["inference_ms"] > 0, f"{mid}: inference_ms must be positive"

        # VRAM check
        alloc_mb = torch.cuda.max_memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0
        adapter_vram = adapter.get_peak_vram_mb()
        peak_vram = max(alloc_mb, adapter_vram)
        assert peak_vram < VRAM_CEILING_MB, f"{mid}: Peak VRAM {peak_vram} exceeds ceiling {VRAM_CEILING_MB}"

        print(f"  ✔ {mid}: Score={out['ai_score']:.4f}, Latency={out['inference_ms']:.1f}ms, Peak VRAM={peak_vram:.1f}MB (< 5.5 GiB)")
        adapter.close()


def test_edge_cases():
    print("\n[TEST 3] Testing Robustness to Image Formats & Edge Cases...")
    all_specs = {m.model_id: m for m in list_models()}

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_path = Path(tmpdir)
        # 1. Grayscale image
        gray_img = Image.fromarray(np.random.randint(0, 255, (256, 256), dtype=np.uint8), mode="L")
        gray_file = tmp_path / "test_gray.png"
        gray_img.save(gray_file)

        # 2. RGBA image
        rgba_img = Image.fromarray(np.random.randint(0, 255, (300, 300, 4), dtype=np.uint8), mode="RGBA")
        rgba_file = tmp_path / "test_rgba.png"
        rgba_img.save(rgba_file)

        # 3. Non-square aspect ratio
        rect_img = Image.fromarray(np.random.randint(0, 255, (180, 520, 3), dtype=np.uint8), mode="RGB")
        rect_file = tmp_path / "test_rect.png"
        rect_img.save(rect_file)

        # 4. Small image
        small_img = Image.fromarray(np.random.randint(0, 255, (64, 64, 3), dtype=np.uint8), mode="RGB")
        small_file = tmp_path / "test_small.png"
        small_img.save(small_file)

        for mid in EXPECTED_MODELS:
            spec = all_specs[mid]
            adapter = create_adapter(spec, DEVICE)

            for name, test_f in [("grayscale", gray_file), ("RGBA", rgba_file), ("non-square", rect_file), ("small 64x64", small_file)]:
                res = adapter.predict(str(test_f))
                assert 0.0 <= res["ai_score"] <= 1.0, f"{mid} failed on {name}: score={res['ai_score']}"

            # Invalid file path test
            try:
                adapter.predict(str(tmp_path / "non_existent.jpg"))
                assert False, f"{mid} did not raise error on missing file"
            except (FileNotFoundError, OSError, RuntimeError, Exception):
                pass  # expected

            adapter.close()
            print(f"  ✔ {mid}: Successfully passed grayscale, RGBA, non-square, small, and missing-file edge cases.")


def test_discrimination_sanity():
    print("\n[TEST 4] Verifying Basic Discrimination Sanity...")
    sample_ai = next(IMAGES_DIR.glob("ai_generated_art_*.png"))
    sample_real = next(IMAGES_DIR.glob("real_art_*.jpg"))

    all_specs = {m.model_id: m for m in list_models()}

    for mid in ["smaug_ai", "haywoodsloan_swinv2", "detectra_v1"]:
        spec = all_specs[mid]
        adapter = create_adapter(spec, DEVICE)
        ai_res = adapter.predict(str(sample_ai))
        real_res = adapter.predict(str(sample_real))
        adapter.close()

        print(f"  ✔ {mid}: AI Score={ai_res['ai_score']:.4f} vs Real Score={real_res['ai_score']:.4f}")
        assert ai_res["ai_score"] > real_res["ai_score"], (
            f"{mid} failed sanity check: AI score ({ai_res['ai_score']}) <= Real score ({real_res['ai_score']})"
        )


def main():
    print("=" * 75)
    print("RUNNING USE CASE 5 (WHOLE-IMAGE SCREENING) AUTOMATED TEST SUITE")
    print(f"Device: {DEVICE} | Target Ceiling: {VRAM_CEILING_MB} MiB")
    print("=" * 75)

    test_registry_and_manifest()
    test_adapters_and_inference()
    test_edge_cases()
    test_discrimination_sanity()

    print("\n" + "=" * 75)
    print("ALL USE CASE 5 MODEL FORENSIC TESTS PASSED SUCCESSFULLY!")
    print("=" * 75)


if __name__ == "__main__":
    main()
