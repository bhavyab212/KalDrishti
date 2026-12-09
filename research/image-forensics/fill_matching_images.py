import os
import urllib.request
import tarfile
import hashlib
from pathlib import Path

TARGET_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\datasets\partial_ai_edit")
IMAGES_DIR = TARGET_DIR / "images"
MASKS_DIR = TARGET_DIR / "masks"

# Delete the 70 brushnet images from IMAGES_DIR since they don't have matching masks
deleted = 0
for f in os.listdir(IMAGES_DIR):
    if "brushnet" in f:
        (IMAGES_DIR / f).unlink()
        deleted += 1
print(f"Removed {deleted} brushnet images without masks.")

# Masks already on disk:
existing_masks = set(os.listdir(MASKS_DIR))
# The corresponding image names:
# e.g. coco_..._mask.png -> coco_....jpg
wanted_stems = {}
for m in existing_masks:
    if m.endswith("_mask.png"):
        stem = m[:-9] # remove _mask.png
        wanted_stems[stem] = m

print(f"We have {len(wanted_stems)} mask stems available.")

# How many manipulated images do we currently have?
current_manip = [f for f in os.listdir(IMAGES_DIR) if not f.startswith("authentic_")]
print(f"Current manipulated images with masks: {len(current_manip)}")
needed = 500 - len(current_manip)
print(f"Need to download {needed} more manipulated images.")

URL = "https://artifacts.mever.iti.gr/MediaEval2025/taskb_val.tar"
START_OFFSET = 16520107520

req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0", "Range": f"bytes={START_OFFSET}-"})
resp = urllib.request.urlopen(req)
tar = tarfile.open(fileobj=resp, mode="r|")

downloaded = 0
for member in tar:
    name = member.name.replace("\\", "/")
    if "/image/" in name and (name.endswith(".jpg") or name.endswith(".png")):
        fname = name.split("/")[-1]
        stem = Path(fname).stem
        if stem in wanted_stems and not (IMAGES_DIR / fname).exists():
            data = tar.extractfile(member).read()
            (IMAGES_DIR / fname).write_bytes(data)
            downloaded += 1
            if downloaded >= needed:
                break

print(f"Downloaded {downloaded} matching images!")
print(f"Total manipulated images now: {len([f for f in os.listdir(IMAGES_DIR) if not f.startswith('authentic_')])}")
print(f"Total authentic images now: {len([f for f in os.listdir(IMAGES_DIR) if f.startswith('authentic_')])}")
