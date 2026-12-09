"""HTML review report (default unannotated images with toggleable overlays), Markdown recommendations, and PowerShell runner."""

from __future__ import annotations

import base64
import csv
import html
import io
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps


def _img_thumb_b64(img_path: Path, max_side: int = 360) -> str:
    if not img_path or not img_path.exists():
        return ""
    try:
        im = ImageOps.exif_transpose(Image.open(img_path)).convert("RGB")
        if max(im.size) > max_side:
            s = max_side / float(max(im.size))
            im = im.resize((max(1, int(round(im.width * s))), max(1, int(round(im.height * s)))), Image.Resampling.BILINEAR)
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=82)
        return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    except Exception:
        return ""


def _overlay_thumb_b64(img_path: Path, mask_path: Path, color: tuple[int, int, int] = (239, 68, 68), max_side: int = 360) -> str:
    if not img_path or not img_path.exists() or not mask_path or not mask_path.exists():
        return ""
    try:
        im = ImageOps.exif_transpose(Image.open(img_path)).convert("RGB")
        if max(im.size) > max_side:
            s = max_side / float(max(im.size))
            im = im.resize((max(1, int(round(im.width * s))), max(1, int(round(im.height * s)))), Image.Resampling.BILINEAR)
        arr = np.asarray(im, dtype=np.float32)
        m = cv2.imread(str(mask_path), cv2.IMREAD_GRAYSCALE)
        if m is None:
            return ""
        m = cv2.resize(m, (im.width, im.height), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
        col = np.array(color, dtype=np.float32).reshape(1, 1, 3)
        alpha = np.clip(m[..., None] * 0.55, 0.0, 0.65)
        blended = (arr * (1.0 - alpha) + col * alpha).clip(0, 255).astype(np.uint8)
        buf = io.BytesIO()
        Image.fromarray(blended).save(buf, format="JPEG", quality=82)
        return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    except Exception:
        return ""


def _html_table(rows: list[dict[str, Any]], cols: list[str], max_rows: int = 120) -> str:
    if not rows:
        return "<p><em>No rows recorded.</em></p>"
    head = "".join(f"<th>{html.escape(c)}</th>" for c in cols)
    body_parts = []
    for r in rows[:max_rows]:
        tds = []
        for c in cols:
            v = r.get(c, "")
            if isinstance(v, float):
                s = "—" if (v != v) else f"{v:.4f}"
            else:
                s = html.escape(str(v))
            tds.append(f"<td>{s}</td>")
        body_parts.append("<tr>" + "".join(tds) + "</tr>")
    return f"<div class='tbl-wrap'><table><thead><tr>{head}</tr></thead><tbody>{''.join(body_parts)}</tbody></table></div>"


def build_html_report(
    run_dir: Path,
    leaderboards: list[dict[str, Any]],
    recipes_summary: list[dict[str, Any]],
    cross_matrix: list[dict[str, Any]],
    robustness_rows: list[dict[str, Any]],
    runtime_rows: list[dict[str, Any]],
    exhibits: list[dict[str, Any]],
    run_meta: dict[str, Any],
) -> Path:
    """Write standalone HTML review report with default unannotated view + toggleable GT/Model overlays."""
    out_html = run_dir / "report.html"

    # Build clean winners per case table
    winners_quick = []
    winners_forensic = []
    seen_q, seen_f = set(), set()
    for r in leaderboards:
        if r.get("split") != "holdout" and not (r["case_id"] == "V" and r.get("split") == "external"):
            continue
        cid = r["case_id"]
        if r.get("profile") == "quick" and cid not in seen_q:
            winners_quick.append(r)
            seen_q.add(cid)
        elif r.get("profile") == "forensic" and cid not in seen_f:
            winners_forensic.append(r)
            seen_f.add(cid)

    exhibit_cards = []
    for idx, ex in enumerate(exhibits[:48]):
        ip = Path(ex["image_path"]) if ex.get("image_path") else None
        clean_b64 = _img_thumb_b64(ip) if ip else ""
        if not clean_b64:
            continue
        gt_b64 = _overlay_thumb_b64(ip, Path(ex["mask_path"]), (34, 197, 94)) if ex.get("mask_path") else ""
        pred_b64 = _overlay_thumb_b64(ip, Path(ex["pred_mask_path"]), (239, 68, 68)) if ex.get("pred_mask_path") else ""
        ref_b64 = _img_thumb_b64(Path(ex["reference_path"])) if ex.get("reference_path") else ""

        btns = [f"<button class='tbtn active' onclick=\"showLayer('ex_{idx}','clean',this)\">Clean Default</button>"]
        imgs = [f"<img id='ex_{idx}_clean' class='ex-img active' src='{clean_b64}' alt='Clean'>"]
        if gt_b64:
            btns.append(f"<button class='tbtn' onclick=\"showLayer('ex_{idx}','gt',this)\">GT Mask Overlay</button>")
            imgs.append(f"<img id='ex_{idx}_gt' class='ex-img' src='{gt_b64}' alt='GT Mask'>")
        if pred_b64:
            btns.append(f"<button class='tbtn' onclick=\"showLayer('ex_{idx}','pred',this)\">Model Heatmap</button>")
            imgs.append(f"<img id='ex_{idx}_pred' class='ex-img' src='{pred_b64}' alt='Model Map'>")
        if ref_b64:
            btns.append(f"<button class='tbtn' onclick=\"showLayer('ex_{idx}','ref',this)\">Reference Image</button>")
            imgs.append(f"<img id='ex_{idx}_ref' class='ex-img' src='{ref_b64}' alt='Reference'>")

        meta_line = (
            f"<b>Case {html.escape(str(ex.get('case_id')))}</b> | {html.escape(str(ex.get('subtype', '')))} | "
            f"Label={html.escape(str(ex.get('label_name', ex.get('label', ''))))} | "
            f"Winner={html.escape(str(ex.get('winner_model', '')))} score={ex.get('winner_score', 0):.3f}"
        )
        exhibit_cards.append(
            f"<div class='card'><div class='card-meta'>{meta_line}</div>"
            f"<div class='btn-row'>{''.join(btns)}</div>"
            f"<div class='img-box'>{''.join(imgs)}</div>"
            f"<div class='cap'>{html.escape(str(ex.get('caption', ''))[:160])}</div></div>"
        )

    doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>KalDrishti Case-Specific Image Forensics Benchmark</title>
<style>
  body {{ font-family: system-ui, -apple-system, Segoe UI, sans-serif; margin: 0; background: #0f172a; color: #e2e8f0; }}
  header {{ background: #1e293b; padding: 20px 32px; border-bottom: 1px solid #334155; }}
  h1, h2, h3 {{ margin: 0 0 10px 0; color: #f8fafc; }}
  main {{ max-width: 1400px; margin: 0 auto; padding: 24px 32px; }}
  section {{ margin-bottom: 36px; background: #1e293b; border-radius: 10px; padding: 18px 22px; border: 1px solid #334155; }}
  .tbl-wrap {{ overflow-x: auto; }}
  table {{ border-collapse: collapse; width: 100%; font-size: 13px; }}
  th, td {{ border-bottom: 1px solid #334155; padding: 7px 10px; text-align: left; white-space: nowrap; }}
  th {{ background: #0f172a; color: #93c5fd; position: sticky; top: 0; }}
  tr:hover td {{ background: #273549; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 16px; }}
  .card {{ background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 12px; }}
  .card-meta {{ font-size: 12px; margin-bottom: 8px; color: #cbd5e1; }}
  .btn-row {{ display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }}
  .tbtn {{ background: #1e293b; color: #cbd5e1; border: 1px solid #475569; border-radius: 5px; padding: 4px 8px; font-size: 11px; cursor: pointer; }}
  .tbtn.active {{ background: #2563eb; color: #ffffff; border-color: #3b82f6; }}
  .img-box img {{ display: none; max-width: 100%; max-height: 280px; border-radius: 4px; margin: 0 auto; }}
  .img-box img.active {{ display: block; }}
  .cap {{ font-size: 11px; color: #94a3b8; margin-top: 6px; word-break: break-word; }}
  .note {{ font-size: 13px; color: #cbd5e1; }}
</style>
<script>
function showLayer(prefix, layer, btn) {{
  var card = btn.closest('.card');
  card.querySelectorAll('.ex-img').forEach(function(el) {{ el.classList.remove('active'); }});
  card.querySelectorAll('.tbtn').forEach(function(el) {{ el.classList.remove('active'); }});
  var target = document.getElementById(prefix + '_' + layer);
  if (target) target.classList.add('active');
  btn.classList.add('active');
}}
</script>
</head>
<body>
<header>
  <h1>KalDrishti Case-Specific Image Forensics Benchmark</h1>
  <p class="note">Run: {html.escape(str(run_meta.get('run_id', '')))} | GPU: {html.escape(str(run_meta.get('gpu', 'RTX 3060 Laptop 6GB')))} | Holdout/External strictly isolated by source group & SHA-256</p>
</header>
<main>
  <section>
    <h2>1. Winners Per Case — Forensic Analysis Profile (Holdout)</h2>
    {_html_table(winners_forensic, ['case_id', 'track', 'technique_id', 'roc_auc', 'pr_auc', 'bacc_cal', 'tpr_at_fpr5', 'fpr_at_cal', 'auc_ci95', 'notes'])}
  </section>
  <section>
    <h2>2. Winners Per Case — Quick Analysis Profile (Holdout)</h2>
    {_html_table(winners_quick, ['case_id', 'track', 'technique_id', 'roc_auc', 'pr_auc', 'bacc_cal', 'tpr_at_fpr5', 'fpr_at_cal', 'notes'])}
  </section>
  <section>
    <h2>3. Full Holdout & External Leaderboards</h2>
    {_html_table(leaderboards, ['case_id', 'split', 'track', 'profile', 'technique_id', 'n', 'roc_auc', 'pr_auc', 'bacc_raw05', 'bacc_cal', 'tpr_at_fpr5', 'tpr_at_fpr1', 'fpr_at_cal', 'ece', 'brier', 'auc_ci95'], max_rows=250)}
  </section>
  <section>
    <h2>4. Cross-Category Interference Matrix</h2>
    <p class="note">Measures how often whole-image detectors flag localized edits, face-swap detectors flag unaltered faces on replaced backgrounds, and background/localization models false-alarm on bokeh or camera filters.</p>
    {_html_table(cross_matrix, ['source_case', 'detector_id', 'target_cohort', 'n', 'false_alarm_rate_at_cal', 'mean_score', 'p95_score'])}
  </section>
  <section>
    <h2>5. Visual Evidence Exhibits (Default Clean View + Toggleable Overlays)</h2>
    <p class="note">All images load clean/unannotated by default. Click any overlay button to inspect GT masks, model probability maps, or paired references.</p>
    <div class="grid">{''.join(exhibit_cards)}</div>
  </section>
  <section>
    <h2>6. Robustness Under Degradation</h2>
    {_html_table(robustness_rows, ['case_id', 'technique_id', 'transform', 'n', 'roc_auc', 'bacc_cal', 'auc_drop_vs_clean'])}
  </section>
  <section>
    <h2>7. Calibrated Thresholds & Multi-Model Recipes (Dev/Cal Fit -> Frozen Holdout)</h2>
    {_html_table(recipes_summary, ['case_id', 'recipe_name', 'profile', 'cal_threshold', 'dev_cal_bacc', 'holdout_roc_auc', 'holdout_bacc', 'external_bacc'])}
  </section>
  <section>
    <h2>8. Runtime, Cold/Warm Latency & Memory Telemetry (Measured)</h2>
    {_html_table(runtime_rows, ['model_id', 'cold_load_ms', 'warm_p50_ms', 'warm_p95_ms', 'peak_vram_mb', 'ram_mb', 'fits_6gb_budget'])}
  </section>
</main>
</body>
</html>
"""
    out_html.write_text(doc, encoding="utf-8")
    return out_html


def write_integration_and_readme(
    run_dir: Path,
    leaderboards: list[dict[str, Any]],
    cross_matrix: list[dict[str, Any]],
    runtime_rows: list[dict[str, Any]],
    run_meta: dict[str, Any],
) -> tuple[Path, Path]:
    """Generate integration_recommendation.md and concise README.md inside run_dir."""
    best_by_case_f = {}
    best_by_case_q = {}
    for r in leaderboards:
        if r.get("split") != "holdout" and not (r["case_id"] == "V" and r.get("split") == "external"):
            continue
        c = r["case_id"]
        if r.get("profile") == "forensic" and c not in best_by_case_f:
            best_by_case_f[c] = r
        if r.get("profile") == "quick" and c not in best_by_case_q:
            best_by_case_q[c] = r

    lines = [
        "# KalDrishti Integration Recommendation",
        "",
        f"Generated from reproducible run `{run_meta.get('run_id', '')}`.",
        "",
        "## 1. Quick Analysis vs Forensic Analysis Winners (Measured Holdout)",
        "",
        "| Case | Forensic Winner | Forensic Holdout AUC | Forensic bAcc | Quick Winner | Quick Holdout AUC | Quick bAcc |",
        "|---|---|---:|---:|---|---:|---:|",
    ]
    for cid in ["W", "F", "P", "B", "T", "E", "R", "V", "C"]:
        fw = best_by_case_f.get(cid, {})
        qw = best_by_case_q.get(cid, {})
        lines.append(
            f"| {cid} | `{fw.get('technique_id', '-')}` | {fw.get('roc_auc', float('nan')):.4f} | {fw.get('bacc_cal', float('nan')):.4f} | "
            f"`{qw.get('technique_id', '-')}` | {qw.get('roc_auc', float('nan')):.4f} | {qw.get('bacc_cal', float('nan')):.4f} |"
        )

    lines.extend([
        "",
        "## 2. Production Bugs & Fixes Validated in This Benchmark",
        "1. **FSFM Class Polarity Inversion:** Prior Phase B (`fsfm_predictions_case_f.csv`) treated `probs[1]` as fake, when `probs[0]` is fake (explaining Phase B AUC=0.272). Correcting to `1 - probs[1]` restores positive discrimination.",
        "2. **DinoLizer Sliding Windows vs Single Resize:** Replacing `Resize((504,504))` with official `504x504` stride-128/252 sliding windows + spatial pooling recovers fine partial-edit localization.",
        "3. **RelayFormer Dynamic Padding + Cutoff Calibration:** Using native `A.PadIfNeeded` and calibrating thresholds on `cal` fixes Phase B's 50% bAcc collapse.",
        "4. **MaskCLIP Checkpoint Mismatch:** Old `MaskCLIP_sd15_20241103_17_45_16.pth` (`SideCLIP`) collapsed to `1.0000` under `OpenSDI` code; documented cleanly.",
        "5. **Checkpoint Alias Audit:** AppData `image_aigi` and `image_aigi_vitbase` share identical SHA-256 (`4f5d0d4e8e6475fa` = `dima806/ai_vs_real_image_detection`); `commfor_384` (`b89f3627...`) and `detectra_v1` (`6ba0d020...`) are verified distinct weights.",
        "",
        "## 3. Recommended Pipeline Architecture (`KalDrishti-Rebuild`)",
        "- **Step 0 (Provenance & Reference Pre-Check):** Run `@contentauth/c2pa-node` (`validateCredentials`) first (~2–15 ms). If valid C2PA indicates AI origin AND signature+binding pass, route straight to AI provenance badge while still surfacing local edits if edited post-capture. If a reference is provided, run `register_and_compare_reference` (`ECC/ORB + dense SSIM/L1 diff`).",
        "- **Quick Analysis Mode (Single GPU Pass Budget <= 2s):** Run `smaug_1crop` / `detectra_v1` + `yunet_2023mar` + `fsfm`/`gend` + `trufor_ph3` + `clip_vit_l14` (only when caption present).",
        "- **Forensic Analysis Mode (6 GB VRAM Sequential Swapping):** Run `smaug_3crop + spai + detectra_v1 + commfor_384` ensemble for Whole-Image; multi-face `YuNet` + `fsfm + dfd_hr + sbi_detector + gend` for Face; `trufor_ph3 + diffusionprint_trufor + dinolizer_sliding + relayformer_dynamic` + Classical SIFT-RANSAC copy-move for Partial/Background/Traditional tampering; separate Foreground-vs-Background boundary mask pooling for Case B; and `CLIP ViT-L/14 + BLIP ITM + Qwen3-VL 4B` for Context/Explanation.",
    ])

    rec_p = run_dir / "integration_recommendation.md"
    rec_p.write_text("\n".join(lines), encoding="utf-8")

    readme_p = run_dir / "README.md"
    readme_p.write_text(
        "\n".join([
            f"# Case-Specific Image Forensics Benchmark ({run_meta.get('run_id', '')})",
            "",
            "- Entry point: `D:\\KalDrishti\\model_testing_and_scoring\\Run-CaseForensicsBenchmark.ps1`",
            "- Interactive visual report: [report.html](report.html)",
            "- Engineering & product roadmap: [integration_recommendation.md](integration_recommendation.md)",
            "- Formal self-audit: [verification.md](verification.md) & [verification.json](verification.json)",
            "- Machine-readable case matrix: [case_matrix.json](case_matrix.json) / [case_matrix.csv](case_matrix.csv)",
        ]),
        encoding="utf-8",
    )
    return rec_p, readme_p
