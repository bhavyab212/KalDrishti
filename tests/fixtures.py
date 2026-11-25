from pathlib import Path
import random
import sys
from PIL import Image, ImageDraw

folder = Path(sys.argv[1])
folder.mkdir(parents=True, exist_ok=True)
rng = random.Random(1732)
image = Image.new("RGB", (680, 460), "#c6d4cf")
ink = ImageDraw.Draw(image)
for index in range(220):
    x, y = rng.randrange(670), rng.randrange(450)
    w, h = rng.randrange(5, 55), rng.randrange(5, 40)
    color = tuple(rng.randrange(25, 225) for _ in range(3))
    ink.rectangle((x, y, x + w, y + h), fill=color)
    ink.line((x, y + h, x + w, y), fill="white", width=2)
image.save(folder / "reference.png")
ImageDraw.Draw(image).rectangle((305, 192, 370, 242), fill="#ee2611")
image.save(folder / "questioned.png")
Image.new("RGB", (680, 460), "white").save(folder / "blank.png")
