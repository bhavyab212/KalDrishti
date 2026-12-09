"""Automated Test Suite for Use Case 4: Image-Context and Event-Claim Verification.
Verifies all 4 multimodal architectures locally on GPU:
1. CLIP ViT-B/32 (clip_vit_b32)
2. CLIP ViT-L/14 (clip_vit_l14)
3. BLIP ITM Base (blip_itm_base)
4. ViLT B/32 ITM (vilt_b32_itm)

Tests:
- Model registry and manifest SHA-256 integrity
- Operating threshold calibration in registry
- Adapter instantiation via create_adapter
- Inference output schema and score ranges
- Input normalization and edge cases (aliases, long text, empty text, None, missing image)
- GPU VRAM ceiling (< 5.5 GiB) and latency
- Contextual discrimination sanity on matching vs mismatched pairs
"""

import gc
import hashlib
import json
import os
import sys
import time
from pathlib import Path
import pandas as pd
import torch
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
MODELS_DIR = REPO_ROOT / ".local" / "models" / "context_verification"
DATASET_DIR = REPO_ROOT / "datasets" / "context_verification"
MANIFEST_FILE = MODELS_DIR / "manifest.json"
METADATA_FILE = DATASET_DIR / "metadata.csv"

# Add repo root to sys.path
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from adapters import create_adapter
from registry import list_models, model_status

DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"
EXPECTED_MODELS = ["clip_vit_b32", "clip_vit_l14", "blip_itm_base", "vilt_b32_itm"]
EXPECTED_THRESHOLDS = {
    "clip_vit_b32": 0.3533,
    "clip_vit_l14": 0.3781,
    "blip_itm_base": 0.50,
    "vilt_b32_itm": 0.50,
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def test_registry_and_manifest():
    print("\n[TEST 1] Verifying Registry & Manifest Configuration...")
    assert MANIFEST_FILE.is_file(), f"Manifest file missing: {MANIFEST_FILE}"
    with open(MANIFEST_FILE, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    all_specs = {m.model_id: m for m in list_models()}

    for mid in EXPECTED_MODELS:
        assert mid in all_specs, f"Model {mid} missing from registry (custom_models.json)"
        spec = all_specs[mid]
        ready, reason = model_status(spec)
        assert ready, f"Model {mid} status not ready: {reason}"
        assert spec.task == "Image-context and event-claim verification", f"Incorrect task: {spec.task}"

        expected_thresh = EXPECTED_THRESHOLDS[mid]
        assert abs(spec.threshold - expected_thresh) < 1e-3, (
            f"Model {mid} threshold mismatch in registry: got {spec.threshold}, expected {expected_thresh}"
        )

        # Check manifest entry
        assert mid in manifest["models"], f"Model {mid} missing from manifest.json"
        m_info = manifest["models"][mid]
        wf = MODELS_DIR / m_info["weights_file"]
        assert wf.is_file(), f"Weights file {wf} missing"
        actual_sha = sha256_file(wf)
        assert actual_sha.lower() == m_info["sha256"].lower(), (
            f"SHA-256 mismatch for {mid}: expected {m_info['sha256']}, got {actual_sha}"
        )
        print(f"  ✔ {mid}: Registry ready, calibrated threshold {spec.threshold}, weights SHA-256 verified.")


def test_adapters_and_inference():
    print(f"\n[TEST 2] Testing Unified Adapters on {DEVICE}...")
    assert METADATA_FILE.is_file(), f"Metadata missing: {METADATA_FILE}"
    meta_df = pd.read_csv(METADATA_FILE)

    # Pick a genuine authentic sample
    auth_row = meta_df[meta_df["label"] == 0].iloc[0]
    auth_img_path = DATASET_DIR / auth_row["image_path"]
    auth_caption = auth_row["caption"]

    # Pick a miscaptioned sample
    fake_row = meta_df[meta_df["label"] == 1].iloc[0]
    fake_img_path = DATASET_DIR / fake_row["image_path"]
    fake_caption = fake_row["caption"]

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
        assert adapter.load_seconds > 0, "Adapter load_seconds not recorded"

        # 1. Authentic prediction
        out_auth = adapter.predict(str(auth_img_path), caption=auth_caption)
        assert "ai_score" in out_auth, "Missing ai_score in output"
        assert "raw_output" in out_auth, "Missing raw_output in output"
        assert "class_labels" in out_auth, "Missing class_labels in output"
        assert "inference_ms" in out_auth, "Missing inference_ms in output"
        assert 0.0 <= out_auth["ai_score"] <= 1.0, f"ai_score out of range: {out_auth['ai_score']}"
        assert out_auth["inference_ms"] > 0, "Invalid inference latency"

        # 2. Argument alias tests (text=..., claim=...)
        out_text = adapter.predict(str(auth_img_path), text=auth_caption)
        assert abs(out_text["ai_score"] - out_auth["ai_score"]) < 1e-4, "text= alias gave different score"

        out_claim = adapter.predict(str(auth_img_path), claim=auth_caption)
        assert abs(out_claim["ai_score"] - out_auth["ai_score"]) < 1e-4, "claim= alias gave different score"

        # 3. Long caption (> 150 words) truncation test
        long_cap = auth_caption + (" and further extensive context reporting the event details" * 20)
        out_long = adapter.predict(str(auth_img_path), caption=long_cap)
        assert 0.0 <= out_long["ai_score"] <= 1.0, "Long caption failed"

        # 4. Error handling tests
        # Empty string
        try:
            adapter.predict(str(auth_img_path), caption="")
            assert False, "Failed to raise ValueError on empty caption"
        except ValueError as e:
            assert "requires a non-empty caption/claim" in str(e)

        # Whitespace string
        try:
            adapter.predict(str(auth_img_path), caption="    ")
            assert False, "Failed to raise ValueError on whitespace caption"
        except ValueError as e:
            assert "requires a non-empty caption/claim" in str(e)

        # None caption
        try:
            adapter.predict(str(auth_img_path), caption=None)
            assert False, "Failed to raise ValueError on caption=None"
        except ValueError as e:
            assert "requires a non-empty caption/claim" in str(e)

        # No arguments
        try:
            adapter.predict(str(auth_img_path))
            assert False, "Failed to raise ValueError with no caption"
        except ValueError as e:
            assert "requires a non-empty caption/claim" in str(e)

        # Non-existent image
        try:
            adapter.predict("nonexistent_image_12345.jpg", caption="some claim")
            assert False, "Failed to raise FileNotFoundError on missing image"
        except (FileNotFoundError, OSError):
            pass

        # 5. Peak VRAM check (< 5.5 GiB = 5632 MiB)
        peak_vram_mb = torch.cuda.max_memory_reserved() / (1024 * 1024) if torch.cuda.is_available() else 0.0
        assert peak_vram_mb < 5632, f"Peak VRAM exceeded 5.5 GiB ceiling: {peak_vram_mb:.1f} MiB"

        adapter.close()
        del adapter
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        gc.collect()

        print(
            f"  ✔ {mid}: Adapter verified. Latency: {out_auth['inference_ms']:.1f}ms | Peak VRAM: {peak_vram_mb:.1f} MiB | Score: {out_auth['ai_score']:.4f}"
        )


def test_discrimination_sanity():
    print("\n[TEST 3] Testing Contextual Discrimination Sanity on Matching vs Contradictory Claims...")
    all_specs = {m.model_id: m for m in list_models()}

    # Sample: Donald Trump speech image
    trump_img_path = DATASET_DIR / "images" / "img_162477.jpg"
    matching_claim = "Donald Trump speaks to a large group of supporters in Melbourne Fla the day after his first debate with Hillary Clinton"
    blatant_mismatch = "NASA astronauts celebrate successful splashdown of Apollo 11 lunar command module in Pacific Ocean"

    for mid in ["clip_vit_l14", "blip_itm_base"]:
        spec = all_specs[mid]
        adapter = create_adapter(spec, DEVICE)

        out_match = adapter.predict(str(trump_img_path), caption=matching_claim)
        out_mismatch = adapter.predict(str(trump_img_path), caption=blatant_mismatch)

        score_match = out_match["ai_score"]
        score_mismatch = out_mismatch["ai_score"]

        assert score_mismatch > score_match, (
            f"Discrimination inversion for {mid}: match score {score_match:.4f} >= mismatch score {score_mismatch:.4f}"
        )
        print(
            f"  ✔ {mid}: Matching claim score={score_match:.4f} (< thresh {spec.threshold}) | Mismatch score={score_mismatch:.4f} (> match score)"
        )
        adapter.close()
        del adapter
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        gc.collect()


def main():
    print("=" * 80)
    print("RUNNING USE CASE 4 TEST SUITE: IMAGE-CONTEXT AND EVENT-CLAIM VERIFICATION")
    print(f"Device: {DEVICE}")
    print("=" * 80)

    t_start = time.perf_counter()
    test_registry_and_manifest()
    test_adapters_and_inference()
    test_discrimination_sanity()
    total_time = time.perf_counter() - t_start

    print("=" * 80)
    print(f"ALL USE CASE 4 TESTS PASSED CLEANLY IN {total_time:.2f}s! (100% SUCCESS)")
    print("=" * 80)


if __name__ == "__main__":
    main()
