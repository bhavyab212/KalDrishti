import os
from pathlib import Path
from PIL import Image

dataset_dir = Path(r"D:\KalDrishti\custom_dataset\kaldrishti")
ai_dir = dataset_dir / "ai-genrated"
orig_dir = dataset_dir / "original-image"

print("=" * 60)
print("CUSTOM DATASET INSPECTION")
print("=" * 60)

for name, folder in [("AI-Generated", ai_dir), ("Original-Image", orig_dir)]:
    files = list(folder.iterdir())
    print(f"\n{name} ({len(files)} files):")
    for f in sorted(files):
        try:
            with Image.open(f) as img:
                w, h = img.size
                mode = img.mode
                fmt = img.format
            size_kb = f.stat().st_size / 1024
            print(f"  - {f.name:40} | {w:4d}x{h:4d} | {fmt:4} | {mode:4} | {size_kb:7.1f} KB")
        except Exception as e:
            print(f"  - {f.name:40} | ERROR: {e}")
