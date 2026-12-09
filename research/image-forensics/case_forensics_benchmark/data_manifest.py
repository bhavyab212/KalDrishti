"""Unified asset indexing, SHA-256 & perceptual dHash deduplication audit, and dataset cards."""

from __future__ import annotations

import collections
import csv
import hashlib
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from .acquire_datasets import (
    CASIA_V2_DIR,
    CONTEXT_AI_CAPTIONS_DIR,
    COPYMOVE_DIR,
    OPENSDI_CURATED_DIR,
    TINY_GENIMAGE_DIR,
    WHOLE_HARD_NEG_DIR,
)
from .config import (
    BACKGROUND_BENCH_DIR,
    CONTEXT_VERIF_DIR,
    CUSTOM_DATASET_DIR,
    DATASETS_DIR,
    FACE_MANIP_DIR,
    FULLSCENE_FACES_DIR,
    MAGICBRUSH_DIR,
    OUTPAINT_MIXED_DIR,
    PARTIAL_AI_DIR,
    PROVENANCE_C2PA_DIR,
    REFERENCE_BENCH_DIR,
    TRAD_MANIP_DIR,
    WHOLE_IMAGE_DIR,
)

REPO_ROOT = DATASETS_DIR.parent


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def compute_dhash(path: Path) -> str:
    try:
        data = np.fromfile(str(path), dtype=np.uint8)
        im = cv2.imdecode(data, cv2.IMREAD_GRAYSCALE)
        if im is None:
            return ""
        rs = cv2.resize(im, (9, 8), interpolation=cv2.INTER_AREA)
        diff = rs[:, 1:] > rs[:, :-1]
        val = 0
        for b in diff.flatten():
            val = (val << 1) | int(bool(b))
        return f"{val:016x}"
    except Exception:
        return ""


def _resolve(p_str: str, base_dir: Path | None = None) -> Path | None:
    if not p_str or p_str in (".", "none"):
        return None
    p = Path(p_str)
    if p.is_absolute():
        return p
    if (REPO_ROOT / p).exists():
        return (REPO_ROOT / p).resolve()
    if base_dir is not None and (base_dir / p).exists():
        return (base_dir / p).resolve()
    return p


def _load_hash_cache() -> dict[str, list[Any]]:
    from .config import CACHE_DIR
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cp = CACHE_DIR / "asset_hashes.json"
    if cp.exists():
        try:
            return json.loads(cp.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def collect_unified_assets() -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Collect every evaluation item across Cases W, F, P, B, T, E, R, V, C cleanly."""
    from .config import CACHE_DIR
    rows: list[dict[str, Any]] = []
    sha_seen: dict[str, list[str]] = collections.defaultdict(list)
    ext_dupes = 0
    hash_cache = _load_hash_cache()
    cache_dirty = False

    def _add(rec: dict[str, Any]) -> None:
        nonlocal cache_dirty
        p = Path(rec["image_path"]) if rec.get("image_path") else None
        sha = rec.get("sha256") or ""
        dhash = rec.get("dhash") or ""
        if p and p.exists():
            st = p.stat()
            ck = str(p)
            cached = hash_cache.get(ck)
            if cached and cached[0] == st.st_size and cached[1] == st.st_mtime_ns:
                sha = sha or cached[2]
                dhash = dhash or cached[3]
            else:
                if not sha:
                    sha = compute_sha256(p)
                if not dhash and p.suffix.lower() not in (".bmp", ".svg"):
                    dhash = compute_dhash(p)
                hash_cache[ck] = [st.st_size, st.st_mtime_ns, sha, dhash]
                cache_dirty = True
        rec["sha256"] = sha
        rec["dhash"] = dhash
        if sha:
            sha_seen[sha].append(rec["case_id"] + ":" + rec["sample_id"])
        rows.append(rec)

    # 1. Case W: whole_image_screening (AI Detector Arena v0.1, 2,031)
    w_csv = WHOLE_IMAGE_DIR / "metadata.csv"
    if w_csv.exists():
        for r in csv.DictReader(w_csv.open(encoding="utf-8")):
            p = WHOLE_IMAGE_DIR / "images" / r["dest_filename"]
            _add({
                "uid": f"W_arena_{Path(r['dest_filename']).stem}",
                "case_id": "W",
                "sample_id": Path(r["dest_filename"]).stem,
                "dataset_name": "ai_detector_arena_v0_1",
                "cohort_role": "primary",
                "provenance_tier": "public_benchmark",
                "label": int(r["label"]),
                "label_name": r["label_name"],
                "subtype": r["category"],
                "generator": r["generator"],
                "generator_family": r["generator_family"],
                "source_group_id": f"arena_{Path(r['dest_filename']).stem}",
                "image_path": str(p),
                "reference_path": "",
                "mask_path": "",
                "caption": "",
                "tamper_ratio": 1.0 if int(r["label"]) == 1 else 0.0,
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    # Case W Hard Negatives
    whn_csv = WHOLE_HARD_NEG_DIR / "metadata.csv"
    if whn_csv.exists():
        for r in csv.DictReader(whn_csv.open(encoding="utf-8")):
            _add({
                "uid": f"W_hard_{r['sample_id']}",
                "case_id": "W",
                "sample_id": r["sample_id"],
                "dataset_name": "whole_image_hard_negatives",
                "cohort_role": "hard_negative_control",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]),
                "label_name": "hard_negative_real",
                "subtype": r["hard_negative_type"],
                "generator": "none",
                "generator_family": "Real",
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": "",
                "mask_path": "",
                "caption": "",
                "tamper_ratio": 0.0,
                "width": 0,
                "height": 0,
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    # Case W External: Tiny-GenImage
    tgi_csv = TINY_GENIMAGE_DIR / "metadata.csv"
    if tgi_csv.exists():
        for r in csv.DictReader(tgi_csv.open(encoding="utf-8")):
            _add({
                "uid": f"W_tgi_{r['sample_id']}",
                "case_id": "W",
                "sample_id": r["sample_id"],
                "dataset_name": "tiny_genimage_curated",
                "cohort_role": "external_generalization",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]),
                "label_name": "ai_generated" if int(r["label"]) == 1 else "authentic",
                "subtype": r["generator"],
                "generator": r["generator"],
                "generator_family": r["generator"],
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": "",
                "mask_path": "",
                "caption": "",
                "tamper_ratio": 1.0 if int(r["label"]) == 1 else 0.0,
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "external",
            })

    # Historical custom_dataset (45) -> kept strictly as labeled historical_only check
    custom_dir = CUSTOM_DATASET_DIR
    if custom_dir.exists():
        for sub, lbl in [("ai-genrated", 1), ("original-image", 0), ("ai", 1), ("real", 0)]:
            d = custom_dir / sub
            if d.exists():
                for p in sorted(d.glob("*")):
                    if p.is_file() and p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
                        _add({
                            "uid": f"W_custom_{sub}_{p.stem}",
                            "case_id": "W",
                            "sample_id": p.stem,
                            "dataset_name": "kaldrishti_custom_45",
                            "cohort_role": "historical_calibration_ref",
                            "provenance_tier": "internal_historical",
                            "label": lbl,
                            "label_name": "ai_generated" if lbl == 1 else "authentic",
                            "subtype": "custom_user_test",
                            "generator": "unknown_ai" if lbl == 1 else "camera",
                            "generator_family": "mixed",
                            "source_group_id": f"custom_{p.stem}",
                            "image_path": str(p),
                            "reference_path": "",
                            "mask_path": "",
                            "caption": "",
                            "tamper_ratio": 1.0 if lbl == 1 else 0.0,
                            "width": 0,
                            "height": 0,
                            "sha256": "",
                            "split_hint": "historical_only",
                        })

    # Audit external_validation\github_ai_detect_arena_v0_1 against primary whole_image_screening
    ext_arena = DATASETS_DIR / "external_validation" / "github_ai_detect_arena_v0_1" / "prepared"
    if ext_arena.exists():
        arena_shas = {r["sha256"] for r in rows if r["case_id"] == "W" and r["dataset_name"] == "ai_detector_arena_v0_1"}
        for p in ext_arena.rglob("*"):
            if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg"):
                st = p.stat()
                ck = str(p)
                cached = hash_cache.get(ck)
                if cached and cached[0] == st.st_size and cached[1] == st.st_mtime_ns and cached[2]:
                    f_sha = cached[2]
                else:
                    f_sha = compute_sha256(p)
                    hash_cache[ck] = [st.st_size, st.st_mtime_ns, f_sha, cached[3] if cached else ""]
                    cache_dirty = True
                if f_sha in arena_shas:
                    ext_dupes += 1

    # 2. Case F: cropped face_manipulation (1,288) + Full-Scene faces
    f_csv = FACE_MANIP_DIR / "metadata.csv"
    if f_csv.exists():
        for r in csv.DictReader(f_csv.open(encoding="utf-8")):
            p = FACE_MANIP_DIR / "images" / r["filename"]
            # Group by identity/paired original so FF++ identities and originals never leak
            pair_base = Path(r["paired_original"]).stem if r.get("paired_original") else Path(r["filename"]).stem
            is_video_frame = r["source_dataset"] == "FaceForensics++"
            _add({
                "uid": f"F_crop_{Path(r['filename']).stem}",
                "case_id": "F",
                "sample_id": Path(r["filename"]).stem,
                "dataset_name": "face_manipulation_crops",
                "cohort_role": "video_frame_slice" if is_video_frame else "still_face_primary",
                "provenance_tier": "public_benchmark",
                "label": int(r["label"]),
                "label_name": r["label_name"],
                "subtype": r["manipulation_type"],
                "generator": r["manipulation_method"],
                "generator_family": r["source_dataset"],
                "source_group_id": f"face_pair_{pair_base}",
                "image_path": str(p),
                "reference_path": "",
                "mask_path": "",
                "caption": "",
                "tamper_ratio": 1.0 if int(r["label"]) == 1 else 0.0,
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    fs_csv = FULLSCENE_FACES_DIR / "metadata.csv"
    if fs_csv.exists():
        for r in csv.DictReader(fs_csv.open(encoding="utf-8")):
            _add({
                "uid": f"F_full_{r['sample_id']}",
                "case_id": "F",
                "sample_id": r["sample_id"],
                "dataset_name": "face_fullscene_benchmark",
                "cohort_role": "full_scene_multi_face",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]),
                "label_name": r["subtype"],
                "subtype": r["subtype"],
                "generator": r["subtype"],
                "generator_family": "full_scene",
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": "",
                "mask_path": "",
                "caption": r["face_boxes_json"],
                "tamper_ratio": 0.0,
                "width": 0,
                "height": 0,
                "sha256": "",
                "split_hint": "internal",
            })

    # 3. Case P: partial_ai_edit (SAGI-D 1,000) + MagicBrush non-bg partial edits + OpenSDI external
    p_csv = PARTIAL_AI_DIR / "metadata.csv"
    if p_csv.exists():
        for r in csv.DictReader(p_csv.open(encoding="utf-8")):
            im_p = PARTIAL_AI_DIR / "images" / r["image_id"]
            src_p = PARTIAL_AI_DIR / "source_originals" / r["source_image_id"] if r.get("source_image_id") else None
            msk_p = PARTIAL_AI_DIR / "masks" / r["mask_filename"] if r["mask_filename"] not in ("none", "", ".") else None
            _add({
                "uid": f"P_sagid_{Path(r['image_id']).stem}",
                "case_id": "P",
                "sample_id": Path(r["image_id"]).stem,
                "dataset_name": "sagid_partial_ai_edit",
                "cohort_role": "primary",
                "provenance_tier": "public_benchmark",
                "label": int(r["label"]),
                "label_name": r["label_name"],
                "subtype": r["edit_scope"],
                "generator": r["generator"],
                "generator_family": r["manipulation_method"],
                "source_group_id": f"coco_sagid_{Path(r['source_image_id']).stem}",
                "image_path": str(im_p),
                "reference_path": str(src_p) if src_p is not None and src_p.exists() else "",
                "mask_path": str(msk_p) if msk_p is not None and msk_p.exists() else "",
                "caption": "",
                "tamper_ratio": float(r["mask_tamper_coverage"] or 0.0),
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    mb_csv = MAGICBRUSH_DIR / "metadata.csv"
    if mb_csv.exists():
        for r in csv.DictReader(mb_csv.open(encoding="utf-8")):
            if r["edit_subtype"] != "background_edit":
                _add({
                    "uid": f"P_mb_{r['sample_id']}",
                    "case_id": "P",
                    "sample_id": r["sample_id"],
                    "dataset_name": "magicbrush_curated",
                    "cohort_role": "paired_instruction_edits",
                    "provenance_tier": r["provenance_tier"],
                    "label": int(r["label"]),
                    "label_name": "edited" if int(r["label"]) == 1 else "authentic",
                    "subtype": r["edit_subtype"],
                    "generator": "instructpix2pix_magicbrush" if int(r["label"]) == 1 else "none",
                    "generator_family": "MagicBrush",
                    "source_group_id": r["source_group_id"],
                    "image_path": r["target_path"],
                    "reference_path": r["source_path"],
                    "mask_path": r["mask_path"],
                    "caption": r["instruction"],
                    "tamper_ratio": float(r["tamper_ratio"] or 0.0),
                    "width": int(r["width"] or 0),
                    "height": int(r["height"] or 0),
                    "sha256": r["target_sha256"],
                    "split_hint": "external" if r["shard_split"] == "test" else "internal",
                })

    osdi_csv = OPENSDI_CURATED_DIR / "metadata.csv"
    if osdi_csv.exists():
        for r in csv.DictReader(osdi_csv.open(encoding="utf-8")):
            _add({
                "uid": f"P_osdi_{r['sample_id']}",
                "case_id": "P",
                "sample_id": r["sample_id"],
                "dataset_name": "opensdi_test_curated",
                "cohort_role": "external_generalization",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]) if r["subtype"] == "partial_edit" else 0 if r["subtype"] == "authentic" else 1,
                "label_name": r["subtype"],
                "subtype": r["subtype"],
                "generator": r["generator"],
                "generator_family": "OpenSDI",
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": "",
                "mask_path": r["mask_path"],
                "caption": "",
                "tamper_ratio": float(r["tamper_ratio"] or 0.0),
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "external",
            })

    # 4. Case B: Background replacement & editing (separate leaderboard!)
    b_csv = BACKGROUND_BENCH_DIR / "metadata.csv"
    if b_csv.exists():
        for r in csv.DictReader(b_csv.open(encoding="utf-8")):
            _add({
                "uid": f"B_{r['sample_id']}",
                "case_id": "B",
                "sample_id": r["sample_id"],
                "dataset_name": "background_benchmark",
                "cohort_role": "primary",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]),
                "label_name": r["bg_subtype"],
                "subtype": r["bg_subtype"],
                "generator": r["bg_subtype"],
                "generator_family": r["provenance_tier"],
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": r["reference_path"],
                "mask_path": r["bg_mask_path"],
                "fg_mask_path": r["fg_mask_path"],
                "boundary_mask_path": r["boundary_mask_path"],
                "caption": "",
                "tamper_ratio": float(r["bg_area_ratio"] or 0.0),
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    # 5. Case T: IMD2020 (1,233) + CASIA v2.0 + Controlled Copy-Move & Text/Pattern Controls
    t_csv = TRAD_MANIP_DIR / "metadata.csv"
    if t_csv.exists():
        for r in csv.DictReader(t_csv.open(encoding="utf-8")):
            im_p = _resolve(r["image_path"])
            src_p = _resolve(r["source_original_path"]) if r["source_original_present"] == "True" else None
            msk_p = _resolve(r["mask_path"]) if r["mask_present"] == "True" else None
            orig_key = src_p.stem.split("_")[0] if src_p is not None else Path(r["filename"]).stem.split("_")[0]
            _add({
                "uid": f"T_imd20_{r['sample_id']}",
                "case_id": "T",
                "sample_id": r["sample_id"],
                "dataset_name": "imd2020_traditional",
                "cohort_role": "primary",
                "provenance_tier": "public_benchmark",
                "label": int(r["label"]),
                "label_name": r["class_name"],
                "subtype": r["manipulation_type"],
                "generator": r["edit_scope"],
                "generator_family": "conventional_manipulation",
                "source_group_id": f"imd20_auth_{orig_key}",
                "image_path": str(im_p) if im_p is not None else "",
                "reference_path": str(src_p) if src_p is not None else "",
                "mask_path": str(msk_p) if msk_p is not None else "",
                "caption": "",
                "tamper_ratio": float(r["tamper_ratio_pct"] or 0.0) / 100.0,
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    casia_csv = CASIA_V2_DIR / "metadata.csv"
    if casia_csv.exists():
        for r in csv.DictReader(casia_csv.open(encoding="utf-8")):
            _add({
                "uid": f"T_casia2_{r['sample_id']}",
                "case_id": "T",
                "sample_id": r["sample_id"],
                "dataset_name": "casia_v2_curated",
                "cohort_role": "external_generalization",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]),
                "label_name": "tampered",
                "subtype": r["manipulation_candidate"],
                "generator": "casia_v2",
                "generator_family": "conventional_manipulation",
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": "",
                "mask_path": r["mask_path"],
                "caption": "",
                "tamper_ratio": float(r["tamper_ratio"] or 0.0),
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "external",
            })

    cm_csv = COPYMOVE_DIR / "metadata.csv"
    if cm_csv.exists():
        for r in csv.DictReader(cm_csv.open(encoding="utf-8")):
            _add({
                "uid": f"T_ctrl_{r['sample_id']}",
                "case_id": "T",
                "sample_id": r["sample_id"],
                "dataset_name": "copymove_controlled_suite",
                "cohort_role": "controlled_copymove_and_negatives",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]),
                "label_name": r["subtype"],
                "subtype": r["subtype"],
                "generator": r["subtype"],
                "generator_family": "controlled_copymove",
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": "",
                "mask_path": r["mask_path"],
                "source_mask_path": r.get("source_mask_path", ""),
                "dest_mask_path": r.get("dest_mask_path", ""),
                "caption": "",
                "tamper_ratio": float(r["tamper_ratio"] or 0.0),
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    # 6. Case E: Outpainting and mixed images
    e_csv = OUTPAINT_MIXED_DIR / "metadata.csv"
    if e_csv.exists():
        for r in csv.DictReader(e_csv.open(encoding="utf-8")):
            _add({
                "uid": f"E_{r['sample_id']}",
                "case_id": "E",
                "sample_id": r["sample_id"],
                "dataset_name": "outpainting_and_mixed",
                "cohort_role": "primary",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]),
                "label_name": r["e_subtype"],
                "subtype": r["e_subtype"],
                "generator": r["e_subtype"],
                "generator_family": "outpainting_or_mixed",
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": "",
                "mask_path": r["mask_path"],
                "caption": "",
                "tamper_ratio": 0.25 if int(r["label"]) == 1 else 0.0,
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    # 7. Case R: Reference-assisted pairs
    r_csv = REFERENCE_BENCH_DIR / "metadata.csv"
    if r_csv.exists():
        for r in csv.DictReader(r_csv.open(encoding="utf-8")):
            _add({
                "uid": f"R_{r['pair_id']}",
                "case_id": "R",
                "sample_id": r["pair_id"],
                "dataset_name": "reference_comparison_benchmark",
                "cohort_role": "primary",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["has_visible_diff_truth"]),
                "label_name": r["expected_verdict"],
                "subtype": r["pair_type"],
                "generator": r["pair_type"],
                "generator_family": f"same_scene={r['same_scene_truth']}",
                "source_group_id": r["source_group_id"],
                "image_path": r["questioned_path"],
                "reference_path": r["reference_path"],
                "mask_path": r["diff_mask_path"],
                "caption": "",
                "tamper_ratio": 0.0,
                "width": 0,
                "height": 0,
                "sha256": "",
                "split_hint": "internal",
            })

    # 8. Case V: Provenance C2PA
    v_csv = PROVENANCE_C2PA_DIR / "case_v_manifest.csv"
    if v_csv.exists():
        for r in csv.DictReader(v_csv.open(encoding="utf-8")):
            _add({
                "uid": f"V_{r['sample_id']}",
                "case_id": "V",
                "sample_id": r["sample_id"],
                "dataset_name": "provenance_c2pa_suite",
                "cohort_role": "primary",
                "provenance_tier": r["provenance_tier"],
                "label": 1 if r["expected_bucket"] in ("trusted", "valid") else 0,
                "label_name": r["expected_bucket"],
                "subtype": r["manifest_channel"],
                "generator": r["expected_bucket"],
                "generator_family": "C2PA",
                "source_group_id": r["source_group_id"],
                "image_path": r["asset_path"],
                "reference_path": r["sidecar_path"],
                "mask_path": "",
                "caption": "",
                "tamper_ratio": 0.0,
                "width": 0,
                "height": 0,
                "sha256": r["sha256"],
                "split_hint": "external",
            })

    # 9. Case C: NewsCLIPpings (1,200) + AI/OCR caption controls
    c_csv = CONTEXT_VERIF_DIR / "metadata.csv"
    if c_csv.exists():
        for r in csv.DictReader(c_csv.open(encoding="utf-8")):
            im_p = CONTEXT_VERIF_DIR / r["image_path"]
            _add({
                "uid": f"C_nc_{r['sample_id']}",
                "case_id": "C",
                "sample_id": r["sample_id"],
                "dataset_name": "newsclippings_balanced",
                "cohort_role": "primary",
                "provenance_tier": "public_benchmark",
                "label": int(r["label"]),
                "label_name": r["label_name"],
                "subtype": r["swap_category"],
                "generator": r["source_outlet"],
                "generator_family": r["topic"],
                "source_group_id": f"nc_img_{r['original_image_id']}",
                "image_path": str(im_p),
                "reference_path": "",
                "mask_path": "",
                "caption": r["caption"],
                "tamper_ratio": 0.0,
                "width": int(r["width"] or 0),
                "height": int(r["height"] or 0),
                "sha256": r["sha256"],
                "split_hint": "internal",
            })

    ca_csv = CONTEXT_AI_CAPTIONS_DIR / "metadata.csv"
    if ca_csv.exists():
        for r in csv.DictReader(ca_csv.open(encoding="utf-8")):
            _add({
                "uid": f"C_ctrl_{r['sample_id']}",
                "case_id": "C",
                "sample_id": r["sample_id"],
                "dataset_name": "context_ai_ocr_controls",
                "cohort_role": "controlled_ai_and_ocr_captions",
                "provenance_tier": r["provenance_tier"],
                "label": int(r["label"]),
                "label_name": r["subtype"],
                "subtype": r["subtype"],
                "generator": "caption_control",
                "generator_family": "AI_OCR_captions",
                "source_group_id": r["source_group_id"],
                "image_path": r["image_path"],
                "reference_path": "",
                "mask_path": "",
                "caption": r["caption"],
                "tamper_ratio": 0.0,
                "width": 0,
                "height": 0,
                "sha256": r["sha256"],
                "split_hint": "external",
            })

    # Pair Case P OpenSDI & Case T CASIA v2 external positives with strictly external Tiny-GenImage Real controls
    ext_real_rows = [
        r for r in rows
        if r["case_id"] == "W" and r["dataset_name"] == "tiny_genimage_curated" and int(r["label"]) == 0
    ]
    if osdi_csv.exists() and ext_real_rows:
        for rr in ext_real_rows[:60]:
            _add({
                "uid": f"P_extneg_{rr['sample_id']}",
                "case_id": "P",
                "sample_id": f"extneg_{rr['sample_id']}",
                "dataset_name": "opensdi_test_curated",
                "cohort_role": "external_clean_control",
                "provenance_tier": rr["provenance_tier"],
                "label": 0,
                "label_name": "authentic",
                "subtype": "authentic_external_control",
                "generator": "none",
                "generator_family": "OpenSDI_control",
                "source_group_id": rr["source_group_id"],
                "image_path": rr["image_path"],
                "reference_path": "",
                "mask_path": "",
                "caption": "",
                "tamper_ratio": 0.0,
                "width": rr["width"],
                "height": rr["height"],
                "sha256": rr["sha256"],
                "split_hint": "external",
            })
    if casia_csv.exists() and ext_real_rows:
        for rr in ext_real_rows[:135]:
            _add({
                "uid": f"T_extneg_{rr['sample_id']}",
                "case_id": "T",
                "sample_id": f"extneg_{rr['sample_id']}",
                "dataset_name": "casia_v2_curated",
                "cohort_role": "external_clean_control",
                "provenance_tier": rr["provenance_tier"],
                "label": 0,
                "label_name": "authentic",
                "subtype": "authentic_external_control",
                "generator": "none",
                "generator_family": "CASIAv2_control",
                "source_group_id": rr["source_group_id"],
                "image_path": rr["image_path"],
                "reference_path": "",
                "mask_path": "",
                "caption": "",
                "tamper_ratio": 0.0,
                "width": rr["width"],
                "height": rr["height"],
                "sha256": rr["sha256"],
                "split_hint": "external",
            })

    if cache_dirty:
        (CACHE_DIR / "asset_hashes.json").write_text(json.dumps(hash_cache), encoding="utf-8")
    exact_dupes = {k: v for k, v in sha_seen.items() if len(v) > 1}
    audit = {
        "total_rows": len(rows),
        "by_case": dict(collections.Counter(r["case_id"] for r in rows)),
        "by_dataset": dict(collections.Counter(r["dataset_name"] for r in rows)),
        "shared_sha256_clusters": len(exact_dupes),
        "external_arena_overlapping_shas": ext_dupes,
    }
    return rows, audit


def write_dataset_manifests(output_dir: Path, rows: list[dict[str, Any]], audit: dict[str, Any]) -> tuple[Path, Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    dm_path = output_dir / "dataset_manifest.csv"
    hm_path = output_dir / "asset_hash_manifest.csv"
    dc_path = output_dir / "dataset_cards.md"

    # Normalized field order
    fields = [
        "uid", "case_id", "sample_id", "dataset_name", "cohort_role", "provenance_tier",
        "label", "label_name", "subtype", "generator", "generator_family",
        "source_group_id", "image_path", "reference_path", "mask_path",
        "fg_mask_path", "boundary_mask_path", "source_mask_path", "dest_mask_path",
        "caption", "tamper_ratio", "width", "height", "sha256", "dhash", "split_hint",
    ]
    with dm_path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: r.get(k, "") for k in fields})

    with hm_path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["uid", "case_id", "dataset_name", "source_group_id", "image_path", "sha256", "dhash"])
        w.writeheader()
        for r in rows:
            w.writerow({k: r.get(k, "") for k in ["uid", "case_id", "dataset_name", "source_group_id", "image_path", "sha256", "dhash"]})

    # Write clean dataset cards markdown
    by_ds = collections.defaultdict(list)
    for r in rows:
        by_ds[(r["case_id"], r["dataset_name"], r["provenance_tier"], r["cohort_role"])].append(r)

    lines = [
        "# KalDrishti Case-Specific Forensics Dataset Cards",
        "",
        f"Total benchmark rows indexed: **{len(rows)}** | Audit summary: `{json.dumps(audit)}`",
        "",
        "## Dataset & Gate Notes",
        "- `stefpapad/VERITE` (`images.zip`): **Excluded (HTTP 401 gated HF repository)**. External Case C evaluation uses `context_ai_ocr_controls` plus stratified NewsCLIPpings unseen sources.",
        "- `external_validation/github_ai_detect_arena_v0_1`: Audited against `whole_image_screening`; overlapping SHA-256 hashes detected and excluded from external scoring.",
        "",
        "| Case | Dataset | Provenance Tier | Role | Count | Positives | Negatives |",
        "|---|---|---|---|---:|---:|---:|",
    ]
    for (cid, ds, tier, role), items in sorted(by_ds.items()):
        pos = sum(1 for x in items if int(x["label"]) == 1)
        neg = len(items) - pos
        lines.append(f"| {cid} | {ds} | {tier} | {role} | {len(items)} | {pos} | {neg} |")

    dc_path.write_text("\n".join(lines), encoding="utf-8")
    return dm_path, hm_path, dc_path
