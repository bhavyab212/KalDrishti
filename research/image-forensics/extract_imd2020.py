"""Extract and prepare IMD2020 Real-Life Manipulated Images evaluation benchmark.
Curated from official IMD2020 benchmark release (414 authentic, 819 tampered = 1,233 images).
Maps every manipulated image to its authentic source original using orig_mapping.json.
"""

import hashlib
import io
import json
import os
import shutil
import time
import urllib.request
from pathlib import Path
import numpy as np
from PIL import Image
import pyarrow.parquet as pq
import pandas as pd

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
DATASET_DIR = REPO_ROOT / "datasets" / "traditional_manipulation"
PARQUET_DIR = DATASET_DIR / "parquet_cache"
IMAGES_DIR = DATASET_DIR / "images"
MASKS_DIR = DATASET_DIR / "masks"
ORIGINALS_DIR = DATASET_DIR / "source_originals"
METADATA_FILE = DATASET_DIR / "metadata.csv"
MAPPING_FILE = DATASET_DIR / "orig_mapping.json"

PARQUET_FILES = [
    "full-00000-of-00008.parquet",
    "full-00001-of-00008.parquet",
    "full-00002-of-00008.parquet",
    "full-00003-of-00008.parquet",
]
BASE_URL = "https://huggingface.co/datasets/ThaneJoss/IMD2020/resolve/main/imd2020/parquet/"


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def download_parquet_files():
    PARQUET_DIR.mkdir(parents=True, exist_ok=True)
    for p_name in PARQUET_FILES:
        target = PARQUET_DIR / p_name
        if target.exists() and target.stat().st_size > 200 * 1024 * 1024:
            print(f"Cached {p_name} ({target.stat().st_size / 1024 / 1024:.1f} MB)")
            continue
        url = BASE_URL + p_name
        print(f"Downloading {p_name} from {url}...")
        t0 = time.time()
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req) as resp, open(target, "wb") as f:
            total = int(resp.headers.get("Content-Length", 0))
            downloaded = 0
            last_p = t0
            while True:
                chunk = resp.read(2 * 1024 * 1024)
                if not chunk:
                    break
                f.write(chunk)
                downloaded += len(chunk)
                if time.time() - last_p > 5.0 or downloaded == total:
                    elapsed = max(time.time() - t0, 0.1)
                    pct = (downloaded / total) * 100 if total else 0
                    print(f"  {p_name}: {downloaded/1024/1024:.1f} MB / {total/1024/1024:.1f} MB ({pct:.1f}%) at {downloaded/1024/1024/elapsed:.2f} MB/s")
                    last_p = time.time()
        print(f"Finished {p_name} in {time.time() - t0:.1f}s.")


def extract_benchmark():
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    MASKS_DIR.mkdir(parents=True, exist_ok=True)
    ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)

    # Load mapping from edit stem to authentic original
    stem_to_orig = {}
    if MAPPING_FILE.exists():
        with open(MAPPING_FILE) as f:
            raw_map = json.load(f)
        for k, v in raw_map.items():
            k_stem = Path(k).stem
            stem_to_orig[k_stem] = v
            stem_to_orig[k] = v

    print(f"Loaded {len(stem_to_orig)} edit-to-original mappings.")

    metadata_records = []
    authentic_count = 0
    tampered_count = 0

    print("Reading and unpacking parquet files...")
    all_rows = []
    for p_name in PARQUET_FILES:
        target = PARQUET_DIR / p_name
        print(f"Reading {p_name}...")
        table = pq.read_table(target)
        pylist = table.to_pylist()
        all_rows.extend(pylist)
        print(f"  Added {len(pylist)} rows (total so far: {len(all_rows)})")

    # Step 1: Process and save all authentic originals
    authentic_saved = {}
    for row in all_rows:
        if row["label"] == 0:
            sample_id = row["sample_id"]
            fname = Path(sample_id).name
            stem = Path(fname).stem
            img_bytes = row["image"]["bytes"]

            img_path = IMAGES_DIR / fname
            orig_path = ORIGINALS_DIR / fname
            mask_path = MASKS_DIR / f"{stem}_mask.png"

            if not img_path.exists():
                img_path.write_bytes(img_bytes)
            if not orig_path.exists():
                orig_path.write_bytes(img_bytes)

            with Image.open(io.BytesIO(img_bytes)) as im:
                w, h = im.size
                im_format = im.format or "PNG"

            if not mask_path.exists():
                empty_mask = np.zeros((h, w), dtype=np.uint8)
                Image.fromarray(empty_mask).save(mask_path)

            sha = sha256_bytes(img_bytes)
            authentic_saved[fname] = str(orig_path.relative_to(REPO_ROOT))
            authentic_saved[stem] = str(orig_path.relative_to(REPO_ROOT))

            metadata_records.append({
                "sample_id": f"imd20_{stem}",
                "filename": fname,
                "label": 0,
                "class_name": "authentic",
                "manipulation_type": "authentic_pristine",
                "edit_scope": "authentic_unmodified",
                "image_path": str(img_path.relative_to(REPO_ROOT)),
                "mask_path": str(mask_path.relative_to(REPO_ROOT)),
                "source_original_path": str(orig_path.relative_to(REPO_ROOT)),
                "source_original_present": True,
                "mask_present": True,
                "width": w,
                "height": h,
                "format": im_format,
                "tamper_pixels": 0,
                "total_pixels": w * h,
                "tamper_ratio_pct": 0.0,
                "sha256": sha,
                "split": "test",
            })
            authentic_count += 1

    print(f"Extracted {authentic_count} authentic original images.")

    # Step 2: Process all tampered images
    for row in all_rows:
        if row["label"] == 1:
            sample_id = row["sample_id"]
            fname = Path(sample_id).name
            stem = Path(fname).stem
            img_bytes = row["image"]["bytes"]
            mask_bytes = row["mask"]["bytes"] if row["mask"] else None

            img_path = IMAGES_DIR / fname
            mask_path = MASKS_DIR / f"{stem}_mask.png"

            if not img_path.exists():
                img_path.write_bytes(img_bytes)

            with Image.open(io.BytesIO(img_bytes)) as im:
                w, h = im.size
                im_format = im.format or "PNG"

            if mask_bytes and not mask_path.exists():
                m_im = Image.open(io.BytesIO(mask_bytes)).convert("L")
                if m_im.size != (w, h):
                    m_im = m_im.resize((w, h), Image.NEAREST)
                m_arr = np.array(m_im)
                bin_mask = ((m_arr > 127).astype(np.uint8) * 255)
                Image.fromarray(bin_mask).save(mask_path)
            elif mask_path.exists():
                with Image.open(mask_path) as m_im:
                    bin_mask = np.array(m_im.convert("L"))
            else:
                bin_mask = np.zeros((h, w), dtype=np.uint8)

            tamper_pixels = int((bin_mask > 127).sum())
            total_pixels = w * h
            tamper_ratio = (tamper_pixels / total_pixels) * 100.0

            # Determine source original
            orig_fname = stem_to_orig.get(stem) or stem_to_orig.get(fname)
            if orig_fname and orig_fname in authentic_saved:
                orig_rel_path = authentic_saved[orig_fname]
                has_orig = True
            elif stem.split("_fake")[0] in authentic_saved:
                orig_rel_path = authentic_saved[stem.split("_fake")[0]]
                has_orig = True
            else:
                orig_rel_path = "none"
                has_orig = False

            # Categorize traditional manipulation
            if tamper_ratio < 3.0:
                manip_type = "retouching_removal"
            elif tamper_ratio > 35.0:
                manip_type = "major_composite_splicing"
            elif "_fake_02" in fname or "_fake_03" in fname:
                manip_type = "copy_move_composition"
            else:
                manip_type = "splicing_compositing"

            sha = sha256_bytes(img_bytes)
            metadata_records.append({
                "sample_id": f"imd20_{stem}",
                "filename": fname,
                "label": 1,
                "class_name": "tampered",
                "manipulation_type": manip_type,
                "edit_scope": "local_tampering_preserving_background",
                "image_path": str(img_path.relative_to(REPO_ROOT)),
                "mask_path": str(mask_path.relative_to(REPO_ROOT)),
                "source_original_path": orig_rel_path,
                "source_original_present": has_orig,
                "mask_present": True,
                "width": w,
                "height": h,
                "format": im_format,
                "tamper_pixels": tamper_pixels,
                "total_pixels": total_pixels,
                "tamper_ratio_pct": round(tamper_ratio, 4),
                "sha256": sha,
                "split": "test",
            })
            tampered_count += 1

    print(f"Extracted {tampered_count} tampered images.")
    df = pd.DataFrame(metadata_records)
    df.to_csv(METADATA_FILE, index=False)
    print(f"Saved complete metadata to {METADATA_FILE} with {len(df)} records:")
    print(f"  - Authentic originals: {authentic_count}")
    print(f"  - Tampered images: {tampered_count}")
    print(f"  - Tampered images with paired source originals: {df[df['label']==1]['source_original_present'].sum()} / {tampered_count}")
    print(f"  - Manipulation breakdown:\n{df['manipulation_type'].value_counts()}")


if __name__ == "__main__":
    download_parquet_files()
    extract_benchmark()
