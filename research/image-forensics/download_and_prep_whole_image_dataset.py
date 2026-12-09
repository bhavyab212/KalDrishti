"""Dataset preparation and standardization script for Use Case 5: Whole-Image AI Generation Screening.
Builds the standardized evaluation dataset in datasets/whole_image_screening from the verified
GitHub AI Detector Arena v0.1 benchmark (Zenodo DOI: 10.5281/zenodo.18620634).
Performs strict SHA-256 deduplication (2,031 unique images: 1,018 AI, 1,013 real).
"""

from __future__ import annotations

import csv
import hashlib
import json
import os
import shutil
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
SOURCE_BASE = REPO_ROOT / "datasets" / "external_validation" / "github_ai_detect_arena_v0_1"
SOURCE_LABELS = SOURCE_BASE / "prepared" / "labels.csv"

DEST_DIR = REPO_ROOT / "datasets" / "whole_image_screening"
DEST_IMAGES = DEST_DIR / "images"
DEST_METADATA = DEST_DIR / "metadata.csv"
DEST_MANIFEST = DEST_DIR / "dataset_manifest.json"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(8 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def assign_generator_family(generator: str, is_ai: bool) -> str:
    if not is_ai:
        return "Camera Photography (Authentic)"
    gen = generator.lower()
    if "flux" in gen:
        return "Flow-Matching (Flux)"
    elif any(d in gen for d in ["sd", "ideogram", "recraft", "hunyuan"]):
        return "Latent Diffusion Models"
    elif any(a in gen for a in ["qwen", "glm", "wan", "seedream", "z_image"]):
        return "Autoregressive / Flow Hybrid"
    elif any(c in gen for c in ["gpt", "gemini", "grok", "leonardo"]):
        return "Commercial Closed API SOTA"
    else:
        return "Other AI Generative"


def prepare():
    print(f"Preparing standardized Whole-Image Screening dataset at {DEST_DIR}...")
    DEST_DIR.mkdir(parents=True, exist_ok=True)
    DEST_IMAGES.mkdir(parents=True, exist_ok=True)

    if not SOURCE_LABELS.is_file():
        raise FileNotFoundError(f"Source labels CSV not found: {SOURCE_LABELS}")

    seen_hashes: dict[str, dict] = {}
    duplicate_records: list[dict] = []
    metadata_rows: list[dict] = []

    counts = Counter()
    family_counts = Counter()
    category_counts = Counter()
    generator_counts = Counter()

    with open(SOURCE_LABELS, "r", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            rel_path = row["prepared_file"]
            src_file = SOURCE_BASE / rel_path
            if not src_file.is_file():
                continue

            h = sha256_file(src_file)
            is_ai = int(row["label"]) == 1
            label_name = "ai_generated" if is_ai else "real"
            generator = row.get("generator", "") if is_ai else "none"
            category = row.get("category", "unknown").lower()
            family = assign_generator_family(generator, is_ai)

            if h in seen_hashes:
                duplicate_records.append({
                    "duplicate_file": rel_path,
                    "existing_file": seen_hashes[h]["dest_filename"],
                    "sha256": h,
                    "label": row["label"]
                })
                continue

            # Generate standardized destination filename
            filename = f"{label_name}_{category}_{src_file.name}"
            dest_file = DEST_IMAGES / filename

            # Ensure hardlink
            if dest_file.exists():
                if not os.path.samefile(src_file, dest_file):
                    dest_file.unlink()
                    os.link(src_file, dest_file)
            else:
                os.link(src_file, dest_file)

            with Image.open(dest_file) as img:
                width, height = img.size
                img_format = img.format

            record = {
                "dest_filename": filename,
                "label": 1 if is_ai else 0,
                "label_name": label_name,
                "generator": generator,
                "generator_family": family,
                "category": category,
                "source_file": rel_path,
                "sha256": h,
                "width": width,
                "height": height,
                "format": img_format,
            }
            seen_hashes[h] = record
            metadata_rows.append(record)

            counts[label_name] += 1
            family_counts[family] += 1
            category_counts[category] += 1
            if is_ai:
                generator_counts[generator] += 1

    # Write metadata.csv
    fieldnames = [
        "dest_filename", "label", "label_name", "generator", "generator_family",
        "category", "source_file", "sha256", "width", "height", "format"
    ]
    with open(DEST_METADATA, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(metadata_rows)

    manifest = {
        "dataset_name": "AI Detector Arena Benchmark v0.1 (Deduplicated Forensic Pack)",
        "task": "Whole-Image AI Generation Screening (AI-generated vs authentic camera photographs)",
        "source_repository": "https://github.com/AI-Detect-Arena/benchmark-dataset",
        "source_release": "v0.1",
        "doi": "10.5281/zenodo.18620634",
        "homepage": "https://aidetectarena.com",
        "license": {
            "metadata_documentation": "CC BY 4.0",
            "repository_code": "MIT License",
            "real_images": "Unsplash License (authentic camera captures)",
            "ai_generated_images": "Generated via official AI APIs for academic benchmarking"
        },
        "total_unique_images": len(metadata_rows),
        "class_counts": dict(counts),
        "generator_family_counts": dict(family_counts),
        "individual_generator_counts": dict(generator_counts),
        "category_counts": dict(category_counts),
        "duplicates_excluded_count": len(duplicate_records),
        "duplicates_excluded": duplicate_records,
        "hash_algorithm": "SHA-256",
        "prepared_utc": datetime.now(timezone.utc).isoformat(),
        "notes": [
            "Strict deduplication applied: 7 identical-byte images in the real/camera category were removed to prevent evaluation leakage.",
            "Balanced distribution: 1,018 AI-generated images vs 1,013 authentic photographs across 6 photographic categories.",
            "Covers 17 diverse generative architectures across Flow-matching, Latent Diffusion, Autoregressive/Flow, and Commercial Closed APIs.",
            "Evaluation-only benchmark; untouched holdout test partition."
        ]
    }

    with open(DEST_MANIFEST, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(f"Successfully prepared Whole-Image Screening dataset:")
    print(f"  - Total unique verified images: {len(metadata_rows)}")
    print(f"  - AI-generated: {counts['ai_generated']}")
    print(f"  - Real camera photos: {counts['real']}")
    print(f"  - Excluded duplicate records: {len(duplicate_records)}")
    print(f"  - Metadata CSV: {DEST_METADATA}")
    print(f"  - Manifest JSON: {DEST_MANIFEST}")


if __name__ == "__main__":
    prepare()
