"""Acquire and prepare the comprehensive still-image face manipulation dataset for Use Case 3.
Dataset composition: 1,400 curated face images across 5 distinct categories:
1. Authentic faces (500 images: 300 IMDB-WIKI + 200 FaceForensics++ original)
2. Face Swap (350 images: 150 DeepFakeFaceSwap + 100 FF++ FaceSwap + 100 FF++ Deepfakes)
3. Expression Reenactment (200 images: 150 FF++ Face2Face + 50 FF++ NeuralTextures)
4. Facial Attribute Editing (200 images: DeepFakeFace Stable Diffusion Inpainting)
5. Synthesized Faces (150 images: DeepFakeFace Stable Diffusion Text2Img)
"""

from __future__ import annotations

import concurrent.futures
import csv
import hashlib
import io
import os
import random
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List

import cv2
import fsspec
import numpy as np
import pyarrow.parquet as pq
from PIL import Image

random.seed(42)

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
DATASET_DIR = REPO_ROOT / "datasets" / "face_manipulation"
IMAGES_DIR = DATASET_DIR / "images"
METADATA_FILE = DATASET_DIR / "metadata.csv"

IMAGES_DIR.mkdir(parents=True, exist_ok=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def extract_faces_from_video(video_url: str, max_frames: int = 10, target_size: int = 256) -> List[Image.Image]:
    """Download short video to temp file and extract clean face crops."""
    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
        tmp_path = tmp.name

    try:
        urllib.request.urlretrieve(video_url, tmp_path)
        cap = cv2.VideoCapture(tmp_path)
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if total_frames <= 0:
            return []

        cascade_path = os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml")
        face_cascade = cv2.CascadeClassifier(cascade_path)

        step = max(1, total_frames // (max_frames * 2))
        extracted = []

        for f_idx in range(0, total_frames, step):
            cap.set(cv2.CAP_PROP_POS_FRAMES, f_idx)
            ret, frame = cap.read()
            if not ret or frame is None:
                continue

            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            faces = face_cascade.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=5, minSize=(90, 90))

            if len(faces) > 0:
                faces = sorted(faces, key=lambda f: f[2] * f[3], reverse=True)
                x, y, w, h = faces[0]

                pad_w = int(w * 0.25)
                pad_h = int(h * 0.25)
                h_img, w_img = frame.shape[:2]

                x1 = max(0, x - pad_w)
                y1 = max(0, y - pad_h)
                x2 = min(w_img, x + w + pad_w)
                y2 = min(h_img, y + h + pad_h)

                crop = frame[y1:y2, x1:x2]
                crop_rgb = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)
                crop_pil = Image.fromarray(crop_rgb).resize((target_size, target_size), Image.LANCZOS)
                extracted.append(crop_pil)

                if len(extracted) >= max_frames:
                    break

        cap.release()
        return extracted
    except Exception as e:
        print(f"Error processing video {video_url}: {e}")
        return []
    finally:
        if os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except Exception:
                pass


def main():
    print("=" * 70, flush=True)
    print("ACQUIRING & PREPARING USE CASE 3 FACE MANIPULATION BENCHMARK (1,400 IMAGES)", flush=True)
    print("=" * 70, flush=True)

    records: List[Dict[str, Any]] = []
    fs = fsspec.filesystem("https")

    # -------------------------------------------------------------
    # 1. Authentic faces from IMDB-WIKI (300 images)
    # -------------------------------------------------------------
    print("\n[Phase 1] Extracting 300 Authentic Portraits from IMDB-WIKI...", flush=True)
    wiki_url = "https://huggingface.co/datasets/34data/v15-human-img-deepfakeface-wiki/resolve/main/data.parquet"
    with fs.open(wiki_url) as f:
        pf = pq.ParquetFile(f)
        # Read row group 0 (200 rows) + row group 1 (first 100 rows)
        rg0 = pf.read_row_group(0)
        rg1 = pf.read_row_group(1)
        
        all_imgs = rg0["image"].to_pylist() + rg1["image"].to_pylist()[:100]
        all_fns = rg0["filename"].to_pylist() + rg1["filename"].to_pylist()[:100]

        for i, (img_raw, orig_fn) in enumerate(zip(all_imgs, all_fns)):
            raw_bytes = img_raw["bytes"] if isinstance(img_raw, dict) else img_raw
            im = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
            fn = f"auth_wiki_{i:04d}_{Path(orig_fn).stem}.jpg"
            out_path = IMAGES_DIR / fn
            im.save(out_path, quality=95)

            records.append({
                "filename": fn,
                "label": 0,
                "label_name": "authentic",
                "manipulation_type": "none",
                "manipulation_method": "pristine_camera",
                "source_dataset": "IMDB-WIKI",
                "paired_original": fn,
                "width": im.width,
                "height": im.height,
                "sha256": sha256_file(out_path),
            })
            if (i + 1) % 100 == 0:
                print(f"  Saved {i + 1}/300 authentic IMDB-WIKI images", flush=True)

    # -------------------------------------------------------------
    # 2. Facial Attribute Editing: Stable Diffusion Inpainting (200 images)
    #    (These are paired with the first 200 IMDB-WIKI images!)
    # -------------------------------------------------------------
    print("\n[Phase 2] Extracting 200 Facial Attribute Edits from SD Inpainting...", flush=True)
    inpaint_url = "https://huggingface.co/datasets/34data/v15-human-img-deepfakeface-inpainting/resolve/main/data.parquet"
    with fs.open(inpaint_url) as f:
        pf = pq.ParquetFile(f)
        rg0 = pf.read_row_group(0)
        all_imgs = rg0["image"].to_pylist()
        all_fns = rg0["filename"].to_pylist()

        for i, (img_raw, orig_fn) in enumerate(zip(all_imgs, all_fns)):
            raw_bytes = img_raw["bytes"] if isinstance(img_raw, dict) else img_raw
            im = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
            fn = f"attr_inpaint_{i:04d}_{Path(orig_fn).stem}.jpg"
            out_path = IMAGES_DIR / fn
            im.save(out_path, quality=95)

            paired_orig = f"auth_wiki_{i:04d}_{Path(orig_fn).stem}.jpg"
            records.append({
                "filename": fn,
                "label": 1,
                "label_name": "manipulated",
                "manipulation_type": "attribute_editing",
                "manipulation_method": "sd_inpainting",
                "source_dataset": "DeepFakeFace",
                "paired_original": paired_orig,
                "width": im.width,
                "height": im.height,
                "sha256": sha256_file(out_path),
            })
            if (i + 1) % 50 == 0:
                print(f"  Saved {i + 1}/200 Inpainting attribute edits", flush=True)

    # -------------------------------------------------------------
    # 3. Synthesized Faces: Stable Diffusion Text2Img (150 images)
    # -------------------------------------------------------------
    print("\n[Phase 3] Extracting 150 Synthesized Faces from SD Text2Img...", flush=True)
    t2i_url = "https://huggingface.co/datasets/34data/v15-human-img-deepfakeface-text2img/resolve/main/data.parquet"
    with fs.open(t2i_url) as f:
        pf = pq.ParquetFile(f)
        rg0 = pf.read_row_group(0)
        all_imgs = rg0["image"].to_pylist()[:150]
        all_fns = rg0["filename"].to_pylist()[:150]

        for i, (img_raw, orig_fn) in enumerate(zip(all_imgs, all_fns)):
            raw_bytes = img_raw["bytes"] if isinstance(img_raw, dict) else img_raw
            im = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
            fn = f"synth_t2i_{i:04d}_{Path(orig_fn).stem}.jpg"
            out_path = IMAGES_DIR / fn
            im.save(out_path, quality=95)

            records.append({
                "filename": fn,
                "label": 1,
                "label_name": "manipulated",
                "manipulation_type": "face_synthesis",
                "manipulation_method": "sd_text2img",
                "source_dataset": "DeepFakeFace",
                "paired_original": "none (fully synthesized)",
                "width": im.width,
                "height": im.height,
                "sha256": sha256_file(out_path),
            })
            if (i + 1) % 50 == 0:
                print(f"  Saved {i + 1}/150 synthesized faces", flush=True)

    # -------------------------------------------------------------
    # 4. Face Swap from kenjon/deep-fake-face-swap (150 images)
    # -------------------------------------------------------------
    print("\n[Phase 4] Extracting 150 Face Swap Images from DeepFakeFaceSwap...", flush=True)
    swap_url = "https://huggingface.co/datasets/kenjon/deep-fake-face-swap/resolve/main/data/test-00000-of-00001.parquet"
    with fs.open(swap_url) as f:
        pf = pq.ParquetFile(f)
        rg0 = pf.read_row_group(0)
        all_imgs = rg0["image"].to_pylist()[:150]
        all_fns = rg0["filename"].to_pylist()[:150]

        for i, (img_raw, orig_fn) in enumerate(zip(all_imgs, all_fns)):
            raw_bytes = img_raw["bytes"] if isinstance(img_raw, dict) else img_raw
            im = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
            fn = f"swap_dffs_{i:04d}_{Path(orig_fn).stem}.jpg"
            out_path = IMAGES_DIR / fn
            im.save(out_path, quality=95)

            records.append({
                "filename": fn,
                "label": 1,
                "label_name": "manipulated",
                "manipulation_type": "face_swap",
                "manipulation_method": "face_swap_in_wild",
                "source_dataset": "DeepFakeFaceSwap",
                "paired_original": "none",
                "width": im.width,
                "height": im.height,
                "sha256": sha256_file(out_path),
            })
            if (i + 1) % 50 == 0:
                print(f"  Saved {i + 1}/150 face swap images", flush=True)

    # -------------------------------------------------------------
    # 5. FaceForensics++ c23 Frame Extractions (600 images)
    #    - 200 authentic from original/
    #    - 150 expression reenactment from Face2Face/
    #    - 50 neural rendering from NeuralTextures/
    #    - 100 face swap from FaceSwap/
    #    - 100 face swap from Deepfakes/
    # -------------------------------------------------------------
    print("\n[Phase 5] Extracting 600 FaceForensics++ c23 Video Frame Face Crops...", flush=True)
    ff_base = "https://huggingface.co/datasets/gonnerthetooner/FaceForensics/resolve/main/faceforensics_c23/FaceForensics%2B%2B_C23"

    ff_categories = [
        # (category_name, subfolder, target_count, manip_type, manip_method, label)
        ("FaceForensics++ Original", "original", 200, "none", "pristine_camera", 0),
        ("FaceForensics++ Face2Face", "Face2Face", 150, "expression_reenactment", "face2face", 1),
        ("FaceForensics++ NeuralTextures", "NeuralTextures", 50, "expression_reenactment", "neuraltextures", 1),
        ("FaceForensics++ FaceSwap", "FaceSwap", 100, "face_swap", "faceswap", 1),
        ("FaceForensics++ Deepfakes", "Deepfakes", 100, "face_swap", "deepfakes", 1),
    ]

    video_ids = [
        "000_003", "001_870", "002_006", "003_000", "004_982",
        "005_010", "006_002", "007_017", "008_012", "009_023",
        "010_005", "011_015", "012_008", "013_019", "014_021",
        "015_011", "016_025", "017_007", "018_022", "019_013",
        "020_026", "021_014", "022_018", "023_009", "024_027",
        "025_030", "026_031", "027_032", "028_033", "029_034",
    ]

    for cat_name, subfolder, target_count, manip_type, manip_method, label in ff_categories:
        print(f"\nExtracting {target_count} face crops for {cat_name} ({subfolder})...", flush=True)
        cat_extracted = 0
        v_idx = 0

        while cat_extracted < target_count and v_idx < len(video_ids):
            vid = video_ids[v_idx]
            v_idx += 1
            if subfolder == "original":
                vid_file = f"{vid.split('_')[0]}.mp4"
            else:
                vid_file = f"{vid}.mp4"

            url = f"{ff_base}/{subfolder}/{vid_file}"
            needed = target_count - cat_extracted
            frames_to_pull = min(12, needed)

            crops = extract_faces_from_video(url, max_frames=frames_to_pull, target_size=256)
            for c_i, crop in enumerate(crops):
                fn = f"ffpp_{subfolder}_{cat_extracted:04d}_{Path(vid_file).stem}_f{c_i}.jpg"
                out_path = IMAGES_DIR / fn
                crop.save(out_path, quality=95)

                records.append({
                    "filename": fn,
                    "label": label,
                    "label_name": "authentic" if label == 0 else "manipulated",
                    "manipulation_type": manip_type,
                    "manipulation_method": manip_method,
                    "source_dataset": "FaceForensics++_C23",
                    "paired_original": f"ffpp_original_{vid.split('_')[0]}" if label == 1 else fn,
                    "width": crop.width,
                    "height": crop.height,
                    "sha256": sha256_file(out_path),
                })
                cat_extracted += 1
                if cat_extracted >= target_count:
                    break

            print(f"  [{subfolder}] Extracted {len(crops)} crops from {vid_file} (Progress: {cat_extracted}/{target_count})", flush=True)

    # -------------------------------------------------------------
    # 6. Save metadata.csv
    # -------------------------------------------------------------
    print(f"\nWriting dataset metadata to {METADATA_FILE}...", flush=True)
    fieldnames = [
        "filename", "label", "label_name", "manipulation_type",
        "manipulation_method", "source_dataset", "paired_original",
        "width", "height", "sha256"
    ]
    with open(METADATA_FILE, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(records)

    total_images = len(records)
    auth_count = sum(1 for r in records if r["label"] == 0)
    manip_count = sum(1 for r in records if r["label"] == 1)

    print("=" * 70, flush=True)
    print("USE CASE 3 DATASET PREPARATION COMPLETE!", flush=True)
    print(f"Total Images: {total_images}", flush=True)
    print(f"Authentic Faces: {auth_count} ({(auth_count/total_images)*100:.1f}%)", flush=True)
    print(f"Manipulated Faces: {manip_count} ({(manip_count/total_images)*100:.1f}%)", flush=True)

    type_counts = {}
    for r in records:
        t = r["manipulation_type"]
        type_counts[t] = type_counts.get(t, 0) + 1
    print("\nBreakdown by Manipulation Type:", flush=True)
    for t, c in type_counts.items():
        print(f"  - {t}: {c} ({(c/total_images)*100:.1f}%)", flush=True)

    method_counts = {}
    for r in records:
        m = r["manipulation_method"]
        method_counts[m] = method_counts.get(m, 0) + 1
    print("\nBreakdown by Manipulation Method:", flush=True)
    for m, c in method_counts.items():
        print(f"  - {m}: {c}", flush=True)


if __name__ == "__main__":
    main()
