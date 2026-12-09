"""Configuration, paths, and hardware limits for KalDrishti Case-Specific Image Forensics Benchmark."""
from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path

BENCHMARK_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
REBUILD_ROOT = Path(r"D:\KalDrishti-Rebuild")
DATASETS_DIR = BENCHMARK_ROOT / "datasets"
REPORTS_DIR = BENCHMARK_ROOT / "reports"
LOCAL_DIR = BENCHMARK_ROOT / ".local"
MODELS_DIR = LOCAL_DIR / "models"
MODEL_SOURCES_DIR = LOCAL_DIR / "model_sources"
STAGING_DIR = Path(r"L:\KalDrishti_staging")

# Existing datasets
CUSTOM_DATASET_DIR = Path(r"D:\KalDrishti\custom_dataset\kaldrishti")
MUSIC_TEST_DIR = Path(r"C:\Users\bhavy\Music\Test folder")
WHOLE_IMAGE_DIR = DATASETS_DIR / "whole_image_screening"
FACE_MANIP_DIR = DATASETS_DIR / "face_manipulation"
PARTIAL_AI_DIR = DATASETS_DIR / "partial_ai_edit"
TRAD_MANIP_DIR = DATASETS_DIR / "traditional_manipulation"
CONTEXT_VERIF_DIR = DATASETS_DIR / "context_verification"
PROVENANCE_C2PA_DIR = DATASETS_DIR / "provenance_c2pa"

# Newly acquired / curated datasets
MAGICBRUSH_DIR = DATASETS_DIR / "magicbrush_edits"
COMOFOD_DIR = DATASETS_DIR / "comofod_copymove"
VERITE_DIR = DATASETS_DIR / "verite_context"
TINY_GENIMAGE_DIR = DATASETS_DIR / "tiny_genimage"
BACKGROUND_BENCH_DIR = DATASETS_DIR / "background_edits"
OUTPAINT_MIXED_DIR = DATASETS_DIR / "outpaint_and_mixed"
REFERENCE_BENCH_DIR = DATASETS_DIR / "reference_comparison"
FULLSCENE_FACES_DIR = DATASETS_DIR / "fullscene_faces"

# Cache directory for per-(checkpoint, adapter, device, precision, image_hash, transform, config) outputs
CACHE_DIR = LOCAL_DIR / "case_forensics_cache_v2"

# Hardware constraints
VRAM_BUDGET_MIB = 5632.0  # 5.5 GiB safe ceiling on 6 GB RTX 3060 Laptop GPU
SEED = 42

CASE_IDS = ("W", "F", "P", "B", "T", "E", "R", "V", "C")


def make_run_dir(run_id: str | None = None) -> Path:
    if not run_id:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        run_id = f"case_specific_image_forensics_{stamp}"
    run_dir = REPORTS_DIR / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    return run_dir


def get_latest_run_dir() -> Path | None:
    candidates = sorted(REPORTS_DIR.glob("case_specific_image_forensics_*"))
    return candidates[-1] if candidates else None
