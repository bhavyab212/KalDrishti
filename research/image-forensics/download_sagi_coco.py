import os
import re
import io
import hashlib
import urllib.request
import tarfile
import pandas as pd
from pathlib import Path
from PIL import Image

TARGET_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\datasets\partial_ai_edit")
IMAGES_DIR = TARGET_DIR / "images"
MASKS_DIR = TARGET_DIR / "masks"
ORIGINALS_DIR = TARGET_DIR / "source_originals"

IMAGES_DIR.mkdir(parents=True, exist_ok=True)
MASKS_DIR.mkdir(parents=True, exist_ok=True)
ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)

URL = "https://artifacts.mever.iti.gr/MediaEval2025/taskb_val.tar"
START_OFFSET = 16520107520

print("Connecting to stream at offset", START_OFFSET)
req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0", "Range": f"bytes={START_OFFSET}-"})
resp = urllib.request.urlopen(req)
tar = tarfile.open(fileobj=resp, mode="r|")

# Targets per manipulation method
METHOD_CAPS = {
    "brushnet": 70,
    "controlnet": 70,
    "hdpainter": 70,
    "inpaintanything": 70,
    "mixed": 70,
    "powerpaint": 75,
    "removeanything": 75,
}
AUTHENTIC_CAP = 500

method_counts = {m: 0 for m in METHOD_CAPS}
authentic_count = 0

records = []
pending_masks = {} # filename -> bytes

# We will stream through the tar
# For manipulated:
# If it's an image and method count < cap, save image, look for mask.
# If it's a mask, save it.
# If it's in original/ and authentic_count < AUTHENTIC_CAP, save authentic image.

print("Starting streaming extraction...")
for member in tar:
    name = member.name.replace("\\", "/")
    parts = name.split("/")
    
    # Check if original
    if "sagid/val/coco/original/" in name and (name.endswith(".jpg") or name.endswith(".png")):
        if authentic_count < AUTHENTIC_CAP:
            fname = parts[-1]
            data = tar.extractfile(member).read()
            out_img = IMAGES_DIR / f"authentic_{fname}"
            out_img.write_bytes(data)
            sha = hashlib.sha256(data).hexdigest()
            records.append({
                "image_id": f"authentic_{fname}",
                "label": 0,
                "label_name": "authentic",
                "manipulation_method": "none",
                "generator": "none",
                "blending": "none",
                "source_image_id": fname,
                "has_mask": 0,
                "mask_filename": "none",
                "sha256": sha,
                "size_bytes": len(data),
            })
            authentic_count += 1
            if authentic_count % 100 == 0:
                print(f"Extracted {authentic_count} authentic images...")
        continue

    # Check if manipulated image
    if "/image/" in name and (name.endswith(".jpg") or name.endswith(".png")):
        # e.g. sagid/val/coco/brushnet/image/coco_000000348012_brushnet_sd1-5_1_None.jpg
        method = parts[3]
        if method in METHOD_CAPS and method_counts[method] < METHOD_CAPS[method]:
            fname = parts[-1]
            data = tar.extractfile(member).read()
            out_img = IMAGES_DIR / fname
            out_img.write_bytes(data)
            sha = hashlib.sha256(data).hexdigest()
            
            # Parse attributes from filename:
            # e.g. coco_000000348012_brushnet_sd1-5_1_None.jpg
            stem = Path(fname).stem
            subparts = stem.split("_")
            source_id = subparts[1] if len(subparts) > 1 else "unknown"
            gen = subparts[3] if len(subparts) > 3 else "unknown"
            blend = subparts[-1] if len(subparts) > 4 else "unknown"
            
            records.append({
                "image_id": fname,
                "label": 1,
                "label_name": "manipulated",
                "manipulation_method": method,
                "generator": gen,
                "blending": blend,
                "source_image_id": f"{source_id}.jpg",
                "has_mask": 1,
                "mask_filename": f"{stem}_mask.png",
                "sha256": sha,
                "size_bytes": len(data),
            })
            method_counts[method] += 1
        continue

    # Check if mask
    if "/mask/" in name and name.endswith(".png"):
        fname = parts[-1]
        data = tar.extractfile(member).read()
        out_mask = MASKS_DIR / fname
        out_mask.write_bytes(data)
        continue

    # Stop if we hit all targets
    total_manip = sum(method_counts.values())
    if total_manip >= 500 and authentic_count >= 500:
        print("Reached all target quotas!")
        break

print(f"Done streaming! Manipulated images: {sum(method_counts.values())}, Authentic: {authentic_count}")
for m, c in method_counts.items():
    print(f"  {m}: {c}")

df = pd.DataFrame(records)
# Check which masks exist
existing_masks = set(os.listdir(MASKS_DIR))
df["mask_exists"] = df["mask_filename"].apply(lambda m: m in existing_masks if m != "none" else True)
print(f"Total records: {len(df)}. Mask check:")
print(df["mask_exists"].value_counts())

csv_path = TARGET_DIR / "metadata.csv"
df.to_csv(csv_path, index=False)
print(f"Saved metadata to {csv_path}")
