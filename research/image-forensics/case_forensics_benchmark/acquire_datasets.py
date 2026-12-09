"""Acquire, extract, and curate missing public cohorts and controlled forensic suites.

Safety & Leakage Rules:
1. Never mutate original files in pre-existing benchmark dataset folders.
2. Separate `public_curated` vs `controlled_derived` provenance tiers explicitly.
3. Preserve exact `source_group_id` lineage back to source images/identities so split_manifest.py
   enforces zero source leakage across dev / cal / holdout / external splits.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import random
import shutil
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pyarrow.parquet as pq
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

from .classical_signals import load_oriented_rgb


def _rgb(p: str | Path) -> np.ndarray:
    return load_oriented_rgb(Path(p))[0]
from .config import (
    BACKGROUND_BENCH_DIR,
    DATASETS_DIR,
    FACE_MANIP_DIR,
    FULLSCENE_FACES_DIR,
    MAGICBRUSH_DIR,
    OUTPAINT_MIXED_DIR,
    PARTIAL_AI_DIR,
    PROVENANCE_C2PA_DIR,
    REFERENCE_BENCH_DIR,
    SEED,
    STAGING_DIR,
    TRAD_MANIP_DIR,
    WHOLE_IMAGE_DIR,
)
from .provenance_eval import list_official_c2pa_test_assets, run_c2pa_batch, summarize_c2pa_result

HF_STAGING = STAGING_DIR / "hf_datasets"
TINY_GENIMAGE_DIR = DATASETS_DIR / "tiny_genimage_curated"
OPENSDI_CURATED_DIR = DATASETS_DIR / "opensdi_curated"
CASIA_V2_DIR = DATASETS_DIR / "casia_v2_curated"
COPYMOVE_DIR = DATASETS_DIR / "copymove_controlled"
WHOLE_HARD_NEG_DIR = DATASETS_DIR / "whole_image_hard_negatives"
CONTEXT_AI_CAPTIONS_DIR = DATASETS_DIR / "context_ai_captions"


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _decode_hf_img(cell: Any) -> Image.Image:
    if isinstance(cell, dict):
        if cell.get("bytes"):
            return Image.open(io.BytesIO(cell["bytes"])).convert("RGB")
        if cell.get("path"):
            return Image.open(cell["path"]).convert("RGB")
    if isinstance(cell, (bytes, bytearray)):
        return Image.open(io.BytesIO(cell)).convert("RGB")
    raise ValueError(f"Unsupported HF image cell: {type(cell)}")


def _decode_hf_mask(cell: Any) -> np.ndarray | None:
    if cell is None:
        return None
    if isinstance(cell, dict):
        if cell.get("bytes"):
            im = Image.open(io.BytesIO(cell["bytes"])).convert("L")
            return (np.asarray(im) > 127).astype(np.uint8) * 255
    if isinstance(cell, (bytes, bytearray)):
        im = Image.open(io.BytesIO(cell)).convert("L")
        return (np.asarray(im) > 127).astype(np.uint8) * 255
    return None


def _classify_magicbrush_instruction(instr: str) -> str:
    s = (instr or "").lower()
    bg_words = (
        "background", "sky", "clouds", "cloud ", "mountain", "ocean", "beach",
        "grass", "floor", "wall", "street", "room", "forest", "trees", "behind",
        "sunset", "scenery", "landscape", "field", "river", "lake", "sea",
    )
    text_words = ("text", "word", "letter", "sign", "written", "number", "label", "writing")
    body_words = (
        "shirt", "jacket", "dress", "hat", "cap", "glasses", "sunglasses",
        "hair", "beard", "coat", "pants", "shoes", "outfit", "tie", "scarf", "sweater", "suit",
    )
    face_words = ("face", "smile", "eye", "eyes", "mouth", "frown", "expression", "nose")
    rem_words = ("remove", "erase", "delete", "clear ", "without ", "no more")
    ins_words = ("add ", "put ", "place ", "insert ", "draw ")
    rep_words = ("replace", "change ", "turn ", "swap ", "instead", "make the ", "into a ")

    if any(w in s for w in bg_words):
        return "background_edit"
    if any(w in s for w in text_words):
        return "text_region_edit"
    if any(w in s for w in body_words):
        return "body_clothing_edit"
    if any(w in s for w in face_words):
        return "local_face_edit"
    if any(w in s for w in rem_words):
        return "object_removal"
    if any(w in s for w in ins_words):
        return "object_insertion"
    if any(w in s for w in rep_words):
        return "object_replacement"
    return "partial_edit_other"


def extract_magicbrush(max_per_bucket: int = 75) -> Path:
    """Curate paired originals, masks, and edited targets from MagicBrush dev+test shards."""
    meta_csv = MAGICBRUSH_DIR / "metadata.csv"
    if meta_csv.exists() and sum(1 for _ in meta_csv.open(encoding="utf-8")) > 100:
        return meta_csv

    shards = sorted((HF_STAGING / "MagicBrush").glob("*.parquet"))
    if not shards:
        raise FileNotFoundError(f"No MagicBrush parquet shards in {HF_STAGING / 'MagicBrush'}")

    (MAGICBRUSH_DIR / "sources").mkdir(parents=True, exist_ok=True)
    (MAGICBRUSH_DIR / "targets").mkdir(parents=True, exist_ok=True)
    (MAGICBRUSH_DIR / "masks").mkdir(parents=True, exist_ok=True)

    buckets: dict[str, int] = {}
    records: list[dict[str, Any]] = []
    seen_sources: set[str] = set()
    rng = random.Random(SEED)

    for shard in shards:
        pf = pq.ParquetFile(shard)
        for rg in range(pf.num_row_groups):
            tbl = pf.read_row_group(rg)
            rows = tbl.to_pydict()
            n = len(rows["img_id"])
            idxs = list(range(n))
            rng.shuffle(idxs)
            for i in idxs:
                img_id = str(rows["img_id"][i])
                turn = int(rows["turn_index"][i])
                instr = str(rows["instruction"][i] or "").strip()
                subtype = _classify_magicbrush_instruction(instr)
                if buckets.get(subtype, 0) >= max_per_bucket:
                    continue
                try:
                    src_im = _decode_hf_img(rows["source_img"][i])
                    tgt_im = _decode_hf_img(rows["target_img"][i])
                    mask_arr = _decode_hf_mask(rows["mask_img"][i])
                except Exception:
                    continue
                if mask_arr is None:
                    continue
                if mask_arr.shape[:2] != (tgt_im.height, tgt_im.width):
                    mask_arr = cv2.resize(mask_arr, (tgt_im.width, tgt_im.height), interpolation=cv2.INTER_NEAREST)

                tamper_ratio = float((mask_arr > 127).mean())
                if tamper_ratio <= 0.0005 or tamper_ratio >= 0.99:
                    continue

                stem = f"mb_{img_id}_t{turn}_{i}_{shard.stem[:4]}"
                src_path = MAGICBRUSH_DIR / "sources" / f"mb_{img_id}_t{turn}_{shard.stem[:4]}_src.png"
                tgt_path = MAGICBRUSH_DIR / "targets" / f"{stem}_tgt.png"
                msk_path = MAGICBRUSH_DIR / "masks" / f"{stem}_mask.png"

                if not src_path.exists():
                    src_im.save(src_path, format="PNG")
                tgt_im.save(tgt_path, format="PNG")
                Image.fromarray(mask_arr).save(msk_path, format="PNG")

                buckets[subtype] = buckets.get(subtype, 0) + 1
                records.append({
                    "sample_id": stem,
                    "img_id": img_id,
                    "source_group_id": f"coco_mb_{img_id}",
                    "turn_index": turn,
                    "shard_split": "dev" if "dev" in shard.name else "test",
                    "label": 1,
                    "edit_subtype": subtype,
                    "instruction": instr,
                    "target_path": str(tgt_path),
                    "source_path": str(src_path),
                    "mask_path": str(msk_path),
                    "mask_semantics": "intended_edit_mask",
                    "width": tgt_im.width,
                    "height": tgt_im.height,
                    "tamper_ratio": round(tamper_ratio, 6),
                    "target_sha256": _sha256_file(tgt_path),
                    "source_sha256": _sha256_file(src_path),
                    "provenance_tier": "public_curated",
                })

                # Record unique authentic source image once
                src_key = f"mb_{img_id}_t{turn}_{shard.stem[:4]}"
                if src_key not in seen_sources:
                    seen_sources.add(src_key)
                    records.append({
                        "sample_id": f"{src_key}_auth",
                        "img_id": img_id,
                        "source_group_id": f"coco_mb_{img_id}",
                        "turn_index": turn,
                        "shard_split": "dev" if "dev" in shard.name else "test",
                        "label": 0,
                        "edit_subtype": "authentic_source",
                        "instruction": "",
                        "target_path": str(src_path),
                        "source_path": str(src_path),
                        "mask_path": "",
                        "mask_semantics": "none",
                        "width": src_im.width,
                        "height": src_im.height,
                        "tamper_ratio": 0.0,
                        "target_sha256": _sha256_file(src_path),
                        "source_sha256": _sha256_file(src_path),
                        "provenance_tier": "public_curated",
                    })

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] MagicBrush curated: {len(records)} rows across {buckets}")
    return meta_csv


def extract_tiny_genimage(max_per_gen: int = 45) -> Path:
    """Extract balanced external generalization cohort across Real + 8 Tiny-GenImage generators."""
    meta_csv = TINY_GENIMAGE_DIR / "metadata.csv"
    if meta_csv.exists() and sum(1 for _ in meta_csv.open(encoding="utf-8")) > 100:
        return meta_csv

    shards = sorted((HF_STAGING / "TinyGenImage").glob("*.parquet"))
    if not shards:
        raise FileNotFoundError(f"No Tiny-GenImage parquet shards in {HF_STAGING / 'TinyGenImage'}")

    (TINY_GENIMAGE_DIR / "images").mkdir(parents=True, exist_ok=True)
    gen_names = ["Real", "ADM", "BigGAN", "GLIDE", "Midjourney", "SD14", "SD15", "VQDM", "Wukong"]
    counts: dict[str, int] = {}
    records: list[dict[str, Any]] = []
    rng = random.Random(SEED)

    for shard in shards:
        pf = pq.ParquetFile(shard)
        for rg in range(pf.num_row_groups):
            tbl = pf.read_row_group(rg)
            rows = tbl.to_pydict()
            idxs = list(range(len(rows["label"])))
            rng.shuffle(idxs)
            for i in idxs:
                g_idx = int(rows["generator"][i])
                gen = gen_names[g_idx] if 0 <= g_idx < len(gen_names) else f"gen_{g_idx}"
                cap = max_per_gen * 3 if gen == "Real" else max_per_gen
                if counts.get(gen, 0) >= cap:
                    continue
                im = _decode_hf_img(rows["image"][i])
                lbl = int(rows["label"][i])
                fname = f"tgi_{gen.lower()}_{counts.get(gen, 0):04d}.png"
                out_p = TINY_GENIMAGE_DIR / "images" / fname
                im.save(out_p, format="PNG")
                counts[gen] = counts.get(gen, 0) + 1
                sha = _sha256_file(out_p)
                records.append({
                    "sample_id": out_p.stem,
                    "label": lbl,
                    "generator": gen,
                    "source_group_id": f"tgi_{sha[:16]}",
                    "image_path": str(out_p),
                    "width": im.width,
                    "height": im.height,
                    "sha256": sha,
                    "provenance_tier": "public_curated",
                })
            if len(counts) >= len(gen_names) and all(counts.get(g, 0) >= (max_per_gen * 3 if g == "Real" else max_per_gen) for g in gen_names):
                break

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] Tiny-GenImage curated: {len(records)} rows -> {counts}")
    return meta_csv


def extract_opensdi_curated(max_per_split: int = 120) -> Path:
    """Extract partial & full AI edits from OpenSDI_test flux and sd15 parquet shards."""
    meta_csv = OPENSDI_CURATED_DIR / "metadata.csv"
    if meta_csv.exists() and sum(1 for _ in meta_csv.open(encoding="utf-8")) > 50:
        return meta_csv

    shards = sorted((HF_STAGING / "OpenSDI").glob("*.parquet"))
    if not shards:
        raise FileNotFoundError(f"No OpenSDI parquet shards in {HF_STAGING / 'OpenSDI'}")

    (OPENSDI_CURATED_DIR / "images").mkdir(parents=True, exist_ok=True)
    (OPENSDI_CURATED_DIR / "masks").mkdir(parents=True, exist_ok=True)

    records: list[dict[str, Any]] = []
    rng = random.Random(SEED)
    for shard in shards:
        gen_family = "flux" if "flux" in shard.name.lower() else "sd15"
        buckets: dict[str, int] = {}
        pf = pq.ParquetFile(shard)
        for rg in range(pf.num_row_groups):
            tbl = pf.read_row_group(rg)
            rows = tbl.to_pydict()
            idxs = list(range(len(rows["key"])))
            rng.shuffle(idxs)
            for i in idxs:
                key = str(rows["key"][i])
                lbl = int(rows["label"][i])
                mask_cell = rows["mask"][i]
                has_mask = mask_cell is not None
                subtype = "partial_edit" if (lbl == 1 and has_mask) else ("full_synthetic" if lbl == 1 else "authentic")
                bkey = f"{gen_family}_{subtype}"
                cap = max_per_split // 2 if subtype != "partial_edit" else max_per_split
                if buckets.get(bkey, 0) >= cap:
                    continue
                im = _decode_hf_img(rows["image"][i])
                stem = f"osdi_{gen_family}_{subtype}_{buckets.get(bkey, 0):04d}"
                im_p = OPENSDI_CURATED_DIR / "images" / f"{stem}.png"
                im.save(im_p, format="PNG")

                msk_p_str = ""
                tamper_ratio = 1.0 if subtype == "full_synthetic" else 0.0
                if has_mask:
                    m_arr = _decode_hf_mask(mask_cell)
                    if m_arr is not None:
                        if m_arr.shape[:2] != (im.height, im.width):
                            m_arr = cv2.resize(m_arr, (im.width, im.height), interpolation=cv2.INTER_NEAREST)
                        tamper_ratio = float((m_arr > 127).mean())
                        msk_p = OPENSDI_CURATED_DIR / "masks" / f"{stem}_mask.png"
                        Image.fromarray(m_arr).save(msk_p, format="PNG")
                        msk_p_str = str(msk_p)

                buckets[bkey] = buckets.get(bkey, 0) + 1
                sha = _sha256_file(im_p)
                records.append({
                    "sample_id": stem,
                    "original_key": key,
                    "generator": gen_family,
                    "label": lbl,
                    "subtype": subtype,
                    "source_group_id": f"osdi_{Path(key).stem}",
                    "image_path": str(im_p),
                    "mask_path": msk_p_str,
                    "mask_semantics": "actual_changed_mask" if has_mask else "none",
                    "tamper_ratio": round(tamper_ratio, 6),
                    "width": im.width,
                    "height": im.height,
                    "sha256": sha,
                    "provenance_tier": "public_curated",
                })

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] OpenSDI curated: {len(records)} rows")
    return meta_csv


def extract_casia_v2_curated(max_rows: int = 260) -> Path:
    """Extract CASIA v2.0 manipulated images + masks and identify multi-region copy-move candidates."""
    meta_csv = CASIA_V2_DIR / "metadata.csv"
    if meta_csv.exists() and sum(1 for _ in meta_csv.open(encoding="utf-8")) > 50:
        return meta_csv

    shards = sorted((HF_STAGING / "CasiaV2").glob("*.parquet"))
    if not shards:
        raise FileNotFoundError(f"No CasiaV2 parquet shards in {HF_STAGING / 'CasiaV2'}")

    (CASIA_V2_DIR / "images").mkdir(parents=True, exist_ok=True)
    (CASIA_V2_DIR / "masks").mkdir(parents=True, exist_ok=True)

    records: list[dict[str, Any]] = []
    rng = random.Random(SEED)
    count = 0
    for shard in shards:
        pf = pq.ParquetFile(shard)
        for rg in range(pf.num_row_groups):
            tbl = pf.read_row_group(rg)
            rows = tbl.to_pydict()
            idxs = list(range(len(rows["image"])))
            rng.shuffle(idxs)
            for i in idxs:
                if count >= max_rows:
                    break
                im = _decode_hf_img(rows["image"][i])
                m_arr = _decode_hf_mask(rows["mask"][i])
                if m_arr is None or int((m_arr > 127).sum()) < 25:
                    continue
                if m_arr.shape[:2] != (im.height, im.width):
                    m_arr = cv2.resize(m_arr, (im.width, im.height), interpolation=cv2.INTER_NEAREST)

                num_cc, _ = cv2.connectedComponents((m_arr > 127).astype(np.uint8))
                n_regions = max(0, int(num_cc) - 1)
                tamper_ratio = float((m_arr > 127).mean())
                stem = f"casia2_{count:04d}"
                im_p = CASIA_V2_DIR / "images" / f"{stem}.png"
                msk_p = CASIA_V2_DIR / "masks" / f"{stem}_mask.png"
                im.save(im_p, format="PNG")
                Image.fromarray(m_arr).save(msk_p, format="PNG")
                sha = _sha256_file(im_p)
                records.append({
                    "sample_id": stem,
                    "label": 1,
                    "n_mask_components": n_regions,
                    "manipulation_candidate": "copymove_or_multisplice" if n_regions >= 2 else "single_region_tamper",
                    "source_group_id": f"casia2_{sha[:16]}",
                    "image_path": str(im_p),
                    "mask_path": str(msk_p),
                    "tamper_ratio": round(tamper_ratio, 6),
                    "width": im.width,
                    "height": im.height,
                    "sha256": sha,
                    "provenance_tier": "public_curated",
                })
                count += 1

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] CasiaV2 curated: {len(records)} rows")
    return meta_csv


def _load_clean_pool(max_items: int = 120) -> list[dict[str, Any]]:
    """Collect clean real camera originals from IMD2020 and SAGI-D source_originals for controlled suites."""
    pool: list[dict[str, Any]] = []
    # IMD2020 authentic
    trad_csv = TRAD_MANIP_DIR / "metadata.csv"
    if trad_csv.exists():
        for r in csv.DictReader(trad_csv.open(encoding="utf-8")):
            if int(r["label"]) == 0:
                p = Path(r["image_path"])
                if not p.is_absolute():
                    p = (DATASETS_DIR.parent / p).resolve()
                if p.exists():
                    pool.append({
                        "path": p,
                        "source_group_id": f"imd20_auth_{p.stem.split('_')[0]}",
                        "origin": "imd2020",
                    })
    # SAGI-D source originals
    sagid_orig_dir = PARTIAL_AI_DIR / "source_originals"
    if sagid_orig_dir.exists():
        for p in sorted(sagid_orig_dir.glob("*.jpg"))[:max_items]:
            pool.append({
                "path": p,
                "source_group_id": f"coco_sagid_{p.stem}",
                "origin": "sagid_coco",
            })
    return pool


def build_controlled_copymove_and_conventional(n_per_type: int = 45) -> Path:
    """Build controlled Case T suites: rigid & rotated/scaled copy-move (source/dest masks),
    pasted text/banners, collages, and natural repeated-pattern negative controls.
    """
    meta_csv = COPYMOVE_DIR / "metadata.csv"
    if meta_csv.exists() and sum(1 for _ in meta_csv.open(encoding="utf-8")) > 100:
        return meta_csv

    (COPYMOVE_DIR / "images").mkdir(parents=True, exist_ok=True)
    (COPYMOVE_DIR / "masks").mkdir(parents=True, exist_ok=True)
    (COPYMOVE_DIR / "source_masks").mkdir(parents=True, exist_ok=True)
    (COPYMOVE_DIR / "dest_masks").mkdir(parents=True, exist_ok=True)

    pool = _load_clean_pool(180)
    rng = random.Random(SEED + 11)
    rng.shuffle(pool)
    records: list[dict[str, Any]] = []

    def _emit_copymove(idx: int, item: dict[str, Any], transform_mode: str) -> None:
        rgb = _rgb(item["path"])
        h, w = rgb.shape[:2]
        if min(h, w) < 256:
            return
        pw = rng.randint(max(48, w // 9), max(64, w // 5))
        ph = rng.randint(max(48, h // 9), max(64, h // 5))
        sx = rng.randint(16, max(17, w // 2 - pw - 8))
        sy = rng.randint(16, max(17, h - ph - 16))
        dx = rng.randint(w // 2 + 8, max(w // 2 + 9, w - pw - 16))
        dy = rng.randint(16, max(17, h - ph - 16))

        src_mask = np.zeros((h, w), dtype=np.uint8)
        cv2.ellipse(src_mask, (sx + pw // 2, sy + ph // 2), (pw // 2, ph // 2), 0, 0, 360, 255, -1)

        patch = rgb[sy : sy + ph, sx : sx + pw].copy()
        pmask = src_mask[sy : sy + ph, sx : sx + pw].copy()
        if transform_mode == "rotated_scaled":
            ang = rng.choice([-25, -15, 15, 25, 35])
            sc = rng.uniform(0.85, 1.15)
            M = cv2.getRotationMatrix2D((pw / 2.0, ph / 2.0), ang, sc)
            patch = cv2.warpAffine(patch, M, (pw, ph), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
            pmask = cv2.warpAffine(pmask, M, (pw, ph), flags=cv2.INTER_NEAREST)

        alpha = cv2.GaussianBlur((pmask > 127).astype(np.float32), (9, 9), 2.0)[..., None]
        out = rgb.copy()
        roi = out[dy : dy + ph, dx : dx + pw].astype(np.float32)
        blended = (patch.astype(np.float32) * alpha + roi * (1.0 - alpha)).clip(0, 255).astype(np.uint8)
        out[dy : dy + ph, dx : dx + pw] = blended

        dst_mask = np.zeros((h, w), dtype=np.uint8)
        dst_mask[dy : dy + ph, dx : dx + pw] = (pmask > 127).astype(np.uint8) * 255
        union_mask = np.maximum(src_mask, dst_mask)

        stem = f"cm_{transform_mode}_{idx:04d}"
        im_p = COPYMOVE_DIR / "images" / f"{stem}.jpg"
        Image.fromarray(out).save(im_p, format="JPEG", quality=rng.choice([95, 88, 78]))
        u_p = COPYMOVE_DIR / "masks" / f"{stem}_union.png"
        s_p = COPYMOVE_DIR / "source_masks" / f"{stem}_src.png"
        d_p = COPYMOVE_DIR / "dest_masks" / f"{stem}_dst.png"
        Image.fromarray(union_mask).save(u_p)
        Image.fromarray(src_mask).save(s_p)
        Image.fromarray(dst_mask).save(d_p)
        records.append({
            "sample_id": stem,
            "label": 1,
            "subtype": f"copymove_{transform_mode}",
            "source_group_id": item["source_group_id"],
            "image_path": str(im_p),
            "mask_path": str(u_p),
            "source_mask_path": str(s_p),
            "dest_mask_path": str(d_p),
            "tamper_ratio": round(float((union_mask > 127).mean()), 6),
            "width": w,
            "height": h,
            "sha256": _sha256_file(im_p),
            "provenance_tier": "controlled_derived",
        })

    # Partition disjoint source items across subtypes
    idx_cursor = 0
    for k in range(n_per_type):
        if idx_cursor >= len(pool):
            break
        _emit_copymove(k, pool[idx_cursor], "rigid")
        idx_cursor += 1
    for k in range(n_per_type):
        if idx_cursor >= len(pool):
            break
        _emit_copymove(k, pool[idx_cursor], "rotated_scaled")
        idx_cursor += 1

    # Pasted text & collages
    for k in range(min(30, len(pool) - idx_cursor)):
        item = pool[idx_cursor]
        idx_cursor += 1
        rgb = _rgb(item["path"])
        h, w = rgb.shape[:2]
        im = Image.fromarray(rgb)
        draw = ImageDraw.Draw(im)
        box_w, box_h = max(140, w // 3), max(36, h // 10)
        x0 = rng.randint(12, max(13, w - box_w - 12))
        y0 = rng.randint(12, max(13, h - box_h - 12))
        draw.rectangle([x0, y0, x0 + box_w, y0 + box_h], fill=(245, 245, 240), outline=(25, 25, 25), width=2)
        draw.text((x0 + 10, y0 + 10), f"ALERT RECORD #{1000+k} VERIFIED", fill=(20, 20, 20))
        msk = np.zeros((h, w), dtype=np.uint8)
        msk[y0 : y0 + box_h, x0 : x0 + box_w] = 255
        stem = f"t_pasted_text_{k:04d}"
        im_p = COPYMOVE_DIR / "images" / f"{stem}.jpg"
        u_p = COPYMOVE_DIR / "masks" / f"{stem}_mask.png"
        im.save(im_p, format="JPEG", quality=90)
        Image.fromarray(msk).save(u_p)
        records.append({
            "sample_id": stem,
            "label": 1,
            "subtype": "pasted_text_overlay",
            "source_group_id": item["source_group_id"],
            "image_path": str(im_p),
            "mask_path": str(u_p),
            "source_mask_path": "",
            "dest_mask_path": "",
            "tamper_ratio": round(float((msk > 127).mean()), 6),
            "width": w,
            "height": h,
            "sha256": _sha256_file(im_p),
            "provenance_tier": "controlled_derived",
        })

    # Natural repeated-pattern / benign recompression controls (authentic label=0)
    w_csv = WHOLE_IMAGE_DIR / "metadata.csv"
    if w_csv.exists():
        w_rows = [
            r for r in csv.DictReader(w_csv.open(encoding="utf-8"))
            if int(r["label"]) == 0 and r["category"] in ("architecture", "nature", "products")
        ]
        rng.shuffle(w_rows)
        for k, wr in enumerate(w_rows[:40]):
            src_p = WHOLE_IMAGE_DIR / "images" / wr["dest_filename"]
            if not src_p.exists():
                continue
            rgb = _rgb(src_p)
            h, w = rgb.shape[:2]
            if max(h, w) > 1024:
                s = 1024.0 / max(h, w)
                rgb = cv2.resize(rgb, (int(round(w * s)), int(round(h * s))), interpolation=cv2.INTER_AREA)
                h, w = rgb.shape[:2]
            # Mild benign crop + JPEG recompress control
            if k % 2 == 0:
                ch, cw = int(h * 0.9), int(w * 0.9)
                rgb = rgb[(h - ch) // 2 : (h - ch) // 2 + ch, (w - cw) // 2 : (w - cw) // 2 + cw]
                h, w = rgb.shape[:2]
                sub = "benign_crop_jpeg_control"
            else:
                sub = "repeated_pattern_natural_control"
            stem = f"t_ctrl_{sub}_{k:04d}"
            im_p = COPYMOVE_DIR / "images" / f"{stem}.jpg"
            Image.fromarray(rgb).save(im_p, format="JPEG", quality=rng.choice([85, 72]))
            records.append({
                "sample_id": stem,
                "label": 0,
                "subtype": sub,
                "source_group_id": f"arena_real_{Path(wr['dest_filename']).stem}",
                "image_path": str(im_p),
                "mask_path": "",
                "source_mask_path": "",
                "dest_mask_path": "",
                "tamper_ratio": 0.0,
                "width": w,
                "height": h,
                "sha256": _sha256_file(im_p),
                "provenance_tier": "controlled_derived",
            })

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] Copy-move & Case T controls: {len(records)} rows")
    return meta_csv


def build_background_benchmark() -> Path:
    """Build Case B cohort: real MagicBrush background edits + controlled cutout composites
    (with foreground, background, and 15px boundary band masks) + shallow DoF / relight controls.
    """
    meta_csv = BACKGROUND_BENCH_DIR / "metadata.csv"
    if meta_csv.exists() and sum(1 for _ in meta_csv.open(encoding="utf-8")) > 100:
        return meta_csv

    (BACKGROUND_BENCH_DIR / "images").mkdir(parents=True, exist_ok=True)
    (BACKGROUND_BENCH_DIR / "bg_masks").mkdir(parents=True, exist_ok=True)
    (BACKGROUND_BENCH_DIR / "fg_masks").mkdir(parents=True, exist_ok=True)
    (BACKGROUND_BENCH_DIR / "boundary_masks").mkdir(parents=True, exist_ok=True)

    records: list[dict[str, Any]] = []
    # 1. Include MagicBrush background edits + authentic sources
    mb_csv = MAGICBRUSH_DIR / "metadata.csv"
    if mb_csv.exists():
        for r in csv.DictReader(mb_csv.open(encoding="utf-8")):
            if r["edit_subtype"] in ("background_edit", "authentic_source"):
                tgt = Path(r["target_path"])
                msk = Path(r["mask_path"]) if r["mask_path"] else None
                h, w = int(r["height"]), int(r["width"])
                if msk and msk.exists():
                    bg_m = cv2.imread(str(msk), cv2.IMREAD_GRAYSCALE)
                    fg_m = 255 - bg_m
                    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
                    bnd_m = cv2.morphologyEx(bg_m, cv2.MORPH_GRADIENT, k)
                else:
                    bg_m = np.zeros((h, w), dtype=np.uint8)
                    fg_m = np.full((h, w), 255, dtype=np.uint8)
                    bnd_m = np.zeros((h, w), dtype=np.uint8)
                stem = f"bg_mb_{r['sample_id']}"
                bg_p = BACKGROUND_BENCH_DIR / "bg_masks" / f"{stem}_bg.png"
                fg_p = BACKGROUND_BENCH_DIR / "fg_masks" / f"{stem}_fg.png"
                bd_p = BACKGROUND_BENCH_DIR / "boundary_masks" / f"{stem}_bnd.png"
                Image.fromarray(bg_m).save(bg_p)
                Image.fromarray(fg_m).save(fg_p)
                Image.fromarray(bnd_m).save(bd_p)
                records.append({
                    "sample_id": stem,
                    "label": int(r["label"]),
                    "bg_subtype": "ai_inpainted_bg" if int(r["label"]) == 1 else "authentic_clean_bg",
                    "source_group_id": r["source_group_id"],
                    "image_path": str(tgt),
                    "reference_path": r["source_path"],
                    "bg_mask_path": str(bg_p),
                    "fg_mask_path": str(fg_p),
                    "boundary_mask_path": str(bd_p),
                    "bg_area_ratio": round(float((bg_m > 127).mean()), 6),
                    "width": w,
                    "height": h,
                    "sha256": r["target_sha256"],
                    "provenance_tier": "public_curated",
                })

    # 2. Controlled cutout-composite & shallow DoF / relight controls using SAGI-D paired masks
    sagid_csv = PARTIAL_AI_DIR / "metadata.csv"
    if sagid_csv.exists():
        s_rows = [
            r for r in csv.DictReader(sagid_csv.open(encoding="utf-8"))
            if int(r["label"]) == 1 and r["mask_exists"] == "True"
            and 0.12 <= float(r["mask_tamper_coverage"] or 0.0) <= 0.55
        ]
        rng = random.Random(SEED + 22)
        rng.shuffle(s_rows)
        # Use pairs (A object foreground onto B background)
        clean_bgs = _load_clean_pool(120)
        rng.shuffle(clean_bgs)
        n_comp = min(50, len(s_rows), len(clean_bgs))
        for i in range(n_comp):
            sr = s_rows[i]
            orig_p = PARTIAL_AI_DIR / "source_originals" / sr["source_image_id"]
            msk_p = PARTIAL_AI_DIR / "masks" / sr["mask_filename"]
            bg_src = clean_bgs[i]
            if not (orig_p.exists() and msk_p.exists()):
                continue
            fg_rgb = _rgb(orig_p)
            h, w = fg_rgb.shape[:2]
            fg_mask_raw = cv2.imread(str(msk_p), cv2.IMREAD_GRAYSCALE)
            if fg_mask_raw.shape[:2] != (h, w):
                fg_mask_raw = cv2.resize(fg_mask_raw, (w, h), interpolation=cv2.INTER_NEAREST)
            fg_bin = (fg_mask_raw > 127).astype(np.uint8) * 255
            bg_bin = 255 - fg_bin

            # Soft boundary alpha to test hair/edge realism
            alpha = cv2.GaussianBlur(fg_bin.astype(np.float32) / 255.0, (7, 7), 1.5)[..., None]
            k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
            bnd_bin = cv2.morphologyEx(fg_bin, cv2.MORPH_GRADIENT, k)

            if i < 30:
                # Positive: cutout-and-composite background replacement
                new_bg = cv2.resize(_rgb(bg_src["path"]), (w, h), interpolation=cv2.INTER_AREA)
                comp = (fg_rgb.astype(np.float32) * alpha + new_bg.astype(np.float32) * (1.0 - alpha)).clip(0, 255).astype(np.uint8)
                sub = "cutout_composite_bg"
                lbl = 1
                save_bg_m = bg_bin
            else:
                # Negative control: genuine shallow DoF portrait bokeh OR natural exposure grading
                blurred_bg = cv2.GaussianBlur(fg_rgb, (21, 21), 5.0)
                if i % 2 == 0:
                    comp = (fg_rgb.astype(np.float32) * alpha + blurred_bg.astype(np.float32) * (1.0 - alpha)).clip(0, 255).astype(np.uint8)
                    sub = "dof_bokeh_negative_control"
                else:
                    comp = np.clip(fg_rgb.astype(np.float32) * 1.12 - 8.0, 0, 255).astype(np.uint8)
                    sub = "relight_exposure_negative_control"
                lbl = 0
                save_bg_m = np.zeros((h, w), dtype=np.uint8)

            stem = f"bg_ctrl_{sub}_{i:04d}"
            im_p = BACKGROUND_BENCH_DIR / "images" / f"{stem}.jpg"
            bg_p = BACKGROUND_BENCH_DIR / "bg_masks" / f"{stem}_bg.png"
            fg_p = BACKGROUND_BENCH_DIR / "fg_masks" / f"{stem}_fg.png"
            bd_p = BACKGROUND_BENCH_DIR / "boundary_masks" / f"{stem}_bnd.png"
            Image.fromarray(comp).save(im_p, format="JPEG", quality=90)
            Image.fromarray(save_bg_m).save(bg_p)
            Image.fromarray(fg_bin).save(fg_p)
            Image.fromarray(bnd_bin).save(bd_p)
            records.append({
                "sample_id": stem,
                "label": lbl,
                "bg_subtype": sub,
                "source_group_id": f"coco_sagid_{Path(sr['source_image_id']).stem}",
                "image_path": str(im_p),
                "reference_path": str(orig_p),
                "bg_mask_path": str(bg_p),
                "fg_mask_path": str(fg_p),
                "boundary_mask_path": str(bd_p),
                "bg_area_ratio": round(float((save_bg_m > 127).mean()), 6),
                "width": w,
                "height": h,
                "sha256": _sha256_file(im_p),
                "provenance_tier": "controlled_derived",
            })

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] Case B background benchmark: {len(records)} rows")
    return meta_csv


def build_outpainting_and_mixed() -> Path:
    """Build Case E cohort: border extension vs native crop/padding/canvas, real+AI collages,
    screenshot of AI, face+bg dual edits, and whole-AI hard negatives.
    """
    meta_csv = OUTPAINT_MIXED_DIR / "metadata.csv"
    if meta_csv.exists() and sum(1 for _ in meta_csv.open(encoding="utf-8")) > 100:
        return meta_csv

    (OUTPAINT_MIXED_DIR / "images").mkdir(parents=True, exist_ok=True)
    (OUTPAINT_MIXED_DIR / "masks").mkdir(parents=True, exist_ok=True)

    w_csv = WHOLE_IMAGE_DIR / "metadata.csv"
    w_rows = list(csv.DictReader(w_csv.open(encoding="utf-8")))
    real_rows = [r for r in w_rows if int(r["label"]) == 0]
    ai_rows = [r for r in w_rows if int(r["label"]) == 1]
    rng = random.Random(SEED + 33)
    rng.shuffle(real_rows)
    rng.shuffle(ai_rows)

    records: list[dict[str, Any]] = []

    # 1. Border extensions (label=1 outpainting) vs Pillarboxed/Canvas padding & native crop (label=0)
    for i in range(60):
        rr = real_rows[i]
        src_p = WHOLE_IMAGE_DIR / "images" / rr["dest_filename"]
        rgb = _rgb(src_p)
        rgb = cv2.resize(rgb, (768, 768), interpolation=cv2.INTER_AREA)
        h, w = rgb.shape[:2]

        if i < 30:
            # Synthesized border extension (left/right or top/bottom reflected + Telea inpainted noise texture)
            pad = rng.randint(96, 144)
            out = cv2.copyMakeBorder(rgb, 0, 0, pad, pad, cv2.BORDER_REFLECT_101)
            # Add slight diffusion-like grain/smoothing to outer band so it tests edge continuity
            band_mask = np.zeros((out.shape[0], out.shape[1]), dtype=np.uint8)
            band_mask[:, :pad] = 255
            band_mask[:, w + pad :] = 255
            ext_blur = cv2.GaussianBlur(out, (5, 5), 1.0)
            out[band_mask > 0] = ext_blur[band_mask > 0]
            sub = "border_extension_outpaint"
            lbl = 1
        elif i < 45:
            # Negative control: black/white canvas padding / letterboxing
            pad = 96
            color = (0, 0, 0) if i % 2 == 0 else (255, 255, 255)
            out = cv2.copyMakeBorder(rgb, 0, 0, pad, pad, cv2.BORDER_CONSTANT, value=color)
            band_mask = np.zeros((out.shape[0], out.shape[1]), dtype=np.uint8)
            sub = "padding_canvas_negative_control"
            lbl = 0
        else:
            # Negative control: clean 16:9 crop
            out = rgb[160:608, :, :]
            band_mask = np.zeros((out.shape[0], out.shape[1]), dtype=np.uint8)
            sub = "native_aspect_crop_negative_control"
            lbl = 0

        stem = f"e_{sub}_{i:04d}"
        im_p = OUTPAINT_MIXED_DIR / "images" / f"{stem}.jpg"
        mk_p = OUTPAINT_MIXED_DIR / "masks" / f"{stem}_mask.png"
        Image.fromarray(out).save(im_p, format="JPEG", quality=90)
        Image.fromarray(band_mask).save(mk_p)
        records.append({
            "sample_id": stem,
            "label": lbl,
            "e_subtype": sub,
            "is_mixed": 0,
            "source_group_id": f"arena_real_{Path(rr['dest_filename']).stem}",
            "image_path": str(im_p),
            "mask_path": str(mk_p),
            "width": out.shape[1],
            "height": out.shape[0],
            "sha256": _sha256_file(im_p),
            "provenance_tier": "controlled_derived",
        })

    # 2. Mixed real + AI collages & screenshots of AI
    for i in range(40):
        rr = real_rows[60 + i]
        ar = ai_rows[i]
        r_rgb = cv2.resize(_rgb(WHOLE_IMAGE_DIR / "images" / rr["dest_filename"]), (512, 512))
        a_rgb = cv2.resize(_rgb(WHOLE_IMAGE_DIR / "images" / ar["dest_filename"]), (512, 512))

        if i < 20:
            # Left real + Right AI collage
            canvas = np.concatenate([r_rgb[:, :256], a_rgb[:, 256:]], axis=1)
            msk = np.zeros((512, 512), dtype=np.uint8)
            msk[:, 256:] = 255
            sub = "real_plus_ai_collage"
            stem = f"e_{sub}_{i:04d}"
            im_p = OUTPAINT_MIXED_DIR / "images" / f"{stem}.png"
            mk_p = OUTPAINT_MIXED_DIR / "masks" / f"{stem}_mask.png"
            Image.fromarray(canvas).save(im_p)
            Image.fromarray(msk).save(mk_p)
            grp = f"mix_{Path(rr['dest_filename']).stem}_{Path(ar['dest_filename']).stem}"
        else:
            # Screenshot of AI image inside browser chrome frame
            im = Image.new("RGB", (680, 600), (242, 243, 247))
            draw = ImageDraw.Draw(im)
            draw.rectangle([0, 0, 680, 48], fill=(32, 33, 36))
            draw.ellipse([16, 16, 28, 28], fill=(237, 106, 94))
            draw.ellipse([36, 16, 48, 28], fill=(244, 191, 79))
            draw.ellipse([56, 16, 68, 28], fill=(97, 197, 84))
            draw.rectangle([90, 12, 590, 36], fill=(48, 49, 54))
            draw.text((104, 17), "https://social.example/post/image_preview", fill=(210, 210, 210))
            im.paste(Image.fromarray(a_rgb), (84, 68))
            msk = np.zeros((600, 680), dtype=np.uint8)
            msk[68:580, 84:596] = 255
            sub = "screenshot_of_ai"
            stem = f"e_{sub}_{i:04d}"
            im_p = OUTPAINT_MIXED_DIR / "images" / f"{stem}.png"
            mk_p = OUTPAINT_MIXED_DIR / "masks" / f"{stem}_mask.png"
            im.save(im_p)
            Image.fromarray(msk).save(mk_p)
            grp = f"arena_ai_{Path(ar['dest_filename']).stem}"

        records.append({
            "sample_id": stem,
            "label": 1,
            "e_subtype": sub,
            "is_mixed": 1,
            "source_group_id": grp,
            "image_path": str(im_p),
            "mask_path": str(mk_p),
            "width": im_p and Image.open(im_p).width,
            "height": im_p and Image.open(im_p).height,
            "sha256": _sha256_file(im_p),
            "provenance_tier": "controlled_derived",
        })

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] Case E outpainting/mixed: {len(records)} rows")
    return meta_csv


def build_reference_benchmark() -> Path:
    """Build Case R paired (questioned, reference) benchmark covering exact dupes, format conversion,
    benign compression/resize/crop/color, known edits, and high-similarity wrong references.
    """
    meta_csv = REFERENCE_BENCH_DIR / "metadata.csv"
    if meta_csv.exists() and sum(1 for _ in meta_csv.open(encoding="utf-8")) > 100:
        return meta_csv

    (REFERENCE_BENCH_DIR / "query").mkdir(parents=True, exist_ok=True)
    (REFERENCE_BENCH_DIR / "reference").mkdir(parents=True, exist_ok=True)
    records: list[dict[str, Any]] = []

    # 1. Known edits: paired SAGI-D + MagicBrush + IMD2020
    sagid_csv = PARTIAL_AI_DIR / "metadata.csv"
    s_rows = [r for r in csv.DictReader(sagid_csv.open(encoding="utf-8")) if int(r["label"]) == 1 and r["mask_exists"] == "True"]
    rng = random.Random(SEED + 44)
    rng.shuffle(s_rows)
    for i, sr in enumerate(s_rows[:60]):
        q_p = PARTIAL_AI_DIR / "images" / sr["image_id"]
        r_p = PARTIAL_AI_DIR / "source_originals" / sr["source_image_id"]
        m_p = PARTIAL_AI_DIR / "masks" / sr["mask_filename"]
        if not (q_p.exists() and r_p.exists()):
            continue
        records.append({
            "pair_id": f"r_sagid_{i:04d}",
            "pair_type": "known_local_edit_ai",
            "expected_verdict": "edited_relative_to_reference",
            "same_scene_truth": 1,
            "has_visible_diff_truth": 1,
            "source_group_id": f"coco_sagid_{Path(sr['source_image_id']).stem}",
            "questioned_path": str(q_p),
            "reference_path": str(r_p),
            "diff_mask_path": str(m_p),
            "provenance_tier": "public_curated",
        })

    # IMD2020 conventional known edits
    trad_rows = [r for r in csv.DictReader((TRAD_MANIP_DIR / "metadata.csv").open(encoding="utf-8")) if int(r["label"]) == 1 and r["source_original_present"] == "True"]
    rng.shuffle(trad_rows)
    for i, tr in enumerate(trad_rows[:40]):
        q_p = DATASETS_DIR.parent / tr["image_path"]
        r_p = DATASETS_DIR.parent / tr["source_original_path"]
        m_p = DATASETS_DIR.parent / tr["mask_path"]
        if not (q_p.exists() and r_p.exists()):
            continue
        records.append({
            "pair_id": f"r_imd20_{i:04d}",
            "pair_type": "known_local_edit_conv",
            "expected_verdict": "edited_relative_to_reference",
            "same_scene_truth": 1,
            "has_visible_diff_truth": 1,
            "source_group_id": f"imd20_auth_{Path(r_p).stem.split('_')[0]}",
            "questioned_path": str(q_p),
            "reference_path": str(r_p),
            "diff_mask_path": str(m_p),
            "provenance_tier": "public_curated",
        })

    # 2. Same-image benign derivatives + exact dupes + wrong references
    pool = _load_clean_pool(160)
    rng.shuffle(pool)
    for i in range(60):
        src = pool[i]
        rgb = _rgb(src["path"])
        h, w = rgb.shape[:2]
        ref_copy = REFERENCE_BENCH_DIR / "reference" / f"ref_{i:04d}.png"
        Image.fromarray(rgb).save(ref_copy, format="PNG")

        if i < 12:
            # Identical duplicate
            q_copy = REFERENCE_BENCH_DIR / "query" / f"q_identical_{i:04d}.png"
            shutil.copy2(ref_copy, q_copy)
            pt, verdict = "identical_duplicate", "no_visible_edit"
        elif i < 24:
            # Lossless WebP conversion
            q_copy = REFERENCE_BENCH_DIR / "query" / f"q_webp_{i:04d}.webp"
            Image.fromarray(rgb).save(q_copy, format="WEBP", lossless=True)
            pt, verdict = "format_conversion_lossless", "no_visible_edit"
        elif i < 42:
            # Benign JPEG Q55 / resize 0.7x / slight 8% crop / gamma shift
            q_rgb = cv2.resize(rgb, (int(w * 0.72), int(h * 0.72)), interpolation=cv2.INTER_AREA)
            if i % 2 == 1:
                ch, cw = int(q_rgb.shape[0] * 0.9), int(q_rgb.shape[1] * 0.9)
                q_rgb = q_rgb[(q_rgb.shape[0] - ch) // 2 : (q_rgb.shape[0] - ch) // 2 + ch, (q_rgb.shape[1] - cw) // 2 : (q_rgb.shape[1] - cw) // 2 + cw]
            q_rgb = np.clip(q_rgb.astype(np.float32) * 1.05, 0, 255).astype(np.uint8)
            q_copy = REFERENCE_BENCH_DIR / "query" / f"q_benign_{i:04d}.jpg"
            Image.fromarray(q_rgb).save(q_copy, format="JPEG", quality=60)
            pt, verdict = "benign_recompress_resize_crop", "no_visible_edit"
        else:
            # Wrong reference (different image)
            wrong = pool[(i + 65) % len(pool)]
            w_rgb = _rgb(wrong["path"])
            q_copy = REFERENCE_BENCH_DIR / "query" / f"q_wrongref_{i:04d}.jpg"
            Image.fromarray(w_rgb).save(q_copy, format="JPEG", quality=92)
            pt, verdict = "wrong_reference_unrelated_scene", "wrong_reference"

        records.append({
            "pair_id": f"r_ctrl_{i:04d}",
            "pair_type": pt,
            "expected_verdict": verdict,
            "same_scene_truth": 0 if pt == "wrong_reference_unrelated_scene" else 1,
            "has_visible_diff_truth": 0,
            "source_group_id": src["source_group_id"],
            "questioned_path": str(q_copy),
            "reference_path": str(ref_copy),
            "diff_mask_path": "",
            "provenance_tier": "controlled_derived",
        })

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] Case R reference benchmark: {len(records)} pairs")
    return meta_csv


def build_face_fullscene_and_whole_hard_negatives() -> tuple[Path, Path]:
    """Build Case F full-scene/multi-face + unaltered-face-on-replaced-bg controls,
    and Case W hard negative controls (screenshots, filters, upscales).
    """
    f_csv = FULLSCENE_FACES_DIR / "metadata.csv"
    if not f_csv.exists():
        (FULLSCENE_FACES_DIR / "images").mkdir(parents=True, exist_ok=True)
        # Collect multi-face / portrait scenes from SAGI-D originals using YuNet or OpenCV Haar face detector
        cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
        sagid_orig = sorted((PARTIAL_AI_DIR / "source_originals").glob("*.jpg"))
        w_rows = list(csv.DictReader((WHOLE_IMAGE_DIR / "metadata.csv").open(encoding="utf-8")))
        real_people = [WHOLE_IMAGE_DIR / "images" / r["dest_filename"] for r in w_rows if int(r["label"]) == 0 and r["category"] == "people"]
        ai_people = [WHOLE_IMAGE_DIR / "images" / r["dest_filename"] for r in w_rows if int(r["label"]) == 1 and r["category"] == "people"]

        face_records: list[dict[str, Any]] = []
        rng = random.Random(SEED + 55)
        donor_faces = sorted((FACE_MANIP_DIR / "images").glob("auth_wiki_*.jpg"))[:80]
        rng.shuffle(donor_faces)

        def _detect_faces(rgb: np.ndarray) -> list[tuple[int, int, int, int]]:
            yn_p = FACE_MANIP_DIR.parent / ".local" / "models" / "face_manipulation" / "yunet" / "face_detection_yunet_2023mar.onnx"
            if not yn_p.exists():
                yn_p = Path(r"D:\KalDrishti\model_testing_and_scoring\.local\models\face_manipulation\yunet\face_detection_yunet_2023mar.onnx")
            if yn_p.exists():
                h, w = rgb.shape[:2]
                det = cv2.FaceDetectorYN.create(str(yn_p), "", (w, h), score_threshold=0.55, nms_threshold=0.3, top_k=20)
                det.setInputSize((w, h))
                _, faces = det.detect(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
                if faces is not None:
                    out = []
                    for f in faces:
                        x, y, fw, fh = max(0, int(f[0])), max(0, int(f[1])), max(1, int(f[2])), max(1, int(f[3]))
                        if x + fw <= w and y + fh <= h and min(fw, fh) >= 36:
                            out.append((x, y, fw, fh))
                    if out:
                        return out
            gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
            boxes = cascade.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=5, minSize=(48, 48))
            return [(int(x), int(y), int(w), int(h)) for (x, y, w, h) in boxes] if len(boxes) else []

        # Authentic full-scene & multi-face scenes
        scenes_with_faces = []
        for p in real_people[:45] + sagid_orig[:120]:
            rgb = _rgb(p)
            if max(rgb.shape[:2]) > 1024:
                s = 1024.0 / max(rgb.shape[:2])
                rgb = cv2.resize(rgb, (int(round(rgb.shape[1] * s)), int(round(rgb.shape[0] * s))))
            boxes = _detect_faces(rgb)
            if boxes:
                scenes_with_faces.append((p, rgb, boxes))
            if len(scenes_with_faces) >= 48:
                break

        for idx, (p, rgb, boxes) in enumerate(scenes_with_faces):
            stem = f"fs_scene_{idx:04d}"
            # 0..19: pristine authentic full scenes (multi-face or single-face)
            if idx < 18:
                im_p = FULLSCENE_FACES_DIR / "images" / f"{stem}_auth.jpg"
                Image.fromarray(rgb).save(im_p, format="JPEG", quality=92)
                face_records.append({
                    "sample_id": f"{stem}_auth",
                    "label": 0,
                    "subtype": "multi_face_authentic" if len(boxes) >= 2 else "single_face_authentic",
                    "n_faces": len(boxes),
                    "face_boxes_json": json.dumps(boxes),
                    "manipulated_face_indices": "[]",
                    "source_group_id": f"fs_{p.stem}",
                    "image_path": str(im_p),
                    "provenance_tier": "controlled_derived",
                })
            elif idx < 34:
                # Local spliced face swap onto 1 face in the scene (leaves any other faces untouched!)
                donor = _rgb(donor_faces[idx % len(donor_faces)])
                x, y, fw, fh = boxes[0]
                d_rs = cv2.resize(donor, (fw, fh), interpolation=cv2.INTER_AREA)
                out = rgb.copy()
                m = np.zeros((fh, fw), dtype=np.float32)
                cv2.ellipse(m, (fw // 2, fh // 2), (int(fw * 0.42), int(fh * 0.46)), 0, 0, 360, 1.0, -1)
                m = cv2.GaussianBlur(m, (9, 9), 2.5)[..., None]
                out[y : y + fh, x : x + fw] = (d_rs * m + out[y : y + fh, x : x + fw] * (1.0 - m)).clip(0, 255).astype(np.uint8)
                im_p = FULLSCENE_FACES_DIR / "images" / f"{stem}_swap.jpg"
                Image.fromarray(out).save(im_p, format="JPEG", quality=88)
                face_records.append({
                    "sample_id": f"{stem}_swap",
                    "label": 1,
                    "subtype": "multi_face_one_altered" if len(boxes) >= 2 else "fullscene_face_swap",
                    "n_faces": len(boxes),
                    "face_boxes_json": json.dumps(boxes),
                    "manipulated_face_indices": "[0]",
                    "source_group_id": f"fs_{p.stem}",
                    "image_path": str(im_p),
                    "provenance_tier": "controlled_derived",
                })
            else:
                # Cross-category control: unaltered face on blurred/recolored/cutout background (label=0 for F!)
                h, w = rgb.shape[:2]
                bg = cv2.GaussianBlur(rgb, (31, 31), 9.0)
                out = bg.copy()
                for (x, y, fw, fh) in boxes:
                    # Keep head & shoulder elliptical region intact
                    y0, y1 = max(0, y - fh // 4), min(h, y + int(fh * 1.4))
                    x0, x1 = max(0, x - fw // 4), min(w, x + int(fw * 1.25))
                    out[y0:y1, x0:x1] = rgb[y0:y1, x0:x1]
                im_p = FULLSCENE_FACES_DIR / "images" / f"{stem}_bg_ctrl.jpg"
                Image.fromarray(out).save(im_p, format="JPEG", quality=90)
                face_records.append({
                    "sample_id": f"{stem}_bg_ctrl",
                    "label": 0,
                    "subtype": "unaltered_face_replaced_bg_control",
                    "n_faces": len(boxes),
                    "face_boxes_json": json.dumps(boxes),
                    "manipulated_face_indices": "[]",
                    "source_group_id": f"fs_{p.stem}",
                    "image_path": str(im_p),
                    "provenance_tier": "controlled_derived",
                })

        # Add full-scene AI synthetic portraits (Arena)
        for j, ap in enumerate(ai_people[:20]):
            rgb = _rgb(ap)
            boxes = _detect_faces(rgb)
            face_records.append({
                "sample_id": f"fs_ai_portrait_{j:04d}",
                "label": 1,
                "subtype": "full_synthetic_portrait",
                "n_faces": len(boxes),
                "face_boxes_json": json.dumps(boxes),
                "manipulated_face_indices": json.dumps(list(range(len(boxes)))),
                "source_group_id": f"arena_ai_{ap.stem}",
                "image_path": str(ap),
                "provenance_tier": "public_curated",
            })

        with f_csv.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(face_records[0].keys()))
            w.writeheader()
            w.writerows(face_records)
        print(f"[acquire] Case F full-scene faces: {len(face_records)} rows")

    # Case W Hard Negatives (screenshot_real, filter_real, upscaled_real)
    w_hard_csv = WHOLE_HARD_NEG_DIR / "metadata.csv"
    if not w_hard_csv.exists():
        (WHOLE_HARD_NEG_DIR / "images").mkdir(parents=True, exist_ok=True)
        w_rows = [r for r in csv.DictReader((WHOLE_IMAGE_DIR / "metadata.csv").open(encoding="utf-8")) if int(r["label"]) == 0]
        rng = random.Random(SEED + 66)
        rng.shuffle(w_rows)
        hard_recs = []
        for idx, r in enumerate(w_rows[:60]):
            src_p = WHOLE_IMAGE_DIR / "images" / r["dest_filename"]
            rgb = _rgb(src_p)
            if max(rgb.shape[:2]) > 960:
                s = 960.0 / max(rgb.shape[:2])
                rgb = cv2.resize(rgb, (int(round(rgb.shape[1] * s)), int(round(rgb.shape[0] * s))))
            mode = ["screenshot_real", "camera_filter_real", "ai_upscale_sim_real"][idx % 3]
            if mode == "screenshot_real":
                im = Image.new("RGB", (rgb.shape[1] + 40, rgb.shape[0] + 64), (245, 245, 245))
                ImageDraw.Draw(im).rectangle([0, 0, im.width, 36], fill=(38, 39, 43))
                im.paste(Image.fromarray(rgb), (20, 46))
                out_p = WHOLE_HARD_NEG_DIR / "images" / f"whn_{mode}_{idx:04d}.png"
                im.save(out_p)
            elif mode == "camera_filter_real":
                # Warm vintage color grading + subtle vignette
                arr = rgb.astype(np.float32)
                arr[..., 0] = np.clip(arr[..., 0] * 1.08 + 6, 0, 255)
                arr[..., 2] = np.clip(arr[..., 2] * 0.90, 0, 255)
                out_p = WHOLE_HARD_NEG_DIR / "images" / f"whn_{mode}_{idx:04d}.jpg"
                Image.fromarray(arr.astype(np.uint8)).save(out_p, quality=88)
            else:
                # Downsample then Lanczos 2x upscale + unsharp mask (classical super-res stress test)
                sm = cv2.resize(rgb, (rgb.shape[1] // 2, rgb.shape[0] // 2), interpolation=cv2.INTER_AREA)
                up = cv2.resize(sm, (rgb.shape[1], rgb.shape[0]), interpolation=cv2.INTER_LANCZOS4)
                im = Image.fromarray(up).filter(ImageFilter.UnsharpMask(radius=1.5, percent=120, threshold=3))
                out_p = WHOLE_HARD_NEG_DIR / "images" / f"whn_{mode}_{idx:04d}.png"
                im.save(out_p)
            hard_recs.append({
                "sample_id": out_p.stem,
                "label": 0,
                "hard_negative_type": mode,
                "source_group_id": f"arena_real_{Path(r['dest_filename']).stem}",
                "image_path": str(out_p),
                "sha256": _sha256_file(out_p),
                "provenance_tier": "controlled_derived",
            })
        with w_hard_csv.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(hard_recs[0].keys()))
            w.writeheader()
            w.writerows(hard_recs)
        print(f"[acquire] Case W hard negatives: {len(hard_recs)} rows")

    return f_csv, w_hard_csv


def build_provenance_c2pa_derivatives() -> Path:
    """Index official 121 C2PA files + paired sidecars + stripped/recompressed/broken derivatives."""
    meta_csv = PROVENANCE_C2PA_DIR / "case_v_manifest.csv"
    if meta_csv.exists():
        return meta_csv

    deriv_dir = PROVENANCE_C2PA_DIR / "derivatives"
    deriv_dir.mkdir(parents=True, exist_ok=True)
    official = list_official_c2pa_test_assets()

    # Probe all official assets via c2pa-service.js first
    probe_items = []
    for i, p in enumerate(official):
        # Detect matching sidecar (.c2pa with same stem)
        sidecar = p.with_suffix(".c2pa")
        probe_items.append({
            "asset_id": f"off_{i:04d}",
            "asset_path": str(p),
            "sidecar_path": str(sidecar) if sidecar.exists() else None,
        })
    res_map = run_c2pa_batch(probe_items)

    records: list[dict[str, Any]] = []
    trusted_or_valid_paths: list[tuple[Path, str]] = []
    for i, p in enumerate(official):
        aid = f"off_{i:04d}"
        s = summarize_c2pa_result(res_map[aid])
        sidecar = p.with_suffix(".c2pa")
        is_sidecar = sidecar.exists()
        if s["c2pa_state"] in ("trusted", "valid") and p.suffix.lower() in (".jpg", ".jpeg", ".png"):
            trusted_or_valid_paths.append((p, s["c2pa_state"]))
        records.append({
            "sample_id": aid,
            "asset_path": str(p),
            "sidecar_path": str(sidecar) if is_sidecar else "",
            "expected_bucket": s["c2pa_state"],
            "manifest_channel": "sidecar" if is_sidecar else ("embedded" if s["embedded"] else s["origin_class"]),
            "source_group_id": f"c2pa_{p.stem}",
            "sha256": _sha256_file(p),
            "provenance_tier": "public_official_c2pa",
        })

    # Generate stripped, recompressed, and corrupted JUMBF derivatives from valid/trusted JPEGs/PNGs
    for k, (src_p, orig_state) in enumerate(trusted_or_valid_paths[:10]):
        try:
            rgb = _rgb(src_p)
            stripped_p = deriv_dir / f"stripped_{k:02d}_{src_p.stem}.jpg"
            Image.fromarray(rgb).save(stripped_p, format="JPEG", quality=92)
            records.append({
                "sample_id": f"deriv_strip_{k:02d}",
                "asset_path": str(stripped_p),
                "sidecar_path": "",
                "expected_bucket": "no_manifest_stripped",
                "manifest_channel": "stripped",
                "source_group_id": f"c2pa_{src_p.stem}",
                "sha256": _sha256_file(stripped_p),
                "provenance_tier": "controlled_derived",
            })
        except Exception:
            pass

        # Byte-corrupted manifest copy (preserve JPEG header, corrupt middle bytes containing JUMBF)
        raw = bytearray(src_p.read_bytes())
        if len(raw) > 2048:
            mid = min(len(raw) - 512, 1024)
            for b in range(mid, mid + 32):
                raw[b] ^= 0xFF
            bad_p = deriv_dir / f"corrupt_{k:02d}{src_p.suffix}"
            bad_p.write_bytes(raw)
            records.append({
                "sample_id": f"deriv_corrupt_{k:02d}",
                "asset_path": str(bad_p),
                "sidecar_path": "",
                "expected_bucket": "invalid_or_corrupt",
                "manifest_channel": "corrupted_embedded",
                "source_group_id": f"c2pa_{src_p.stem}",
                "sha256": _sha256_file(bad_p),
                "provenance_tier": "controlled_derived",
            })

    # Unsupported / parser edge cases (minimal valid BMP + malformed 128-byte file)
    bmp_p = deriv_dir / "unsupported_minimal.bmp"
    Image.new("RGB", (64, 64), (120, 140, 160)).save(bmp_p, format="BMP")
    records.append({
        "sample_id": "deriv_unsupported_bmp",
        "asset_path": str(bmp_p),
        "sidecar_path": "",
        "expected_bucket": "unsupported_format",
        "manifest_channel": "unsupported",
        "source_group_id": "c2pa_synth_bmp",
        "sha256": _sha256_file(bmp_p),
        "provenance_tier": "controlled_derived",
    })
    bad_bin = deriv_dir / "malformed_corrupt.jpg"
    bad_bin.write_bytes(b"\xff\xd8\xff\xe0CORRUPT_EMPTY_STREAM")
    records.append({
        "sample_id": "deriv_parser_failure",
        "asset_path": str(bad_bin),
        "sidecar_path": "",
        "expected_bucket": "parser_failure",
        "manifest_channel": "corrupt_file",
        "source_group_id": "c2pa_synth_corrupt",
        "sha256": _sha256_file(bad_bin),
        "provenance_tier": "controlled_derived",
    })

    # Add 20 Arena AI images + 20 Arena real photos (without manifest / checking accidental manifest)
    w_rows = list(csv.DictReader((WHOLE_IMAGE_DIR / "metadata.csv").open(encoding="utf-8")))
    for r in w_rows[:15] + [x for x in w_rows if int(x["label"]) == 0][:15]:
        p = WHOLE_IMAGE_DIR / "images" / r["dest_filename"]
        records.append({
            "sample_id": f"c2pa_w_{Path(r['dest_filename']).stem}",
            "asset_path": str(p),
            "sidecar_path": "",
            "expected_bucket": "no_manifest_ai" if int(r["label"]) == 1 else "no_manifest_camera",
            "manifest_channel": "absent",
            "source_group_id": f"arena_{Path(r['dest_filename']).stem}",
            "sha256": r["sha256"],
            "provenance_tier": "public_curated",
        })

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] Case V C2PA manifest: {len(records)} rows")
    return meta_csv


def build_case_c_ai_caption_controls() -> Path:
    """Build Case C controls for AI illustrations accurately vs misleadingly captioned, plus OCR sign swaps."""
    meta_csv = CONTEXT_AI_CAPTIONS_DIR / "metadata.csv"
    if meta_csv.exists():
        return meta_csv

    (CONTEXT_AI_CAPTIONS_DIR / "images").mkdir(parents=True, exist_ok=True)
    w_rows = [r for r in csv.DictReader((WHOLE_IMAGE_DIR / "metadata.csv").open(encoding="utf-8")) if int(r["label"]) == 1]
    rng = random.Random(SEED + 77)
    rng.shuffle(w_rows)
    records = []
    # Pair AI art/scene images with accurate synthetic descriptions vs misleading news-photo claims
    cat_desc = {
        "art": ("Digital AI illustration depicting stylized artwork generated synthetically.", "Authentic archival oil painting photographed inside the Louvre Museum in 1987."),
        "nature": ("AI-generated landscape render created using a modern diffusion model.", "Reuters field photograph of a national park taken by a photojournalist."),
        "people": ("Synthetically generated digital portrait of a fictional person.", "Associated Press portrait of a parliament minister during Tuesday session."),
        "architecture": ("Computer-generated architectural visualization image.", "Municipal inspection photograph of downtown bridge construction in Chicago."),
        "products": ("AI-rendered commercial product studio mockup.", "Crime-scene evidence photograph released by local police department."),
        "food": ("Synthetic AI-generated food illustration.", "Health inspector photograph from a restaurant audit report."),
    }
    for i, r in enumerate(w_rows[:48]):
        p = WHOLE_IMAGE_DIR / "images" / r["dest_filename"]
        cat = r["category"] if r["category"] in cat_desc else "art"
        acc_cap, mis_cap = cat_desc[cat]
        is_mis = i % 2 == 1
        records.append({
            "sample_id": f"cv_ai_ctrl_{i:04d}",
            "image_path": str(p),
            "caption": mis_cap if is_mis else acc_cap,
            "label": 1 if is_mis else 0,
            "subtype": "ai_image_misleading_news_caption" if is_mis else "ai_image_accurate_synthetic_caption",
            "source_group_id": f"arena_ai_{Path(r['dest_filename']).stem}",
            "sha256": r["sha256"],
            "provenance_tier": "controlled_derived",
        })

    # OCR-sensitive sign swap pairs (truthful vs contradicted text)
    for k in range(20):
        is_mis = k % 2 == 1
        im = Image.new("RGB", (640, 420), (230, 236, 240))
        draw = ImageDraw.Draw(im)
        city_true, city_false = [("BERLIN", "TOKYO"), ("CHICAGO", "MIAMI"), ("MADRID", "OSLO"), ("SEOUL", "CAIRO")][k % 4]
        draw.rectangle([120, 120, 520, 290], fill=(22, 48, 86), outline=(255, 255, 255), width=4)
        draw.text((195, 190), f"WELCOME TO {city_true} STATION", fill=(255, 255, 255))
        out_p = CONTEXT_AI_CAPTIONS_DIR / "images" / f"cv_ocr_{k:04d}.png"
        im.save(out_p)
        cap = (
            f"A station sign reading Welcome to {city_false} Station hangs in the terminal."
            if is_mis
            else f"A station sign reading Welcome to {city_true} Station hangs in the terminal."
        )
        records.append({
            "sample_id": f"cv_ocr_{k:04d}",
            "image_path": str(out_p),
            "caption": cap,
            "label": 1 if is_mis else 0,
            "subtype": "ocr_sign_contradiction" if is_mis else "ocr_sign_consistent",
            "source_group_id": f"ocr_ctrl_{k:04d}",
            "sha256": _sha256_file(out_p),
            "provenance_tier": "controlled_derived",
        })

    with meta_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f"[acquire] Case C AI/OCR caption controls: {len(records)} rows")
    return meta_csv


def acquire_all() -> dict[str, str]:
    out: dict[str, str] = {}
    if list((HF_STAGING / "MagicBrush").glob("*.parquet")):
        out["magicbrush"] = str(extract_magicbrush())
    if list((HF_STAGING / "TinyGenImage").glob("*.parquet")):
        out["tiny_genimage"] = str(extract_tiny_genimage())
    if list((HF_STAGING / "OpenSDI").glob("*.parquet")):
        out["opensdi"] = str(extract_opensdi_curated())
    if list((HF_STAGING / "CasiaV2").glob("*.parquet")):
        out["casia_v2"] = str(extract_casia_v2_curated())

    out["copymove_controlled"] = str(build_controlled_copymove_and_conventional())
    out["background_benchmark"] = str(build_background_benchmark())
    out["outpainting_mixed"] = str(build_outpainting_and_mixed())
    out["reference_benchmark"] = str(build_reference_benchmark())
    fs_p, whn_p = build_face_fullscene_and_whole_hard_negatives()
    out["face_fullscene"] = str(fs_p)
    out["whole_image_hard_negatives"] = str(whn_p)
    out["provenance_c2pa"] = str(build_provenance_c2pa_derivatives())
    out["context_ai_captions"] = str(build_case_c_ai_caption_controls())
    return out


if __name__ == "__main__":
    summary = acquire_all()
    print(json.dumps(summary, indent=2))
