"""Download and prepare IMD2020 Real-Life Manipulated Images dataset.
Official source: http://staff.utia.cas.cz/novozada/db/IMD2020.zip
Authors: Adam Novozámský, Babak Mahdian, Stanislav Saic (WACV 2020)
"""

import hashlib
import io
import os
import shutil
import ssl
import sys
import time
import urllib.request
import zipfile
from pathlib import Path
import numpy as np
from PIL import Image
import pandas as pd

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
DATASET_DIR = REPO_ROOT / "datasets" / "traditional_manipulation"
ZIP_PATH = DATASET_DIR / "IMD2020.zip"
IMAGES_DIR = DATASET_DIR / "images"
MASKS_DIR = DATASET_DIR / "masks"
ORIGINALS_DIR = DATASET_DIR / "source_originals"
METADATA_FILE = DATASET_DIR / "metadata.csv"

URL = "http://staff.utia.cas.cz/novozada/db/IMD2020.zip"
EXPECTED_SIZE = 592836398


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def download_dataset():
    DATASET_DIR.mkdir(parents=True, exist_ok=True)
    if ZIP_PATH.exists() and ZIP_PATH.stat().st_size == EXPECTED_SIZE:
        print(f"Zip already downloaded: {ZIP_PATH} ({ZIP_PATH.stat().st_size} bytes)")
        return

    print(f"Downloading IMD2020.zip from {URL} to {ZIP_PATH}...")
    ctx = ssl._create_unverified_context()
    req = urllib.request.Request(URL, headers={"User-Agent": "KalDrishti-Evaluation/1.0"})
    
    t0 = time.time()
    downloaded = 0
    with urllib.request.urlopen(req, context=ctx) as resp, open(ZIP_PATH, "wb") as out_f:
        total = int(resp.headers.get("Content-Length", EXPECTED_SIZE))
        last_print = t0
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            out_f.write(chunk)
            downloaded += len(chunk)
            if time.time() - last_print > 5.0 or downloaded == total:
                elapsed = time.time() - t0
                rate = (downloaded / 1024 / 1024) / max(elapsed, 0.1)
                pct = (downloaded / total) * 100
                print(f"Downloaded {downloaded / 1024 / 1024:.1f} MB / {total / 1024 / 1024:.1f} MB ({pct:.1f}%) at {rate:.2f} MB/s")
                last_print = time.time()

    print(f"Download complete in {time.time() - t0:.1f}s. Size: {ZIP_PATH.stat().st_size} bytes.")


def extract_and_organize():
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    MASKS_DIR.mkdir(parents=True, exist_ok=True)
    ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)

    print("Opening IMD2020.zip...")
    zf = zipfile.ZipFile(ZIP_PATH)
    all_names = zf.namelist()

    # IMD2020 structure:
    # <group_id>/<group_id>_orig.jpg
    # <group_id>/<edit_id>.[jpg/png]
    # <group_id>/<edit_id>_mask.png

    groups = {}
    for name in all_names:
        if name.endswith("/"):
            continue
        parts = name.split("/")
        if len(parts) == 2:
            group_id, filename = parts
            if group_id not in groups:
                groups[group_id] = {"orig": None, "edits": {}}
            if filename.endswith("_orig.jpg") or filename.endswith("_orig.png"):
                groups[group_id]["orig"] = name
            elif "_mask." in filename:
                base = filename.split("_mask.")[0]
                if base not in groups[group_id]["edits"]:
                    groups[group_id]["edits"][base] = {"image": None, "mask": None}
                groups[group_id]["edits"][base]["mask"] = name
            else:
                base = filename.rsplit(".", 1)[0]
                if base not in groups[group_id]["edits"]:
                    groups[group_id]["edits"][base] = {"image": None, "mask": None}
                groups[group_id]["edits"][base]["image"] = name

    print(f"Found {len(groups)} submission groups in archive.")

    metadata_records = []
    authentic_count = 0
    tampered_count = 0

    # First extract authentic originals
    print("Processing authentic originals...")
    for group_id, gdata in groups.items():
        orig_name = gdata["orig"]
        if not orig_name:
            continue
        orig_ext = Path(orig_name).suffix.lower()
        dst_name = f"{group_id}_orig{orig_ext}"
        dst_img_path = IMAGES_DIR / dst_name
        dst_mask_path = MASKS_DIR / f"{group_id}_orig_mask.png"
        dst_src_path = ORIGINALS_DIR / dst_name

        if not dst_img_path.exists():
            img_bytes = zf.read(orig_name)
            dst_img_path.write_bytes(img_bytes)
            dst_src_path.write_bytes(img_bytes)

        # Check image validity
        try:
            with Image.open(dst_img_path) as im:
                w, h = im.size
                im_format = im.format
        except Exception as e:
            print(f"Skipping corrupt orig {orig_name}: {e}")
            continue

        # Create authentic empty mask if not exists
        if not dst_mask_path.exists():
            empty_mask = np.zeros((h, w), dtype=np.uint8)
            Image.fromarray(empty_mask).save(dst_mask_path)

        sha = sha256_file(dst_img_path)
        metadata_records.append({
            "image_id": f"{group_id}_orig",
            "group_id": group_id,
            "filename": dst_name,
            "image_path": str(dst_img_path.relative_to(REPO_ROOT)),
            "mask_path": str(dst_mask_path.relative_to(REPO_ROOT)),
            "source_original_path": str(dst_src_path.relative_to(REPO_ROOT)),
            "label": 0,
            "class_name": "authentic",
            "manipulation_type": "none",
            "format": im_format,
            "width": w,
            "height": h,
            "tamper_pixels": 0,
            "total_pixels": w * h,
            "tamper_ratio_pct": 0.0,
            "sha256": sha,
            "split": "test",
        })
        authentic_count += 1

    print(f"Extracted {authentic_count} authentic original images.")

    # Now extract tampered images with matching masks and source originals
    print("Processing tampered images...")
    for group_id, gdata in groups.items():
        orig_name = gdata["orig"]
        orig_rel_path = str((ORIGINALS_DIR / f"{group_id}_orig.jpg").relative_to(REPO_ROOT)) if orig_name else "none"

        for edit_id, edata in gdata["edits"].items():
            img_zip_name = edata["image"]
            mask_zip_name = edata["mask"]

            if not img_zip_name or not mask_zip_name:
                continue

            img_ext = Path(img_zip_name).suffix.lower()
            dst_img_name = f"{group_id}_{edit_id}{img_ext}"
            dst_mask_name = f"{group_id}_{edit_id}_mask.png"

            dst_img_path = IMAGES_DIR / dst_img_name
            dst_mask_path = MASKS_DIR / dst_mask_name

            if not dst_img_path.exists():
                dst_img_path.write_bytes(zf.read(img_zip_name))
            if not dst_mask_path.exists():
                dst_mask_path.write_bytes(zf.read(mask_zip_name))

            try:
                with Image.open(dst_img_path) as im:
                    w, h = im.size
                    im_format = im.format
                with Image.open(dst_mask_path) as m_im:
                    mw, mh = m_im.size
                    # Normalize mask to binary 0/255
                    m_arr = np.array(m_im.convert("L"))
                    # If mask dimensions mismatch image, resize nearest
                    if (mw, mh) != (w, h):
                        m_im_resized = m_im.resize((w, h), Image.NEAREST)
                        m_arr = np.array(m_im_resized.convert("L"))
                        m_im_resized.save(dst_mask_path)
                    tamper_pixels = int((m_arr > 127).sum())
                    total_pixels = w * h
                    tamper_ratio = (tamper_pixels / total_pixels) * 100.0
            except Exception as e:
                print(f"Skipping corrupt edit {img_zip_name}: {e}")
                continue

            # In IMD2020, manipulations are real-world Reddit Photoshop Battles compositions:
            # We categorize by tampering coverage and properties:
            # - Splicing / Compositing (typical external elements inserted)
            # - Copy-Move / Retouching / Removal
            manip_type = "splicing_compositing"
            if tamper_ratio < 2.0:
                manip_type = "retouching_small_removal"
            elif tamper_ratio > 40.0:
                manip_type = "major_composite_splicing"
            else:
                manip_type = "splicing_compositing"

            sha = sha256_file(dst_img_path)
            metadata_records.append({
                "image_id": f"{group_id}_{edit_id}",
                "group_id": group_id,
                "filename": dst_img_name,
                "image_path": str(dst_img_path.relative_to(REPO_ROOT)),
                "mask_path": str(dst_mask_path.relative_to(REPO_ROOT)),
                "source_original_path": orig_rel_path,
                "label": 1,
                "class_name": "tampered",
                "manipulation_type": manip_type,
                "format": im_format,
                "width": w,
                "height": h,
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
    print(f"Saved metadata to {METADATA_FILE} with {len(df)} total records ({authentic_count} authentic, {tampered_count} tampered).")


if __name__ == "__main__":
    download_dataset()
    extract_and_organize()
