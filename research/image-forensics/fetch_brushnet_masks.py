import urllib.request
import tarfile
from pathlib import Path

MASKS_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\datasets\partial_ai_edit\masks")
URL = "https://artifacts.mever.iti.gr/MediaEval2025/taskb_val.tar"
START_OFFSET = 16520107520

req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0", "Range": f"bytes={START_OFFSET}-"})
resp = urllib.request.urlopen(req)
tar = tarfile.open(fileobj=resp, mode="r|")

found = 0
for member in tar:
    name = member.name.replace("\\", "/")
    if "sagid/val/coco/brushnet/mask/" in name and name.endswith(".png"):
        fname = name.split("/")[-1]
        data = tar.extractfile(member).read()
        (MASKS_DIR / fname).write_bytes(data)
        found += 1
        if found % 50 == 0:
            print(f"Found {found} brushnet masks...")

print(f"Total brushnet masks found in stream: {found}")
