import urllib.request
import re
from pathlib import Path

MASKS_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\datasets\partial_ai_edit\masks")
url = "https://artifacts.mever.iti.gr/MediaEval2025/taskb_val.tar"

# Brushnet masks are before offset 16520107520
# Let's read 10MB before 16520107520
base = 16520107520 - 15 * 1024 * 1024
req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Range": f"bytes={base}-{16520107520-1}"})
chunk = urllib.request.urlopen(req).read()

pos = 0
found = 0
while pos + 512 <= len(chunk):
    block = chunk[pos:pos+512]
    if block == b"\x00" * 512:
        pos += 512
        continue
    name = block[:100].rstrip(b"\x00").decode("utf-8", errors="ignore")
    size_oct = block[124:136].rstrip(b"\x00 ").strip()
    try:
        size = int(size_oct, 8) if size_oct else 0
    except Exception:
        size = 0
    if "coco/brushnet/mask/" in name and name.endswith(".png"):
        fname = name.split("/")[-1]
        data = chunk[pos+512:pos+512+size]
        out_path = MASKS_DIR / fname
        out_path.write_bytes(data)
        found += 1
    pos += 512 + ((size + 511) // 512) * 512

print(f"Extracted {found} brushnet masks!")
