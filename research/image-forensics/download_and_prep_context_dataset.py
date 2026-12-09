"""Acquire and prepare the multimodal dataset for Use Case 4: Image-Context and Event-Claim Verification.
Dataset source: NewsCLIPpings (Luo et al., EMNLP 2021) official test split.
Evaluates image-context verification: distinguishing authentic image-caption pairings
from out-of-context manipulations across 4 distinct alteration categories:
1. Authentic / Truthful image-caption pairs (600 samples)
2. Person / Entity swap (150 samples via SBERT text-text matching)
3. Location / Scene swap (150 samples via Places365 ResNet-50 matching)
4. Semantic text-image mismatch (150 samples via CLIP text-image cross-modal retrieval)
5. Semantic text-text mismatch (150 samples via CLIP text-text retrieval)
Total: 1,200 multimodal evaluation pairs.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import random
import time
import urllib.request
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List

from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
DATASET_DIR = REPO_ROOT / "datasets" / "context_verification"
IMAGES_DIR = DATASET_DIR / "images"
ARTICLES_DIR = DATASET_DIR / "articles"
METADATA_FILE = DATASET_DIR / "metadata.csv"

DATASET_DIR.mkdir(parents=True, exist_ok=True)
IMAGES_DIR.mkdir(parents=True, exist_ok=True)
ARTICLES_DIR.mkdir(parents=True, exist_ok=True)

ZIP_URL = "https://huggingface.co/datasets/twelcone/NewsCLIPping/resolve/main/test_dataset.zip"
ANNOTATIONS_URL = "https://huggingface.co/g-luo/news-clippings/resolve/main/data/merged_balanced/test.json"

RANDOM_SEED = 42
TARGET_AUTHENTIC = 600
TARGET_PER_MANIP = 150  # 4 * 150 = 600 manipulated pairs -> total 1,200


class RemoteZip(io.RawIOBase):
    """File-like reader supporting seek/read over HTTP Range requests."""

    def __init__(self, url: str, size: int):
        self.url = url
        self.size = size
        self.pos = 0

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        if whence == io.SEEK_SET:
            self.pos = offset
        elif whence == io.SEEK_CUR:
            self.pos += offset
        elif whence == io.SEEK_END:
            self.pos = self.size + offset
        return self.pos

    def tell(self) -> int:
        return self.pos

    def read(self, n: int = -1) -> bytes:
        if n < 0 or self.pos + n > self.size:
            n = self.size - self.pos
        if n <= 0:
            return b""
        req = urllib.request.Request(
            self.url,
            headers={"User-Agent": "Mozilla/5.0", "Range": f"bytes={self.pos}-{self.pos + n - 1}"},
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = resp.read()
        self.pos += len(data)
        return data


def sha256_bytes(data: bytes) -> str:
    h = hashlib.sha256()
    h.update(data)
    return h.hexdigest()


def download_zip_member(url: str, info: zipfile.ZipInfo) -> bytes:
    """Download and decompress a specific member from a remote ZIP file in a single HTTP range request."""
    # Local header is 30 bytes + filename_len + extra_len
    # We fetch a buffer covering the header and compressed payload
    range_end = info.header_offset + 30 + len(info.filename.encode("utf-8")) + 120 + info.compress_size
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "Mozilla/5.0", "Range": f"bytes={info.header_offset}-{range_end}"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read()

    extra_len = int.from_bytes(raw[28:30], "little")
    data_offset = 30 + len(info.filename.encode("utf-8")) + extra_len
    comp_data = raw[data_offset : data_offset + info.compress_size]

    if info.compress_type == zipfile.ZIP_DEFLATED:
        decomp = zlib.decompress(comp_data, -15)
    else:
        decomp = comp_data

    if len(decomp) != info.file_size:
        raise ValueError(f"Decompressed size mismatch for {info.filename}: got {len(decomp)}, expected {info.file_size}")
    return decomp


def main():
    print("=" * 80)
    print("USE CASE 4: IMAGE-CONTEXT & EVENT-CLAIM VERIFICATION DATASET ACQUISITION")
    print("Source: NewsCLIPpings (Luo et al., EMNLP 2021) Merged Balanced Test Split")
    print("=" * 80)

    # 1. Fetch annotations
    print(f"\n1. Fetching official test annotations from {ANNOTATIONS_URL}...")
    req = urllib.request.Request(ANNOTATIONS_URL, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        annos_data = json.loads(resp.read().decode("utf-8"))

    source_datasets = annos_data["source_datasets"]
    annotations = annos_data["annotations"]
    print(f"Loaded {len(annotations)} candidate annotations.")
    print("Source datasets mapping:", source_datasets)

    # 2. Open remote zip index
    print(f"\n2. Connecting to remote test dataset archive: {ZIP_URL}...")
    req_head = urllib.request.Request(ZIP_URL, method="HEAD", headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req_head, timeout=30) as resp:
        total_size = int(resp.headers["Content-Length"])
    print(f"Archive total size: {total_size / (1024 * 1024):.1f} MB")

    rz = RemoteZip(ZIP_URL, total_size)
    zf = zipfile.ZipFile(rz)
    namelist_set = set(zf.namelist())
    print(f"Central directory parsed: {len(namelist_set)} entries found in archive.")

    # 3. Read visual_news_test.json
    print("\n3. Loading VisualNews test catalog (visual_news_test.json)...")
    with zf.open("test_dataset/visual_news_test.json") as f:
        vn_test = json.load(f)
    print(f"Loaded metadata for {len(vn_test)} VisualNews entries.")

    # 4. Stratified sampling
    print("\n4. Filtering and stratified sampling across manipulation categories...")
    # Group annotations by category
    # Categories:
    # 'authentic': falsified == False
    # 'person_swap': source_dataset == 3, falsified == True
    # 'scene_swap': source_dataset == 2, falsified == True
    # 'semantics_text_image': source_dataset == 0, falsified == True
    # 'semantics_text_text': source_dataset == 1, falsified == True

    def is_valid_anno(a: dict) -> bool:
        cap_id = str(a["id"])
        img_id = str(a["image_id"])
        if cap_id not in vn_test or img_id not in vn_test:
            return False
        img_path = "test_dataset/" + vn_test[img_id]["image_path"]
        art_path = "test_dataset/" + vn_test[cap_id]["article_path"]
        return img_path in namelist_set and art_path in namelist_set

    valid_annos = [a for a in annotations if is_valid_anno(a)]
    print(f"Total fully valid annotations with images and articles: {len(valid_annos)}")

    auth_pool = [a for a in valid_annos if not a["falsified"]]
    person_pool = [a for a in valid_annos if a["falsified"] and str(a["source_dataset"]) == "3"]
    scene_pool = [a for a in valid_annos if a["falsified"] and str(a["source_dataset"]) == "2"]
    sem_ti_pool = [a for a in valid_annos if a["falsified"] and str(a["source_dataset"]) == "0"]
    sem_tt_pool = [a for a in valid_annos if a["falsified"] and str(a["source_dataset"]) == "1"]

    print(f"  Pool sizes: Authentic={len(auth_pool)}, PersonSwap={len(person_pool)}, SceneSwap={len(scene_pool)}, SemTI={len(sem_ti_pool)}, SemTT={len(sem_tt_pool)}")

    rng = random.Random(RANDOM_SEED)
    selected_auth = rng.sample(auth_pool, TARGET_AUTHENTIC)
    selected_person = rng.sample(person_pool, TARGET_PER_MANIP)
    selected_scene = rng.sample(scene_pool, TARGET_PER_MANIP)
    selected_sem_ti = rng.sample(sem_ti_pool, TARGET_PER_MANIP)
    selected_sem_tt = rng.sample(sem_tt_pool, TARGET_PER_MANIP)

    # Tag samples
    tagged_samples: List[Dict[str, Any]] = []
    for a in selected_auth:
        tagged_samples.append({"anno": a, "swap_category": "authentic", "label": 0})
    for a in selected_person:
        tagged_samples.append({"anno": a, "swap_category": "person_swap", "label": 1})
    for a in selected_scene:
        tagged_samples.append({"anno": a, "swap_category": "scene_swap", "label": 1})
    for a in selected_sem_ti:
        tagged_samples.append({"anno": a, "swap_category": "semantics_text_image", "label": 1})
    for a in selected_sem_tt:
        tagged_samples.append({"anno": a, "swap_category": "semantics_text_text", "label": 1})

    rng.shuffle(tagged_samples)
    print(f"\nTotal selected samples: {len(tagged_samples)}")

    # 5. Collect unique image and article paths
    unique_images: Dict[str, str] = {}  # zip_path -> filename
    unique_articles: Dict[str, str] = {}  # zip_path -> filename

    for item in tagged_samples:
        a = item["anno"]
        cap_id = str(a["id"])
        img_id = str(a["image_id"])

        img_zip_path = "test_dataset/" + vn_test[img_id]["image_path"]
        art_zip_path = "test_dataset/" + vn_test[cap_id]["article_path"]

        img_filename = f"img_{img_id}.jpg"
        art_filename = f"article_{cap_id}.txt"

        unique_images[img_zip_path] = img_filename
        unique_articles[art_zip_path] = art_filename

    print(f"Unique images to acquire: {len(unique_images)}")
    print(f"Unique articles to acquire: {len(unique_articles)}")

    # 6. Concurrently download unique images
    print("\n5. Downloading unique images via high-speed range extraction...")
    img_infos = [(zf.getinfo(zp), fn) for zp, fn in unique_images.items() if not (IMAGES_DIR / fn).exists()]
    print(f"  {len(img_infos)} images need download ({len(unique_images) - len(img_infos)} already cached).")

    image_hashes: Dict[str, str] = {}
    image_sizes: Dict[str, tuple[int, int]] = {}

    def fetch_image_job(item: tuple[zipfile.ZipInfo, str]) -> tuple[str, bool, str]:
        info, fn = item
        out_path = IMAGES_DIR / fn
        try:
            data = download_zip_member(ZIP_URL, info)
            with open(out_path, "wb") as f_out:
                f_out.write(data)
            return fn, True, ""
        except Exception as e:
            return fn, False, str(e)

    start_img = time.time()
    if img_infos:
        with ThreadPoolExecutor(max_workers=20) as executor:
            img_results = list(executor.map(fetch_image_job, img_infos))
        failed_imgs = [fn for fn, ok, err in img_results if not ok]
        if failed_imgs:
            print(f"Warning: {len(failed_imgs)} images failed to download: {failed_imgs[:5]}")
        else:
            print(f"  Successfully downloaded {len(img_infos)} images in {time.time() - start_img:.2f}s!")

    # 7. Concurrently download unique articles
    print("\n6. Downloading unique articles...")
    art_infos = [(zf.getinfo(zp), fn) for zp, fn in unique_articles.items() if not (ARTICLES_DIR / fn).exists()]
    print(f"  {len(art_infos)} articles need download ({len(unique_articles) - len(art_infos)} already cached).")

    def fetch_article_job(item: tuple[zipfile.ZipInfo, str]) -> tuple[str, bool, str]:
        info, fn = item
        out_path = ARTICLES_DIR / fn
        try:
            data = download_zip_member(ZIP_URL, info)
            with open(out_path, "wb") as f_out:
                f_out.write(data)
            return fn, True, ""
        except Exception as e:
            return fn, False, str(e)

    start_art = time.time()
    if art_infos:
        with ThreadPoolExecutor(max_workers=20) as executor:
            art_results = list(executor.map(fetch_article_job, art_infos))
        failed_arts = [fn for fn, ok, err in art_results if not ok]
        if failed_arts:
            print(f"Warning: {len(failed_arts)} articles failed to download: {failed_arts[:5]}")
        else:
            print(f"  Successfully downloaded {len(art_infos)} articles in {time.time() - start_art:.2f}s!")

    # 8. Validate all downloaded images and precompute hashes & dimensions
    print("\n7. Validating all images with PIL and computing SHA-256 hashes...")
    for fn in unique_images.values():
        img_path = IMAGES_DIR / fn
        if not img_path.exists():
            continue
        with open(img_path, "rb") as f:
            content = f.read()
        image_hashes[fn] = sha256_bytes(content)
        with Image.open(io.BytesIO(content)) as im:
            image_sizes[fn] = im.size

    print(f"Validated {len(image_hashes)} images.")

    # 9. Build records for metadata.csv
    print("\n8. Compiling dataset metadata records...")
    records = []
    for idx, item in enumerate(tagged_samples):
        sample_id = f"cv_{idx + 1:04d}"
        a = item["anno"]
        swap_cat = item["swap_category"]
        label = item["label"]

        cap_id = str(a["id"])
        img_id = str(a["image_id"])

        img_fn = unique_images["test_dataset/" + vn_test[img_id]["image_path"]]
        art_fn = unique_articles["test_dataset/" + vn_test[cap_id]["article_path"]]

        caption_text = vn_test[cap_id]["caption"].strip()
        source_outlet = vn_test[cap_id].get("source", "unknown")
        topic = vn_test[cap_id].get("topic", "general")
        sim_score = float(a.get("similarity_score", 1.0))

        w, h = image_sizes.get(img_fn, (0, 0))
        img_sha = image_hashes.get(img_fn, "")

        records.append({
            "sample_id": sample_id,
            "filename": img_fn,
            "image_path": f"images/{img_fn}",
            "caption": caption_text,
            "label": label,
            "label_name": "authentic" if label == 0 else "miscaptioned",
            "claim_type": "truthful" if label == 0 else "out_of_context",
            "swap_category": swap_cat,
            "original_caption_id": cap_id,
            "original_image_id": img_id,
            "source_outlet": source_outlet,
            "topic": topic,
            "similarity_score": round(sim_score, 4),
            "article_file": art_fn,
            "article_path": f"articles/{art_fn}",
            "width": w,
            "height": h,
            "sha256": img_sha,
        })

    fieldnames = [
        "sample_id", "filename", "image_path", "caption", "label",
        "label_name", "claim_type", "swap_category", "original_caption_id",
        "original_image_id", "source_outlet", "topic", "similarity_score",
        "article_file", "article_path", "width", "height", "sha256"
    ]

    with open(METADATA_FILE, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(records)

    print(f"\nSaved metadata to {METADATA_FILE}")
    print("=" * 80)
    print("USE CASE 4 DATASET PREPARATION SUMMARY:")
    print(f"Total Multimodal Samples: {len(records)}")
    print(f"Authentic / Truthful: {sum(1 for r in records if r['label'] == 0)} (50.0%)")
    print(f"Miscaptioned / Out-of-Context: {sum(1 for r in records if r['label'] == 1)} (50.0%)")
    print("\nBreakdown by Swap Category:")
    swap_counts = {}
    for r in records:
        cat = r["swap_category"]
        swap_counts[cat] = swap_counts.get(cat, 0) + 1
    for cat, count in swap_counts.items():
        print(f"  - {cat}: {count} ({count/len(records)*100:.1f}%)")
    print(f"\nUnique Images: {len(unique_images)} in {IMAGES_DIR}")
    print(f"Unique Articles: {len(unique_articles)} in {ARTICLES_DIR}")
    print("=" * 80)


if __name__ == "__main__":
    main()
