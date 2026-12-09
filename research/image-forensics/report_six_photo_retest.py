"""Build the local six-photo report from fresh stages and a Smaug three-crop run."""
import csv
import hashlib
from html import escape
import json
import math
import os
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
OUTPUT = Path(os.environ.get(
    "KALDRISHTI_PHOTO_OUTPUT", ROOT / "reports" / "testing_6_photos_corrected_20261124"
))
VISUALS = OUTPUT / "visual_evidence"


def read_json(name):
    return json.loads((OUTPUT / name).read_text(encoding="utf-8"))


def smaug_scores(photos):
    requests = [{"path": photo["path"]} for photo in photos] + [{"command": "close"}]
    python = ROOT / ".local/venvs/smaug/Scripts/python.exe"
    model = ROOT / ".local/models/smaug_ai_image_detector"
    for device in ("cuda", "cpu"):
        # Import compiled dependencies before SentenceTransformers to avoid a Windows stack overflow.
        bootstrap = "import pandas, sklearn, runpy, sys; sys.argv.pop(0); runpy.run_path(sys.argv[0], run_name='__main__')"
        command = [str(python), "-s", "-X", "faulthandler", "-c", bootstrap,
                   str(ROOT / "smaug_worker.py"), "--model-dir", str(model), "--device", device, "--crops", "3"]
        result = subprocess.run(
            command, input="\n".join(map(json.dumps, requests)) + "\n",
            text=True, encoding="utf-8", capture_output=True, timeout=240,
        )
        (OUTPUT / f"smaug_{device}.log").write_text(result.stdout + result.stderr, encoding="utf-8")
        replies = [json.loads(line) for line in result.stdout.splitlines() if line.startswith("{")]
        if result.returncode == 0 and replies and replies[0].get("ready") and replies[-1].get("closed"):
            scores = [reply.get("ai_score") for reply in replies[1:-1]]
            if len(scores) == len(photos) and all(
                isinstance(score, (int, float)) and math.isfinite(score) and 0 <= score <= 1
                for score in scores
            ):
                return scores, device
    raise RuntimeError("Smaug did not return a valid score for every image. See the device logs.")


def score_bar(label, score):
    return (f'<div class="score"><span>{label}</span><meter min="0" max="1" '
            f'value="{score}">{score:.3f}</meter><b>{score:.3f}</b></div>')


def figure(stem, key, title, caption):
    return (f'<figure><img src="visual_evidence/{stem}_{key}.jpg" alt="{escape(title)}">'
            f'<figcaption><strong>{escape(title)}</strong><br>{escape(caption)}</figcaption></figure>')


def render_faces(photo, faces):
    with Image.open(photo["path"]) as original:
        image = original.convert("RGB")
    draw = ImageDraw.Draw(image)
    width = max(3, round(max(image.size) / 320))
    for number, face in enumerate(faces, 1):
        x, y, w, h = face["box"]
        draw.rectangle((x, y, x + w, y + h), outline="#04DCDF", width=width)
        font = ImageFont.truetype("segoeui.ttf", max(15, width * 4))
        top = max(0, y - width * 6)
        draw.rectangle((x, top, x + width * 12, top + width * 6), fill="#062C3B")
        draw.text((x + width, top), f"F{number}", font=font, fill="white")
    image.thumbnail((1000, 1000))
    image.save(VISUALS / f"{photo['base_stem']}_face_regions.jpg", quality=94)


def photo_card(photo, row, faces):
    stem = photo["base_stem"]
    widths = ("SwinV2", "Detectra", "Smaug (three crops)")
    keys = ("swinv2_ai", "detectra", "smaug_three_crop")
    bars = "".join(score_bar(label, row[key]) for label, key in zip(widths, keys))
    face_rows = "".join(
        f"<tr><td>F{number}</td><td>{face['box'][2]} × {face['box'][3]} px</td>"
        f"<td>{face['dfd_hr_score']:.3f}</td><td>{face['sbi_score']:.3f}</td></tr>"
        for number, face in enumerate(faces, 1)
    )
    face_table = (
        "<table><thead><tr><th>Region</th><th>Detected size</th><th>DFD-HR</th>"
        f"<th>SBI</th></tr></thead><tbody>{face_rows}</tbody></table>"
        if faces else "<p>The frontal face detector returned no usable crop for this image.</p>"
    )
    return f"""
    <article id="{stem}">
      <div class="eyebrow">PHOTO {photo['index']:02}</div>
      <h2>{escape(row['whole_image_reading'])}</h2>
      <p class="muted">{escape(photo['filename'])} · {photo['dimensions'][0]} × {photo['dimensions'][1]} px</p>
      <div class="grid">
        {figure(stem, 'orig', 'Submitted image', 'JPEG preview. The source file and its hash are recorded separately.')}
        {figure(stem, 'trufor_overlay', 'TruFor anomaly overlay', f"Image score {row['trufor']:.3f}. {row['trufor_area']:.1%} of the map exceeded 0.50. Warmer colors mark higher responses.")}
        {figure(stem, 'dinolizer_overlay', 'DinoLizer diffusion overlay', f"95th-percentile score {row['dinolizer_p95']:.3f}. Warmer colors mark higher responses. The input was resized to a square for this pass.")}
        {figure(stem, 'face_regions', 'Areas examined for face manipulation', f"{len(faces)} detected face region(s). Cyan boxes mark the areas scored.")}
      </div>
      <div class="readouts"><section><h3>Whole-image model scores</h3>{bars}</section>
        <section><h3>Per-face model scores</h3>{face_table}</section></div>
      <details><summary>JPEG recompression and image structure views</summary><div class="grid extra">
        {figure(stem, 'ela', 'JPEG recompression difference', 'Brightness shows the difference from a JPEG quality 90 re-encode. Edges and texture can produce bright regions.')}
        {figure(stem, 'noise', 'Local intensity residual', 'Shows deviations from a local average. Texture contributes to this view.')}
        {figure(stem, 'fft', 'Frequency spectrum', 'Shows where periodic and spatial-frequency energy sits in the image.')}
      </div></details>
      <p class="hash">SHA-256 <code>{photo['sha256']}</code></p>
    </article>
    """


STYLE = """
*{box-sizing:border-box} body{margin:0;background:#eff4f8;color:#13263a;font:16px/1.55 system-ui,sans-serif}
main{max-width:1240px;margin:auto;padding:40px 20px} header,article{background:#fff;border:1px solid #d3dfe8;
border-radius:18px;padding:clamp(16px,3vw,34px);margin-bottom:24px} header{border-top:5px solid #087e91}
.eyebrow,.muted,.hash{color:#475f73}.eyebrow{font-size:.78rem;font-weight:700;letter-spacing:.12em}
h1,h2,h3{line-height:1.2;margin:.35em 0}.summary{font-size:1.13rem;max-width:850px}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0} nav a{padding:6px 12px;border:1px solid #bfd2d9;
border-radius:8px} a{color:#006172} .grid,.readouts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
figure{margin:0;background:#f3f7fa;border:1px solid #d3dfe8;border-radius:10px;overflow:hidden}
figure img{display:block;width:100%;height:345px;object-fit:contain;background:#e4edf3}
figcaption{padding:10px 13px;font-size:.9rem} .readouts{margin:20px 0} .score{display:grid;
grid-template-columns:minmax(125px,1fr) minmax(60px,1fr) 3em;gap:9px;align-items:center;margin:8px 0}
meter{width:100%} table{border-collapse:collapse;width:100%;font-size:.88rem} th,td{text-align:left;
padding:7px 5px;border-bottom:1px solid #d3dfe8} details{margin:10px 0} summary{cursor:pointer}
.extra{margin-top:12px;grid-template-columns:repeat(3,minmax(0,1fr))}.extra img{height:220px}
.hash{font-size:.8rem;overflow-wrap:anywhere}.note{background:#ecf7fa;padding:14px 16px;border-radius:10px}
@media(max-width:680px){.grid,.extra,.readouts{grid-template-columns:1fr}figure img{height:275px}}
@media print{body{background:white} main{padding:0} article{break-before:page} figure img{height:225px} header,article{border-radius:0}}
"""


def main():
    photos = read_json("stage1_physical.json")
    assert photos
    for photo in photos:
        assert hashlib.sha256(Path(photo["path"]).read_bytes()).hexdigest() == photo["sha256"]
    whole = read_json("stage2_case_w.json")
    trufor = read_json("stage3_trufor.json")
    dino = read_json("stage4_dinolizer.json")
    face = read_json("stage5_case_f.json")
    smaug, device = smaug_scores(photos)

    rows, cards = [], []
    for photo, smaug_score in zip(photos, smaug):
        name = photo["filename"]
        swin_score = whole[name]["swinv2_score"]
        real_score = whole[name]["swinv2_real_score"]
        detectra = whole[name]["detectra_score"]
        assert abs(swin_score + real_score - 1.0) < 0.0002
        directions = [score >= 0.5 for score in (swin_score, detectra, smaug_score)]
        if all(directions):
            reading = "Whole-image detectors align above their midpoint"
        elif any(directions):
            reading = "Whole-image detectors disagree"
        else:
            reading = "Whole-image detectors align below their midpoint"
        faces = face[name]["face_details"]
        row = {
            "photo": photo["index"], "filename": name, "sha256": photo["sha256"],
            "whole_image_reading": reading, "swinv2_ai": swin_score, "detectra": detectra,
            "smaug_three_crop": smaug_score, "swinv2_real": real_score,
            "trufor": trufor[name]["trufor_integrity_score"],
            "trufor_area": trufor[name]["area_flagged_ratio"],
            "dinolizer_p95": dino[name]["dinolizer_score"], "faces": len(faces),
            "max_dfd_hr": max((item["dfd_hr_score"] for item in faces), default=None),
            "max_sbi": max((item["sbi_score"] for item in faces), default=None),
        }
        rows.append(row)
        render_faces(photo, faces)
        cards.append(photo_card(photo, row, faces))
    with (OUTPUT / "corrected_scores.csv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    nav = " ".join(f'<a href="#photo_{i}">Photo {i}</a>' for i in range(1, len(photos) + 1))
    unique_count = len({photo["sha256"] for photo in photos})
    report = f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>KalDrishti | Image evidence review</title><style>{STYLE}</style>
<main><header><div class="eyebrow">KALDRISHTI · IMAGE FORENSICS</div>
<h1>Image evidence review</h1>
<p class="summary">This local analysis uses SwinV2’s artificial-image class and presents each
detector’s evidence for review.</p>
<p class="note"><strong>How to read the scores.</strong> The whole-image comparisons use 0.50 as a
display midpoint. These scores come from different models and have no shared calibration on these
images. Heat maps show model responses. A bright region or a high face score identifies an area to review.
The input files do not supply verified edit histories or labels, so accuracy and individual authenticity
verdicts remain undetermined.</p>
<p>{len(photos)} submitted files, including {unique_count} unique SHA-256 hashes. Smaug three-crop ran on {device.upper()}.
The face branch uses frontal face proposals, a one-frame DFD-HR input and an SBI crop score.</p>
<nav aria-label="Photos">{nav}</nav>
<a href="corrected_scores.csv">Download the per-photo scores</a></header>
{''.join(cards)}</main></html>"""
    (OUTPUT / "report.html").write_text(report, encoding="utf-8")
    print(f"Saved {len(rows)} rows and report to {OUTPUT}")


if __name__ == "__main__":
    main()
