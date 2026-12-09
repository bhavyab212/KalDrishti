import os
import time
import urllib.request
import hashlib
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import pandas as pd
from PIL import Image

TARGET_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\datasets\partial_ai_edit")
IMAGES_DIR = TARGET_DIR / "images"
MASKS_DIR = TARGET_DIR / "masks"
ORIGINALS_DIR = TARGET_DIR / "source_originals"
ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)

meta_path = TARGET_DIR / "metadata.csv"
df = pd.read_csv(meta_path, keep_default_na=False)

manip_rows = df[df["label"] == 1]
print(f"Total manipulated images: {len(manip_rows)}")

def fetch_image(source_id):
    dest = ORIGINALS_DIR / source_id
    if dest.exists() and dest.stat().st_size > 1000:
        return source_id, True, "exists"
    url = f"http://images.cocodataset.org/val2017/{source_id}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = resp.read()
        dest.write_bytes(data)
        return source_id, True, "downloaded"
    except Exception as e:
        return source_id, False, str(e)

source_ids = list(manip_rows["source_image_id"].unique())
print(f"Fetching {len(source_ids)} source originals in parallel...")

t0 = time.time()
success = 0
failed = 0
with ThreadPoolExecutor(max_workers=16) as pool:
    futures = [pool.submit(fetch_image, sid) for sid in source_ids]
    for idx, fut in enumerate(as_completed(futures), 1):
        sid, ok, msg = fut.result()
        if ok:
            success += 1
        else:
            failed += 1
            print(f"Failed {sid}: {msg}")
        if idx % 100 == 0 or idx == len(source_ids):
            print(f"  Processed {idx}/{len(source_ids)} ({success} ok, {failed} failed)...")

print(f"Completed in {time.time()-t0:.1f}s. Success: {success}, Failed: {failed}")

# Verify all source originals
print("\nVerifying source originals on disk...")
existing = list(ORIGINALS_DIR.glob("*.jpg"))
print(f"Total source originals in {ORIGINALS_DIR}: {len(existing)}")

# Check dimension matching
dim_mismatches = 0
for idx, row in manip_rows.iterrows():
    orig_path = ORIGINALS_DIR / str(row["source_image_id"])
    if not orig_path.exists():
        print(f"Missing source original: {orig_path}")
        continue
    with Image.open(orig_path) as im:
        ow, oh = im.size
    if ow != row["width"] or oh != row["height"]:
        dim_mismatches += 1
        print(f"Dim mismatch for {row['image_id']}: original {ow}x{oh} vs manip {row['width']}x{row['height']}")

print(f"Dimension mismatches: {dim_mismatches} (0 expected)")
