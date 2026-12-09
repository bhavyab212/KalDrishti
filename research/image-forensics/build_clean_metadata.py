import os
import hashlib
import pandas as pd
from pathlib import Path
from PIL import Image

TARGET_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\datasets\partial_ai_edit")
IMAGES_DIR = TARGET_DIR / "images"
MASKS_DIR = TARGET_DIR / "masks"

image_files = sorted(os.listdir(IMAGES_DIR))
records = []

for fname in image_files:
    img_path = IMAGES_DIR / fname
    data = img_path.read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    with Image.open(img_path) as im:
        w, h = im.size
        format_name = im.format

    if fname.startswith("authentic_"):
        orig_name = fname[len("authentic_"):]
        records.append({
            "image_id": fname,
            "label": 0,
            "label_name": "authentic",
            "manipulation_method": "none",
            "generator": "none",
            "blending": "none",
            "source_image_id": orig_name,
            "has_mask": 0,
            "mask_filename": "none",
            "mask_exists": True,
            "width": w,
            "height": h,
            "format": format_name,
            "sha256": sha,
            "size_bytes": len(data),
        })
    else:
        stem = Path(fname).stem
        mask_name = f"{stem}_mask.png"
        mask_path = MASKS_DIR / mask_name
        mask_exists = mask_path.exists()
        
        # Check mask properties if it exists
        mask_coverage = 0.0
        if mask_exists:
            with Image.open(mask_path) as mim:
                mw, mh = mim.size
                if mw != w or mh != h:
                    print(f"Warning: dimension mismatch for {fname}: image {w}x{h} vs mask {mw}x{mh}")
            # Calculate mask tamper percentage
            import numpy as np
            mask_arr = np.array(Image.open(mask_path).convert("L"))
            mask_coverage = float((mask_arr > 127).sum() / (w * h))

        # Parse filename attributes
        # e.g. coco_000000127394_controlnet_realisticvision_1_Blended.jpg
        parts = stem.split("_")
        source_id = parts[1] if len(parts) > 1 else "unknown"
        method = parts[2] if len(parts) > 2 else "unknown"
        gen = parts[3] if len(parts) > 3 else "unknown"
        blend = parts[-1] if len(parts) > 4 else "unknown"

        records.append({
            "image_id": fname,
            "label": 1,
            "label_name": "manipulated",
            "manipulation_method": method,
            "generator": gen,
            "blending": blend,
            "source_image_id": f"{source_id}.jpg",
            "has_mask": 1,
            "mask_filename": mask_name,
            "mask_exists": mask_exists,
            "mask_tamper_coverage": round(mask_coverage, 4),
            "width": w,
            "height": h,
            "format": format_name,
            "sha256": sha,
            "size_bytes": len(data),
        })

df = pd.DataFrame(records)
print(f"Total images: {len(df)}")
print("Label breakdown:")
print(df["label_name"].value_counts())
print("\nManipulation methods:")
print(df[df["label"] == 1]["manipulation_method"].value_counts())
print("\nBlending types:")
print(df[df["label"] == 1]["blending"].value_counts())
print("\nGenerators:")
print(df[df["label"] == 1]["generator"].value_counts())
print("\nMask exists check (should be all True):")
print(df["mask_exists"].value_counts())

meta_path = TARGET_DIR / "metadata.csv"
df.to_csv(meta_path, index=False)
print(f"Saved verified metadata to {meta_path}")
