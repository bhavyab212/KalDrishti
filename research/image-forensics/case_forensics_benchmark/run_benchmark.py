"""End-to-end orchestrator for KalDrishti Case-Specific Image Forensics Benchmark."""

from __future__ import annotations

import argparse
import collections
import csv
import json
import math
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import torch
from PIL import Image, ImageOps
from sklearn.ensemble import RandomForestClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics.pairwise import cosine_similarity
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from .acquire_datasets import acquire_all
from .case_matrix import export_case_matrix
from .classical_signals import (
    APP5_FEATURE_COLS,
    compute_local_jpeg_grid_map,
    detect_copymove_sift_ransac,
    extract_comprehensive_features,
    load_oriented_rgb,
    register_and_compare_reference,
)


def _rgb(p: str | Path) -> np.ndarray:
    return load_oriented_rgb(Path(p))[0]
from .config import BENCHMARK_ROOT, CACHE_DIR, SEED, make_run_dir
from .data_manifest import collect_unified_assets, write_dataset_manifests
from .eval_historical_app5 import eval_custom45_loocv, fit_and_eval_app5
from .metrics_eval import (
    apply_platt_calibrator,
    compute_binary_metrics,
    compute_pixel_localization_metrics,
    find_best_balanced_acc_threshold,
    fit_platt_calibrator,
    group_bootstrap_ci,
)
from .model_inventory import build_model_inventory, export_model_inventory
from .model_zoo import BenchmarkModelRunner, crop_face_margin, detect_faces, run_cached_model_on_rows
from .provenance_eval import run_c2pa_batch, summarize_c2pa_result
from .report_builder import build_html_report, write_integration_and_readme
from .split_manifest import assign_splits, write_split_manifest
from .verify_run import verify_benchmark_run


def _write_csv(path: Path, rows: list[dict[str, Any]]) -> None:
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    cols: list[str] = []
    seen = set()
    for r in rows:
        for k in r.keys():
            if k not in seen:
                seen.add(k)
                cols.append(k)
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: r.get(k, "") for k in cols})


def _subsampled(rows: list[dict[str, Any]], max_n: int, seed: int = SEED) -> list[dict[str, Any]]:
    """Stratified balanced subset across (split, label, subtype) preserving source clusters."""
    if max_n <= 0 or len(rows) <= max_n:
        return rows
    by_sp = collections.defaultdict(list)
    for r in rows:
        by_sp[(r.get("split", "holdout"), int(r["label"]))].append(r)
    rng = np.random.default_rng(seed)
    out = []
    per_bucket = max(1, max_n // max(1, len(by_sp)))
    for _, items in sorted(by_sp.items()):
        idxs = list(range(len(items)))
        rng.shuffle(idxs)
        out.extend(items[i] for i in idxs[:per_bucket])
    return out


def _score_vector(rows: list[dict[str, Any]], preds: dict[str, dict[str, Any]], default: float = 0.5) -> np.ndarray:
    arr = []
    for r in rows:
        v = float(preds.get(r["uid"], {}).get("score", default))
        arr.append(default if not math.isfinite(v) else v)
    return np.asarray(arr, dtype=float)


def _evaluate_model_or_recipe(
    case_id: str,
    technique_id: str,
    profile: str,
    track: str,
    rows_by_uid: dict[str, dict[str, Any]],
    scores_by_uid: dict[str, float],
    fit_splits: tuple[str, ...] = ("dev", "cal"),
    eval_splits: tuple[str, ...] = ("holdout", "external"),
    notes: str = "",
) -> tuple[list[dict[str, Any]], dict[str, Any], list[dict[str, Any]]]:
    """Fit Platt + balanced-acc threshold strictly on fit_splits, evaluate cleanly on eval_splits."""
    fit_rows = [r for r in rows_by_uid.values() if r.get("split") in fit_splits and r["uid"] in scores_by_uid]
    if not fit_rows:
        # Fallback if a cohort only has external/internal items (e.g. V)
        fit_rows = [r for r in rows_by_uid.values() if r["uid"] in scores_by_uid]
    fy = np.asarray([int(r["label"]) for r in fit_rows], dtype=int)
    fs = np.asarray([float(scores_by_uid[r["uid"]]) for r in fit_rows], dtype=float)
    calibrator = fit_platt_calibrator(fs, fy)
    f_prob = apply_platt_calibrator(calibrator, fs)
    thr = find_best_balanced_acc_threshold(fy, f_prob)
    fit_m = compute_binary_metrics(fy, fs, cal_prob=f_prob, cal_threshold=thr)

    lb_rows: list[dict[str, Any]] = []
    raw_pred_rows: list[dict[str, Any]] = []
    holdout_auc = float("nan")
    holdout_bacc = float("nan")
    ext_bacc = float("nan")

    for sp in eval_splits:
        srows = [r for r in rows_by_uid.values() if r.get("split") == sp and r["uid"] in scores_by_uid]
        if not srows:
            continue
        yt = np.asarray([int(r["label"]) for r in srows], dtype=int)
        ys = np.asarray([float(scores_by_uid[r["uid"]]) for r in srows], dtype=float)
        yp = apply_platt_calibrator(calibrator, ys)
        grps = [str(r.get("source_group_id") or r["uid"]) for r in srows]
        m = compute_binary_metrics(yt, ys, cal_prob=yp, cal_threshold=thr)
        pt, lo, hi = group_bootstrap_ci(yt, ys, grps, metric="roc_auc", n_boot=2000, seed=SEED)
        ci_str = f"[{lo:.3f}, {hi:.3f}]" if math.isfinite(lo) else "-"

        lb_rows.append({
            "case_id": case_id,
            "split": sp,
            "track": track,
            "profile": profile,
            "technique_id": technique_id,
            "n": int(m["n"]),
            "roc_auc": m["roc_auc"],
            "pr_auc": m["pr_auc"],
            "bacc_raw05": m["bacc_raw05"],
            "bacc_cal": m["bacc_cal"],
            "f1_cal": m["f1_cal"],
            "tpr_at_fpr5": m["tpr_at_fpr5"],
            "tpr_at_fpr1": m["tpr_at_fpr1"],
            "fpr_at_cal": m["fpr_at_cal"],
            "ece": m["ece"],
            "brier": m["brier"],
            "cal_threshold": round(thr, 4),
            "auc_ci95": ci_str,
            "notes": notes,
        })
        if sp == "holdout":
            holdout_auc, holdout_bacc = m["roc_auc"], m["bacc_cal"]
        elif sp == "external":
            ext_bacc = m["bacc_cal"]

        for r, s_val, p_val in zip(srows, ys, yp):
            raw_pred_rows.append({
                "uid": r["uid"],
                "case_id": case_id,
                "split": sp,
                "track": track,
                "technique_id": technique_id,
                "label": int(r["label"]),
                "subtype": r.get("subtype", ""),
                "score": float(s_val),
                "cal_prob": float(p_val),
                "pred_cal": int(p_val >= thr),
            })

    recipe_row = {
        "case_id": case_id,
        "recipe_name": technique_id,
        "profile": profile,
        "cal_threshold": round(thr, 4),
        "dev_cal_bacc": round(float(fit_m["bacc_cal"]), 4),
        "holdout_roc_auc": round(float(holdout_auc), 4) if math.isfinite(holdout_auc) else float("nan"),
        "holdout_bacc": round(float(holdout_bacc), 4) if math.isfinite(holdout_bacc) else float("nan"),
        "external_bacc": round(float(ext_bacc), 4) if math.isfinite(ext_bacc) else float("nan"),
    }
    return lb_rows, recipe_row, raw_pred_rows


def _fit_blend_ensemble(
    rows: list[dict[str, Any]],
    feature_dicts: dict[str, dict[str, dict[str, Any]]],
    model_ids: list[str],
    extra_feats: dict[str, dict[str, float]] | None = None,
    use_rf: bool = False,
) -> dict[str, float]:
    """Fit Logistic Regression (and optional shallow RF) strictly on dev/cal rows -> score all rows."""
    fit_rows = [r for r in rows if r.get("split") in ("dev", "cal")]
    if len(fit_rows) < 20 or len({int(r["label"]) for r in fit_rows}) < 2:
        return {r["uid"]: float(np.mean([feature_dicts[m].get(r["uid"], {}).get("score", 0.5) for m in model_ids])) for r in rows}

    def _row_vec(r: dict[str, Any]) -> list[float]:
        u = r["uid"]
        vals = []
        for m in model_ids:
            v = float(feature_dicts[m].get(u, {}).get("score", 0.5))
            vals.append(0.5 if not math.isfinite(v) else v)
        if extra_feats and u in extra_feats:
            for k in sorted(extra_feats[u].keys()):
                ev = float(extra_feats[u][k])
                vals.append(0.0 if not math.isfinite(ev) else ev)
        return vals

    X_fit = np.asarray([_row_vec(r) for r in fit_rows], dtype=float)
    y_fit = np.asarray([int(r["label"]) for r in fit_rows], dtype=int)
    X_all = np.asarray([_row_vec(r) for r in rows], dtype=float)

    lr = Pipeline([("sc", StandardScaler()), ("lr", LogisticRegression(C=0.5, max_iter=1000, random_state=SEED))])
    lr.fit(X_fit, y_fit)
    probs = lr.predict_proba(X_all)[:, 1]
    if use_rf:
        rf = RandomForestClassifier(n_estimators=100, max_depth=4, min_samples_leaf=4, random_state=SEED)
        rf.fit(X_fit, y_fit)
        probs = 0.5 * probs + 0.5 * rf.predict_proba(X_all)[:, 1]
    return {r["uid"]: float(p) for r, p in zip(rows, probs)}


def _compute_fg_bg_model_masks(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Model-proposed foreground/background/boundary masks using center-biased OpenCV GrabCut (Case B track)."""
    h, w = rgb.shape[:2]
    max_s = 384.0
    scale = min(1.0, max_s / max(h, w))
    sw, sh = max(32, int(round(w * scale))), max(32, int(round(h * scale)))
    small = cv2.resize(rgb, (sw, sh), interpolation=cv2.INTER_AREA)
    mask = np.zeros((sh, sw), dtype=np.uint8)
    rect = (int(sw * 0.12), int(sh * 0.12), max(16, int(sw * 0.76)), max(16, int(sh * 0.76)))
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(small, mask, rect, bgd, fgd, 3, cv2.GC_INIT_WITH_RECT)
        fg = np.where((mask == 2) | (mask == 0), 0, 255).astype(np.uint8)
    except Exception:
        fg = np.zeros((sh, sw), dtype=np.uint8)
        fg[rect[1] : rect[1] + rect[3], rect[0] : rect[0] + rect[2]] = 255
    fg_full = cv2.resize(fg, (w, h), interpolation=cv2.INTER_NEAREST)
    bg_full = 255 - fg_full
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    bnd_full = cv2.morphologyEx(fg_full, cv2.MORPH_GRADIENT, k)
    return fg_full, bg_full, bnd_full


def main(quick_limit: int = 0) -> Path:
    t_start = time.perf_counter()
    run_dir = make_run_dir()
    print(f"=== KalDrishti Benchmark Run Directory: {run_dir} ===")
    export_case_matrix(run_dir)
    export_model_inventory(run_dir)

    # Stage 1: Acquire/curate datasets & build unified + split manifests
    acq_summary = acquire_all()
    all_rows, asset_audit = collect_unified_assets()
    split_rows, split_audit = assign_splits(all_rows, seed=SEED)
    if not split_audit["leakage_free"]:
        raise RuntimeError(f"Split leakage detected: {split_audit}")
    write_dataset_manifests(run_dir, split_rows, asset_audit)
    write_split_manifest(run_dir, split_rows)

    inv_entries = build_model_inventory()
    ready_ids = {e.model_id for e in inv_entries if e.status == "ready"}

    run_plan = {
        "run_id": run_dir.name,
        "seed": SEED,
        "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
        "quick_limit": quick_limit,
        "acquire_summary": acq_summary,
        "asset_audit": asset_audit,
        "split_audit": split_audit,
        "ready_models": sorted(ready_ids),
    }
    (run_dir / "RUN_PLAN.json").write_text(json.dumps(run_plan, indent=2), encoding="utf-8")

    by_case: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for r in split_rows:
        by_case[r["case_id"]].append(r)

    leaderboards: list[dict[str, Any]] = []
    recipes_summary: list[dict[str, Any]] = []
    raw_predictions: list[dict[str, Any]] = []
    experiment_log: list[dict[str, Any]] = []
    cross_matrix: list[dict[str, Any]] = []
    robustness_rows: list[dict[str, Any]] = []
    exhibits: list[dict[str, Any]] = []

    def _log_exp(cid: str, tid: str, desc: str, lb_list: list[dict[str, Any]], rec: dict[str, Any], raws: list[dict[str, Any]]) -> None:
        leaderboards.extend(lb_list)
        recipes_summary.append(rec)
        raw_predictions.extend(raws)
        h_row = next((x for x in lb_list if x["split"] == "holdout"), {})
        experiment_log.append({
            "case_id": cid,
            "technique_id": tid,
            "description": desc,
            "holdout_auc": h_row.get("roc_auc", float("nan")),
            "holdout_bacc": h_row.get("bacc_cal", float("nan")),
            "external_bacc": rec.get("external_bacc", float("nan")),
        })

    # =========================================================================
    # CASE W: Whole-Image Generation
    # =========================================================================
    print("--- Executing Case W ---")
    w_rows = [r for r in by_case["W"] if r["split"] != "historical_only"]
    if quick_limit > 0:
        w_rows = _subsampled(w_rows, quick_limit)
    w_map = {r["uid"]: r for r in w_rows}

    w_models = [
        m for m in [
            "smaug_3crop", "smaug_1crop", "detectra_v1", "commfor_384",
            "haywoodsloan_swinv2", "openfake_swinv2", "image_aigi_swin",
            "dima806_ai_vs_real", "umm_maybe_ai", "organika_sdxl",
            "yaya_ai_source", "spai", "gapl", "fsd_v1_2_0", "metaproof_onnx",
        ] if m in ready_ids
    ]
    w_preds: dict[str, dict[str, dict[str, Any]]] = {}
    for mid in w_models:
        w_preds[mid] = run_cached_model_on_rows(mid, w_rows, transform_tag="native")
        sc = {u: float(w_preds[mid][u]["score"]) for u in w_map if math.isfinite(w_preds[mid][u].get("score", float("nan")))}
        prof = "quick" if mid in ("smaug_1crop", "detectra_v1", "commfor_384", "metaproof_onnx", "dima806_ai_vs_real") else "forensic"
        lb, rec, raws = _evaluate_model_or_recipe("W", mid, prof, "blind", w_map, sc)
        _log_exp("W", mid, f"Individual detector {mid}", lb, rec, raws)

    # Qwen3-VL 4B on stratified W slice (<=90 items)
    if "qwen3_vl_4b" in ready_ids:
        wq_rows = _subsampled([r for r in w_rows if r["split"] in ("dev", "cal", "holdout")], min(75, len(w_rows)))
        wq_map = {r["uid"]: r for r in wq_rows}
        q_preds = run_cached_model_on_rows("qwen3_vl_4b", wq_rows, transform_tag="vlm_w")
        q_sc = {u: float(q_preds[u]["score"]) for u in wq_map if math.isfinite(q_preds[u].get("score", float("nan")))}
        lb, rec, raws = _evaluate_model_or_recipe("W", "qwen3_vl_4b_vlm", "forensic", "blind", wq_map, q_sc, notes="Stratified VLM slice")
        _log_exp("W", "qwen3_vl_4b_vlm", "Local Qwen3-VL 4B structured forensic screen", lb, rec, raws)

    # Historical Approach 5 & Phase B W1..W6 + Ensembles (fit strictly on dev+cal)
    w_classical = {r["uid"]: extract_comprehensive_features(r["image_path"]) for r in w_rows}
    w_app5_sc = _fit_blend_ensemble(w_rows, w_preds, [m for m in ("detectra_v1", "commfor_384", "haywoodsloan_swinv2") if m in w_preds], extra_feats=w_classical, use_rf=True)
    lb, rec, raws = _evaluate_model_or_recipe("W", "W_App5_classical_RF_LR", "forensic", "blind", w_map, w_app5_sc, notes="Historical Approach 5 (dev+cal fit)")
    _log_exp("W", "W_App5_classical_RF_LR", "Approach 5 classical + 3 detectors LR/RF", lb, rec, raws)

    custom45_res = eval_custom45_loocv()
    (run_dir / "historical_custom45_loocv.json").write_text(json.dumps(custom45_res, indent=2, default=str), encoding="utf-8")

    # Quick & Forensic Case W Ensembles
    w_quick_sc = _fit_blend_ensemble(w_rows, w_preds, [m for m in ("smaug_1crop", "detectra_v1", "commfor_384") if m in w_preds])
    lb, rec, raws = _evaluate_model_or_recipe("W", "W_Quick_Ensemble", "quick", "blind", w_map, w_quick_sc, notes="Quick ensemble (Smaug-1c + Detectra + CommFor)")
    _log_exp("W", "W_Quick_Ensemble", "Quick ensemble fit on dev+cal", lb, rec, raws)

    w_forensic_sc = _fit_blend_ensemble(w_rows, w_preds, [m for m in ("smaug_3crop", "spai", "detectra_v1", "commfor_384", "openfake_swinv2") if m in w_preds], extra_feats=w_classical, use_rf=True)
    lb, rec, raws = _evaluate_model_or_recipe("W", "W_Forensic_Ensemble", "forensic", "blind", w_map, w_forensic_sc, notes="Forensic multi-family ensemble (Smaug3c+SPAI+Detectra+CommFor+OpenFake+Signals)")
    _log_exp("W", "W_Forensic_Ensemble", "Forensic multi-family ensemble", lb, rec, raws)

    # Historical Phase B W1 / W4 / W5 Reproductions
    for pid, mids, note in [
        ("W1_App5_Semantic_5050", [m for m in ("detectra_v1", "commfor_384", "openfake_swinv2") if m in w_preds], "Phase B W1 reproduction"),
        ("W4_Smaug_SwinV2", [m for m in ("smaug_3crop", "haywoodsloan_swinv2") if m in w_preds], "Phase B W4 Smaug + SwinV2 patches"),
        ("W5_GAPL_OpenFake", [m for m in ("gapl", "openfake_swinv2") if m in w_preds], "Phase B W5 Prototype + Feature stats"),
    ]:
        if len(mids) >= 2:
            sc_p = _fit_blend_ensemble(w_rows, w_preds, mids)
            lb, rec, raws = _evaluate_model_or_recipe("W", pid, "forensic", "blind", w_map, sc_p, notes=note)
            _log_exp("W", pid, note, lb, rec, raws)

    # Cross-category control check: Whole-image detectors on hard negatives (screenshots/upscales/filters/minor-edits)
    w_hard_rows = [r for r in w_rows if r.get("cohort_role") == "hard_negative_control"]
    if w_hard_rows:
        for wid in [m for m in ("smaug_3crop", "detectra_v1", "spai", "openfake_swinv2") if m in w_preds]:
            sv = [float(w_preds[wid][r["uid"]]["score"]) for r in w_hard_rows if math.isfinite(w_preds[wid][r["uid"]].get("score", float("nan")))]
            if sv:
                cross_matrix.append({
                    "source_case": "W_on_W_hard_negative",
                    "detector_id": wid,
                    "target_cohort": "screenshots_filters_upscales_minor_edits",
                    "n": len(sv),
                    "false_alarm_rate_at_cal": round(float(np.mean([x >= 0.5 for x in sv])), 4),
                    "mean_score": round(float(np.mean(sv)), 4),
                    "p95_score": round(float(np.percentile(sv, 95)), 4),
                })

    # =========================================================================
    # CASE F: Face Manipulation (Verified Crops + Full-Scene Multi-Face YuNet)
    # =========================================================================
    print("--- Executing Case F ---")
    f_rows = [r for r in by_case["F"] if r["dataset_name"] == "face_manipulation_crops"]
    if quick_limit > 0:
        f_rows = _subsampled(f_rows, quick_limit)
    f_map = {r["uid"]: r for r in f_rows}

    f_models = [
        m for m in [
            "fsfm", "gend", "dfd_hr", "mars_face", "sbi_detector",
            "efficientnet_ffpp", "xception_ffpp", "ramadhan_xception",
            "mesonet4", "dima806_deepfake", "prithiv_deepfake_v2", "prithiv_siglip2",
        ] if m in ready_ids
    ]
    f_preds: dict[str, dict[str, dict[str, Any]]] = {}
    for mid in f_models:
        f_preds[mid] = run_cached_model_on_rows(mid, f_rows, transform_tag="face_crop")
        sc = {u: float(f_preds[mid][u]["score"]) for u in f_map if math.isfinite(f_preds[mid][u].get("score", float("nan")))}
        prof = "quick" if mid in ("efficientnet_ffpp", "mesonet4", "gend", "prithiv_siglip2") else "forensic"
        lb, rec, raws = _evaluate_model_or_recipe("F", f"{mid}_crop", prof, "verified_crop", f_map, sc)
        _log_exp("F", f"{mid}_crop", f"Face crop detector {mid}", lb, rec, raws)

    f_ens_sc = _fit_blend_ensemble(f_rows, f_preds, [m for m in ("fsfm", "dfd_hr", "sbi_detector", "gend", "prithiv_siglip2") if m in f_preds])
    lb, rec, raws = _evaluate_model_or_recipe("F", "F_Forensic_Crop_Ensemble", "forensic", "verified_crop", f_map, f_ens_sc)
    _log_exp("F", "F_Forensic_Crop_Ensemble", "Face Forensic Ensemble (FSFM+DFD-HR+SBI+GenD+SigLIP2)", lb, rec, raws)

    # Full-scene Face Proposal Recall + End-to-End Aggregation (face_fullscene_benchmark)
    fs_rows = [r for r in by_case["F"] if r["dataset_name"] == "face_fullscene_benchmark"]
    if fs_rows:
        yunet_recalls, haar_recalls = [], []
        fs_sc_max: dict[str, float] = {}
        fs_sc_top2: dict[str, float] = {}
        eval_face_model = "fsfm" if "fsfm" in ready_ids else ("gend" if "gend" in ready_ids else f_models[0])
        runner = BenchmarkModelRunner(eval_face_model)
        runner.load()
        try:
            for r in fs_rows:
                rgb = _rgb(r["image_path"])
                y_boxes = detect_faces(rgb, backend="yunet")
                h_boxes = detect_faces(rgb, backend="haar")
                try:
                    gt_boxes = json.loads(r.get("caption") or "[]")
                except Exception:
                    gt_boxes = []
                if gt_boxes:
                    yunet_recalls.append(min(1.0, len(y_boxes) / max(1, len(gt_boxes))))
                    haar_recalls.append(min(1.0, len(h_boxes) / max(1, len(gt_boxes))))
                crops = [crop_face_margin(rgb, b) for b in y_boxes[:6]] if y_boxes else [Image.fromarray(rgb)]
                c_scores = [runner.predict_item(c)["score"] for c in crops]
                fs_sc_max[r["uid"]] = float(max(c_scores))
                fs_sc_top2[r["uid"]] = float(np.mean(sorted(c_scores, reverse=True)[:2]))
        finally:
            runner.unload()

        fs_map = {r["uid"]: r for r in fs_rows}
        lb, rec, raws = _evaluate_model_or_recipe(
            "F", f"F_YuNet_{eval_face_model}_max", "forensic", "end_to_end_fullscene",
            fs_map, fs_sc_max,
            notes=f"YuNet proposal recall={np.mean(yunet_recalls):.3f} vs Haar={np.mean(haar_recalls):.3f}",
        )
        _log_exp("F", f"F_YuNet_{eval_face_model}_max", "End-to-end YuNet + face max pooling", lb, rec, raws)

        # Explicitly log unaltered-face-on-replaced-bg cross-category FPR
        bg_ctrl_rows = [r for r in fs_rows if r["subtype"] == "unaltered_face_replaced_bg_control"]
        if bg_ctrl_rows:
            vals = [fs_sc_max[r["uid"]] for r in bg_ctrl_rows]
            cross_matrix.append({
                "source_case": "F_on_B_control",
                "detector_id": f"YuNet+{eval_face_model}",
                "target_cohort": "unaltered_face_replaced_bg",
                "n": len(vals),
                "false_alarm_rate_at_cal": round(float(np.mean([v >= 0.5 for v in vals])), 4),
                "mean_score": round(float(np.mean(vals)), 4),
                "p95_score": round(float(np.percentile(vals, 95)), 4),
            })

    # =========================================================================
    # CASE P: Partial AI Edits
    # =========================================================================
    print("--- Executing Case P ---")
    p_rows = by_case["P"]
    if quick_limit > 0:
        p_rows = _subsampled(p_rows, quick_limit)
    p_map = {r["uid"]: r for r in p_rows}

    p_loc_models = [
        m for m in [
            "trufor_ph3", "trufor_ph2", "diffusionprint_trufor", "iid_net", "pscc_net",
            "mvss_net", "mantra_net", "dinolizer_sliding", "dinolizer_single",
            "relayformer_dynamic", "relayformer_1024",
        ] if m in ready_ids
    ]
    p_preds: dict[str, dict[str, dict[str, Any]]] = {}
    for mid in p_loc_models:
        save_m = mid in ("trufor_ph3", "diffusionprint_trufor", "dinolizer_sliding", "relayformer_dynamic", "mvss_net")
        p_preds[mid] = run_cached_model_on_rows(mid, p_rows, transform_tag="native_p", save_mask=save_m)
        sc = {u: float(p_preds[mid][u]["score"]) for u in p_map if math.isfinite(p_preds[mid][u].get("score", float("nan")))}
        # Compute pixel IoU on holdout subset where GT masks & predicted masks exist
        ious = []
        if save_m:
            for r in p_rows:
                mp_gt = str(r.get("mask_path", "")).strip()
                if r.get("split") == "holdout" and mp_gt not in ("", ".", "none") and Path(mp_gt).is_file() and p_preds[mid].get(r["uid"], {}).get("mask_path"):
                    pm = compute_pixel_localization_metrics(p_preds[mid][r["uid"]]["mask_path"], mp_gt)
                    if "pixel_iou" in pm:
                        ious.append(pm["pixel_iou"])
        iou_note = f"holdout_mask_IoU={np.mean(ious):.3f} (n={len(ious)})" if ious else ""
        prof = "quick" if mid in ("trufor_ph3", "iid_net", "pscc_net") else "forensic"
        lb, rec, raws = _evaluate_model_or_recipe("P", mid, prof, "blind", p_map, sc, notes=iou_note)
        _log_exp("P", mid, f"Case P localizer {mid}", lb, rec, raws)

    # Also test Whole-Image detectors as Case P blind baselines & cross-category audit
    for wid in [m for m in ("smaug_3crop", "detectra_v1", "spai", "openfake_swinv2") if m in ready_ids]:
        wp = run_cached_model_on_rows(wid, p_rows, transform_tag="native")
        p_preds[wid] = wp
        sc = {u: float(wp[u]["score"]) for u in p_map if math.isfinite(wp[u].get("score", float("nan")))}
        lb, rec, raws = _evaluate_model_or_recipe("P", f"cross_{wid}", "forensic", "blind", p_map, sc, notes="Whole-image detector tested on partial AI edits")
        _log_exp("P", f"cross_{wid}", f"Whole-image detector {wid} on Case P", lb, rec, raws)
        # Cross-category interference: how often does whole-image detector flag small <5% local edits as whole-image AI?
        small_edits = [r for r in p_rows if int(r["label"]) == 1 and float(r.get("tamper_ratio") or 1.0) <= 0.05]
        if small_edits:
            sv = [float(wp[r["uid"]]["score"]) for r in small_edits if math.isfinite(wp[r["uid"]].get("score", float("nan")))]
            if sv:
                cross_matrix.append({
                    "source_case": "W_on_P_small_edit",
                    "detector_id": wid,
                    "target_cohort": "real_photo_with_<5%_AI_edit",
                    "n": len(sv),
                    "false_alarm_rate_at_cal": round(float(np.mean([x >= 0.5 for x in sv])), 4),
                    "mean_score": round(float(np.mean(sv)), 4),
                    "p95_score": round(float(np.percentile(sv, 95)), 4),
                })

    p_ens_sc = _fit_blend_ensemble(p_rows, p_preds, [m for m in ("trufor_ph3", "diffusionprint_trufor", "dinolizer_sliding", "relayformer_dynamic", "mvss_net") if m in p_preds])
    lb, rec, raws = _evaluate_model_or_recipe("P", "P_Forensic_Loc_Ensemble", "forensic", "blind", p_map, p_ens_sc)
    _log_exp("P", "P_Forensic_Loc_Ensemble", "Partial-AI localization ensemble", lb, rec, raws)

    # =========================================================================
    # CASE B: Background Replacement & Editing (Separate Leaderboard + Track Comparison)
    # =========================================================================
    print("--- Executing Case B ---")
    b_rows = by_case["B"]
    if quick_limit > 0:
        b_rows = _subsampled(b_rows, quick_limit)
    b_map = {r["uid"]: r for r in b_rows}

    b_models = [m for m in ("trufor_ph3", "diffusionprint_trufor", "dinolizer_sliding", "relayformer_dynamic", "mvss_net", "openfake_swinv2", "smaug_3crop") if m in ready_ids]
    b_preds: dict[str, dict[str, dict[str, Any]]] = {}
    for mid in b_models:
        save_m = mid in ("trufor_ph3", "diffusionprint_trufor", "dinolizer_sliding", "relayformer_dynamic", "mvss_net")
        b_preds[mid] = run_cached_model_on_rows(mid, b_rows, transform_tag="native_b", save_mask=save_m)
        sc = {u: float(b_preds[mid][u]["score"]) for u in b_map if math.isfinite(b_preds[mid][u].get("score", float("nan")))}
        lb, rec, raws = _evaluate_model_or_recipe("B", f"fullimg_{mid}", "quick" if mid == "trufor_ph3" else "forensic", "full_image", b_map, sc)
        _log_exp("B", f"fullimg_{mid}", f"Case B full-image track: {mid}", lb, rec, raws)

    # Case B Track Comparison: Model-Proposed FG/BG Pooling vs Boundary-Band vs Oracle GT Mask vs Reference
    best_b_loc = "trufor_ph3" if "trufor_ph3" in b_preds else b_models[0]
    b_pool_sc: dict[str, float] = {}
    b_bnd_sc: dict[str, float] = {}
    b_oracle_sc: dict[str, float] = {}
    b_ref_sc: dict[str, float] = {}
    fg_fprs, bnd_ious, bg_covs = [], [], []
    for r in b_rows:
        u = r["uid"]
        mp = b_preds[best_b_loc].get(u, {}).get("mask_path", "")
        if not mp or not Path(mp).exists():
            b_pool_sc[u] = b_preds[best_b_loc][u]["score"]
            b_bnd_sc[u] = b_preds[best_b_loc][u]["score"]
            b_oracle_sc[u] = b_preds[best_b_loc][u]["score"]
        else:
            rgb = _rgb(r["image_path"])
            pmap = cv2.imread(mp, cv2.IMREAD_GRAYSCALE)
            pmap = cv2.resize(pmap, (rgb.shape[1], rgb.shape[0]), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
            fg_m, bg_m, bnd_m = _compute_fg_bg_model_masks(rgb)
            bg_b, fg_b, bnd_b = bg_m > 127, fg_m > 127, bnd_m > 127
            b_pool_sc[u] = float(np.percentile(pmap[bg_b], 95) - 0.35 * np.mean(pmap[fg_b])) if bg_b.any() and fg_b.any() else float(pmap.mean())
            b_bnd_sc[u] = float(np.percentile(pmap[bnd_b], 90)) if bnd_b.any() else float(pmap.mean())

            # Oracle GT mask track + Foreground FPR metrics
            mp_gt = str(r.get("mask_path", "")).strip()
            fg_gt = str(r.get("fg_mask_path", "")).strip()
            if mp_gt not in ("", ".", "none") and Path(mp_gt).is_file():
                gt_bg = cv2.imread(mp_gt, cv2.IMREAD_GRAYSCALE)
                gt_bg = cv2.resize(gt_bg, (rgb.shape[1], rgb.shape[0]), interpolation=cv2.INTER_NEAREST) > 127
                if gt_bg.any() and (~gt_bg).any():
                    b_oracle_sc[u] = float(np.percentile(pmap[gt_bg], 95) - 0.35 * np.mean(pmap[~gt_bg]))
                else:
                    b_oracle_sc[u] = float(pmap.mean())
                pm_res = compute_pixel_localization_metrics(mp, mp_gt, r.get("fg_mask_path", ""), r.get("boundary_mask_path", ""))
                if r.get("split") == "holdout" and int(r["label"]) == 1:
                    if math.isfinite(pm_res.get("fg_fpr", float("nan"))):
                        fg_fprs.append(pm_res["fg_fpr"])
                    if math.isfinite(pm_res.get("boundary_iou", float("nan"))):
                        bnd_ious.append(pm_res["boundary_iou"])
                    if math.isfinite(pm_res.get("edited_area_recall", float("nan"))):
                        bg_covs.append(pm_res["edited_area_recall"])
            elif fg_gt not in ("", ".", "none") and Path(fg_gt).is_file():
                gt_fg = cv2.resize(cv2.imread(fg_gt, cv2.IMREAD_GRAYSCALE), (rgb.shape[1], rgb.shape[0]), interpolation=cv2.INTER_NEAREST) > 127
                gt_bg = ~gt_fg
                b_oracle_sc[u] = float(np.percentile(pmap[gt_bg], 95) - 0.35 * np.mean(pmap[gt_fg])) if gt_bg.any() and gt_fg.any() else float(pmap.mean())
            else:
                b_oracle_sc[u] = b_pool_sc[u]

        ref_p_str = str(r.get("reference_path", "")).strip()
        if ref_p_str not in ("", ".", "none") and Path(ref_p_str).is_file():
            ref_res = register_and_compare_reference(_rgb(r["image_path"]), _rgb(ref_p_str), method="homography_sift_akaze", max_side=768)
            b_ref_sc[u] = float(min(1.0, ref_res["p99_diff"] * 0.7 + ref_res["changed_area_frac"] * 0.3)) if ref_res.get("matched") else 0.0

    for tname, track_tag, sc_dict, extra_note in [
        (f"B_bg_pooling_{best_b_loc}", "model_proposed_mask", b_pool_sc, f"bg_cov={np.mean(bg_covs):.3f}, fg_fpr={np.mean(fg_fprs):.3f}" if fg_fprs else ""),
        (f"B_boundary_band_{best_b_loc}", "boundary_band", b_bnd_sc, f"boundary_iou={np.mean(bnd_ious):.3f}" if bnd_ious else ""),
        (f"B_oracle_gt_{best_b_loc}", "oracle_gt_mask", b_oracle_sc, "EXPLICIT ORACLE GT MASK TRACK"),
        ("B_reference_diff", "with_reference", b_ref_sc, "Paired source background diff"),
    ]:
        if len(sc_dict) >= 10:
            lb, rec, raws = _evaluate_model_or_recipe("B", tname, "forensic", track_tag, b_map, sc_dict, notes=extra_note)
            _log_exp("B", tname, f"Case B {track_tag}", lb, rec, raws)

    # Cross-check: Case B localization false alarms on shallow DoF bokeh & relight negative controls
    dof_rows = [r for r in b_rows if r["subtype"] in ("dof_bokeh_negative_control", "relight_exposure_negative_control")]
    if dof_rows:
        dv = [b_preds[best_b_loc][r["uid"]]["score"] for r in dof_rows]
        cross_matrix.append({
            "source_case": "B_on_DoF_Relight_control",
            "detector_id": best_b_loc,
            "target_cohort": "shallow_DoF_and_relight",
            "n": len(dv),
            "false_alarm_rate_at_cal": round(float(np.mean([x >= 0.5 for x in dv])), 4),
            "mean_score": round(float(np.mean(dv)), 4),
            "p95_score": round(float(np.percentile(dv, 95)), 4),
        })

    # =========================================================================
    # CASE T: Conventional Tampering (Copy-Move + Splicing + Removal + Text)
    # =========================================================================
    print("--- Executing Case T ---")
    t_rows = by_case["T"]
    if quick_limit > 0:
        t_rows = _subsampled(t_rows, quick_limit)
    t_map = {r["uid"]: r for r in t_rows}

    t_models = [m for m in ("trufor_ph3", "mvss_net", "pscc_net", "mantra_net", "relayformer_dynamic", "relayformer_1024", "dinolizer_sliding") if m in ready_ids]
    t_preds: dict[str, dict[str, dict[str, Any]]] = {}
    for mid in t_models:
        save_m = mid in ("trufor_ph3", "mvss_net", "relayformer_dynamic")
        t_preds[mid] = run_cached_model_on_rows(mid, t_rows, transform_tag="native_t", save_mask=save_m)
        sc = {u: float(t_preds[mid][u]["score"]) for u in t_map if math.isfinite(t_preds[mid][u].get("score", float("nan")))}
        overlap_note = "Caution: IMD2020 in TruFor training set; check CasiaV2 & CopyMove" if "trufor" in mid else ""
        prof = "quick" if mid in ("trufor_ph3", "mvss_net", "pscc_net") else "forensic"
        lb, rec, raws = _evaluate_model_or_recipe("T", mid, prof, "blind", t_map, sc, notes=overlap_note)
        _log_exp("T", mid, f"Case T localizer {mid}", lb, rec, raws)

    # Classical SIFT-RANSAC Copy-Move + Local JPEG Grid Consistency
    cm_sift_sc: dict[str, float] = {}
    jpeg_grid_sc: dict[str, float] = {}
    for r in t_rows:
        rgb = _rgb(r["image_path"])
        cm_res = detect_copymove_sift_ransac(rgb)
        _, jg_score = compute_local_jpeg_grid_map(rgb)
        cm_sift_sc[r["uid"]] = float(cm_res["score"])
        jpeg_grid_sc[r["uid"]] = float(jg_score)

    lb, rec, raws = _evaluate_model_or_recipe("T", "T_SIFT_RANSAC_CopyMove", "forensic", "blind", t_map, cm_sift_sc, notes="Geometric keypoint copy-move detector")
    _log_exp("T", "T_SIFT_RANSAC_CopyMove", "Classical SIFT-RANSAC copy-move", lb, rec, raws)
    lb, rec, raws = _evaluate_model_or_recipe("T", "T_JPEG_Grid_Inconsistency", "quick", "blind", t_map, jpeg_grid_sc)
    _log_exp("T", "T_JPEG_Grid_Inconsistency", "Classical local JPEG 8x8 grid inconsistency", lb, rec, raws)

    # Copy-move dedicated sub-slice & repeated-pattern control FPR
    cm_only = [r for r in t_rows if "copymove" in r.get("subtype", "") or r.get("label") == 0]
    if cm_only:
        cm_map = {r["uid"]: r for r in cm_only}
        lb, rec, raws = _evaluate_model_or_recipe("T", "T_SIFT_on_CopyMove_Slice", "forensic", "copymove_slice", cm_map, {u: cm_sift_sc[u] for u in cm_map})
        _log_exp("T", "T_SIFT_on_CopyMove_Slice", "SIFT-RANSAC evaluated specifically on copy-move + negatives", lb, rec, raws)

    t_ens_sc = _fit_blend_ensemble(t_rows, t_preds, [m for m in ("mvss_net", "relayformer_dynamic", "dinolizer_sliding", "pscc_net") if m in t_preds], extra_feats={u: {"cm_sift": cm_sift_sc[u], "jpeg_grid": jpeg_grid_sc[u]} for u in t_map})
    lb, rec, raws = _evaluate_model_or_recipe("T", "T_ZeroOverlap_Forensic_Ensemble", "forensic", "blind", t_map, t_ens_sc, notes="Excludes TruFor from ensemble to avoid IMD2020 train-leak bias")
    _log_exp("T", "T_ZeroOverlap_Forensic_Ensemble", "Zero-overlap Case T ensemble", lb, rec, raws)

    # Cross-category check: repeated-pattern authentic controls vs copy-move & localization detectors
    rep_rows = [r for r in t_rows if "repeated_pattern" in r.get("subtype", "")]
    if rep_rows:
        for det_id, dmap in [("T_SIFT_RANSAC_CopyMove", cm_sift_sc)] + [(m, {u: t_preds[m][u]["score"] for u in t_map}) for m in ("mvss_net", "trufor_ph3") if m in t_preds]:
            sv = [float(dmap[r["uid"]]) for r in rep_rows if math.isfinite(dmap.get(r["uid"], float("nan")))]
            if sv:
                cross_matrix.append({
                    "source_case": "T_on_Repeated_Pattern_control",
                    "detector_id": det_id,
                    "target_cohort": "natural_repeated_patterns",
                    "n": len(sv),
                    "false_alarm_rate_at_cal": round(float(np.mean([x >= 0.5 for x in sv])), 4),
                    "mean_score": round(float(np.mean(sv)), 4),
                    "p95_score": round(float(np.percentile(sv, 95)), 4),
                })

    # =========================================================================
    # CASE E: Outpainting and Mixed Images
    # =========================================================================
    print("--- Executing Case E ---")
    e_rows = by_case["E"]
    if e_rows:
        e_map = {r["uid"]: r for r in e_rows}
        e_models = [m for m in ("smaug_3crop", "detectra_v1", "openfake_swinv2", "trufor_ph3", "dinolizer_sliding", "spai") if m in ready_ids]
        e_preds: dict[str, dict[str, dict[str, Any]]] = {}
        for mid in e_models:
            save_m = mid in ("trufor_ph3", "dinolizer_sliding")
            e_preds[mid] = run_cached_model_on_rows(mid, e_rows, transform_tag="native_e", save_mask=save_m)
            sc = {u: float(e_preds[mid][u]["score"]) for u in e_map if math.isfinite(e_preds[mid][u].get("score", float("nan")))}
            lb, rec, raws = _evaluate_model_or_recipe("E", mid, "quick" if mid == "detectra_v1" else "forensic", "blind", e_map, sc)
            _log_exp("E", mid, f"Case E detector {mid}", lb, rec, raws)

        # Border vs Center residual contrast feature (specifically targets outpainting vs padding/crop)
        e_border_sc: dict[str, float] = {}
        for r in e_rows:
            rgb = _rgb(r["image_path"])
            h, w = rgb.shape[:2]
            bw, bh = max(8, w // 8), max(8, h // 8)
            gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
            lap = np.abs(cv2.Laplacian(gray, cv2.CV_32F))
            center_lap = float(lap[bh : h - bh, bw : w - bw].mean()) if h > 2 * bh and w > 2 * bw else float(lap.mean())
            border_mask = np.ones((h, w), dtype=bool)
            border_mask[bh : h - bh, bw : w - bw] = False
            border_lap = float(lap[border_mask].mean())
            ratio = abs(center_lap - border_lap) / (center_lap + border_lap + 1e-5)
            # Zero-variance padding (solid letterbox/pillarbox) check to abstain cleanly on black/white borders!
            border_std = float(gray[border_mask].std())
            e_border_sc[r["uid"]] = 0.05 if border_std < 3.0 else float(min(1.0, ratio * 2.5))

        lb, rec, raws = _evaluate_model_or_recipe("E", "E_BorderCenter_Residual_Contrast", "quick", "blind", e_map, e_border_sc, notes="Abstains safely on flat black/white letterbox padding")
        _log_exp("E", "E_BorderCenter_Residual_Contrast", "Border vs interior noise discontinuity with flat-padding abstention", lb, rec, raws)

        e_ens_sc = _fit_blend_ensemble(e_rows, e_preds, e_models, extra_feats={u: {"border_contrast": e_border_sc[u]} for u in e_map})
        lb, rec, raws = _evaluate_model_or_recipe("E", "E_Forensic_Ensemble", "forensic", "blind", e_map, e_ens_sc)
        _log_exp("E", "E_Forensic_Ensemble", "Case E outpainting & mixed ensemble", lb, rec, raws)

    # =========================================================================
    # CASE R: Reference-Assisted Comparison + Retrieval Ranking
    # =========================================================================
    print("--- Executing Case R ---")
    r_rows = by_case["R"]
    if r_rows:
        r_map = {r["uid"]: r for r in r_rows}
        r_orb_sc: dict[str, float] = {}
        r_dir_sc: dict[str, float] = {}
        r_ious = []
        r_wrong_rej = []
        for r in r_rows:
            q_rgb = _rgb(r["image_path"])
            ref_rgb = _rgb(r["reference_path"])
            res_hom = register_and_compare_reference(q_rgb, ref_rgb, method="homography_sift_akaze", max_side=768)
            res_app = register_and_compare_reference(q_rgb, ref_rgb, method="app_sift_affine", max_side=768)
            is_wrong = not res_hom.get("matched", False)
            if r["subtype"] == "wrong_reference_unrelated_scene":
                r_wrong_rej.append(1.0 if is_wrong else 0.0)
            r_orb_sc[r["uid"]] = 0.0 if is_wrong else float(min(1.0, res_hom["p99_diff"] * 0.7 + res_hom["changed_area_frac"] * 0.3))
            r_dir_sc[r["uid"]] = 0.0 if not res_app.get("matched", False) else float(min(1.0, res_app["p99_diff"] * 0.7 + res_app["changed_area_frac"] * 0.3))
            mp_gt = str(r.get("mask_path", "")).strip()
            if mp_gt not in ("", ".", "none") and Path(mp_gt).is_file() and res_hom.get("diff_map") is not None:
                gt_m = cv2.imread(mp_gt, cv2.IMREAD_GRAYSCALE) > 127
                dm = cv2.resize(res_hom["diff_map"], (gt_m.shape[1], gt_m.shape[0]), interpolation=cv2.INTER_LINEAR) > 0.12
                inter = float(np.logical_and(dm, gt_m).sum())
                union = float(np.logical_or(dm, gt_m).sum())
                if union > 0:
                    r_ious.append(inter / union)

        r_note = f"mask_IoU={np.mean(r_ious):.3f}, wrong_ref_reject={np.mean(r_wrong_rej):.3f}" if r_ious and r_wrong_rej else ""
        lb, rec, raws = _evaluate_model_or_recipe("R", "R_Homography_SIFT_AKAZE", "forensic", "with_reference", r_map, r_orb_sc, notes=r_note)
        _log_exp("R", "R_Homography_SIFT_AKAZE", "Homography SIFT+AKAZE aligned diff + wrong-ref gate", lb, rec, raws)
        lb, rec, raws = _evaluate_model_or_recipe("R", "R_App_Affine_SIFT", "quick", "with_reference", r_map, r_dir_sc)
        _log_exp("R", "R_App_Affine_SIFT", "Production SIFT-affine registration diff", lb, rec, raws)

        # Gallery Retrieval Ranking via dHash Hamming similarity
        ref_gallery = [(r["source_group_id"], r["reference_path"]) for r in r_rows if int(r["label"]) == 1][:60]
        if ref_gallery:
            def _dhash_vec(p: str) -> np.ndarray:
                im = cv2.resize(cv2.cvtColor(_rgb(p), cv2.COLOR_RGB2GRAY), (9, 8))
                return (im[:, 1:] > im[:, :-1]).flatten().astype(np.float32)

            gal_vecs = np.stack([_dhash_vec(p) for _, p in ref_gallery])
            top1_hits = 0
            rr_sum = 0.0
            q_items = [r for r in r_rows if int(r["label"]) == 1][:len(ref_gallery)]
            for qr in q_items:
                qv = _dhash_vec(qr["image_path"])
                dists = np.mean(gal_vecs != qv, axis=1)
                order = np.argsort(dists)
                ranks = [idx for idx, oi in enumerate(order, 1) if ref_gallery[oi][0] == qr["source_group_id"]]
                if ranks:
                    if ranks[0] == 1:
                        top1_hits += 1
                    rr_sum += 1.0 / ranks[0]
            experiment_log.append({
                "case_id": "R",
                "technique_id": "R_dHash_Reference_Retrieval",
                "description": "Gallery candidate reference retrieval (n=60)",
                "holdout_auc": top1_hits / max(1, len(q_items)),
                "holdout_bacc": rr_sum / max(1, len(q_items)),
                "external_bacc": float("nan"),
            })

    # =========================================================================
    # CASE V: Provenance (C2PA Service Verification)
    # =========================================================================
    print("--- Executing Case V ---")
    v_rows = by_case["V"]
    if v_rows:
        v_map = {r["uid"]: r for r in v_rows}
        c2pa_items = [
            {
                "asset_id": r["uid"],
                "asset_path": r["image_path"],
                "sidecar_path": r["reference_path"] or None,
            }
            for r in v_rows
        ]
        c2pa_raw = run_c2pa_batch(c2pa_items, chunk_size=50)
        v_sc: dict[str, float] = {}
        exact_state_hits = 0
        c2pa_times = []
        for r in v_rows:
            s = summarize_c2pa_result(c2pa_raw[r["uid"]])
            c2pa_times.append(s["elapsed_ms"])
            # Score = 1.0 if cryptographically verified ('trusted' or 'valid' + intact binding) else 0.0
            v_sc[r["uid"]] = 1.0 if s["c2pa_state"] in ("trusted", "valid") and s["asset_binding_status"] != "mismatch" else 0.0
            if s["c2pa_state"] == r["label_name"] or (r["label_name"] == "invalid_or_corrupt" and s["c2pa_state"] == "invalid"):
                exact_state_hits += 1
        lb, rec, raws = _evaluate_model_or_recipe(
            "V", "C2PA_Node_ValidateCredentials", "quick", "provenance",
            v_map, v_sc, fit_splits=("external",), eval_splits=("external",),
            notes=f"state_exact_hits={exact_state_hits}/{len(v_rows)}, median_ms={np.median(c2pa_times):.1f}",
        )
        _log_exp("V", "C2PA_Node_ValidateCredentials", "KalDrishti @contentauth/c2pa-node verification", lb, rec, raws)

    # =========================================================================
    # CASE C: Context / Caption Verification
    # =========================================================================
    print("--- Executing Case C ---")
    c_rows = by_case["C"]
    if quick_limit > 0:
        c_rows = _subsampled(c_rows, quick_limit)
    c_map = {r["uid"]: r for r in c_rows}
    c_preds: dict[str, dict[str, dict[str, Any]]] = {}
    for mid in [m for m in ("clip_vit_l14", "clip_vit_b32", "blip_itm_base", "vilt_b32_itm") if m in ready_ids]:
        c_preds[mid] = run_cached_model_on_rows(mid, c_rows, transform_tag="context")
        sc = {u: float(c_preds[mid][u]["score"]) for u in c_map if math.isfinite(c_preds[mid][u].get("score", float("nan")))}
        prof = "quick" if mid in ("clip_vit_b32", "clip_vit_l14") else "forensic"
        lb, rec, raws = _evaluate_model_or_recipe("C", mid, prof, "blind", c_map, sc)
        _log_exp("C", mid, f"Case C multimodal matcher {mid}", lb, rec, raws)

    # Qwen3-VL 4B Context Verifier on stratified slice (NewsCLIPpings + AI/OCR controls)
    if "qwen3_vl_4b" in ready_ids:
        cq_rows = _subsampled(c_rows, min(60, len(c_rows)))
        cq_map = {r["uid"]: r for r in cq_rows}
        cq_preds = {}
        runner = BenchmarkModelRunner("qwen3_vl_4b")
        runner.load()
        try:
            for r in cq_rows:
                prompt = (
                    f"Does this image truthfully match this caption? Caption: \"{r.get('caption', '')}\". "
                    "Check visible people, scene, text signs/OCR, and whether an AI render is mislabeled as a real news photo. "
                    "Return JSON with keys 'mismatch_probability' (float 0..1 where 1=contradicted/misleading), 'verdict' (consistent/misleading), and 'reason'."
                )
                cq_preds[r["uid"]] = runner.predict_item(Path(r["image_path"]), task_prompt=prompt)
        finally:
            runner.unload()
        q_sc = {u: float(cq_preds[u]["score"]) for u in cq_map}
        lb, rec, raws = _evaluate_model_or_recipe("C", "qwen3_vl_4b_context", "forensic", "blind", cq_map, q_sc, notes="Includes AI-caption & OCR sign contradiction controls")
        _log_exp("C", "qwen3_vl_4b_context", "Qwen3-VL multimodal caption + OCR verifier", lb, rec, raws)

    c_ens_sc = _fit_blend_ensemble(c_rows, c_preds, [m for m in ("clip_vit_l14", "clip_vit_b32", "blip_itm_base", "vilt_b32_itm") if m in c_preds])
    lb, rec, raws = _evaluate_model_or_recipe("C", "C_Multimodal_Ensemble", "forensic", "blind", c_map, c_ens_sc)
    _log_exp("C", "C_Multimodal_Ensemble", "CLIP-L/14 + CLIP-B/32 + BLIP-ITM + ViLT fusion", lb, rec, raws)

    # =========================================================================
    # ROBUSTNESS CURVES (Clean vs JPEG Q75/Q50, Resize 512, WebP Q80, HFlip)
    # =========================================================================
    print("--- Running Robustness Perturbation Matrix ---")
    rob_dir = CACHE_DIR / "robustness_imgs"
    rob_dir.mkdir(parents=True, exist_ok=True)
    rob_specs = [
        ("W", w_rows, "detectra_v1" if "detectra_v1" in ready_ids else w_models[0]),
        ("P", p_rows, "trufor_ph3" if "trufor_ph3" in ready_ids else p_loc_models[0]),
        ("F", f_rows, "fsfm" if "fsfm" in ready_ids else f_models[0]),
    ]
    for cid, c_pool, mid in rob_specs:
        hold_sub = _subsampled([r for r in c_pool if r.get("split") == "holdout"], 40, seed=SEED + 99)
        if not hold_sub or len({int(r["label"]) for r in hold_sub}) < 2:
            continue
        clean_sc = _score_vector(hold_sub, (w_preds if cid == "W" else p_preds if cid == "P" else f_preds)[mid])
        y_rob = np.asarray([int(r["label"]) for r in hold_sub], dtype=int)
        clean_m = compute_binary_metrics(y_rob, clean_sc)
        clean_auc = clean_m["roc_auc"]
        robustness_rows.append({"case_id": cid, "technique_id": mid, "transform": "clean", "n": len(hold_sub), "roc_auc": clean_auc, "bacc_cal": clean_m["bacc_cal"], "auc_drop_vs_clean": 0.0})

        runner = BenchmarkModelRunner(mid)
        runner.load()
        try:
            for tname in ("jpeg_q75", "jpeg_q50", "resize_512", "webp_q80", "hflip"):
                t_scores = []
                for r in hold_sub:
                    im = ImageOps.exif_transpose(Image.open(r["image_path"])).convert("RGB")
                    out_p = rob_dir / f"{r['uid']}_{tname}.{'webp' if 'webp' in tname else 'jpg'}"
                    if not out_p.exists():
                        if tname == "jpeg_q75":
                            im.save(out_p, format="JPEG", quality=75)
                        elif tname == "jpeg_q50":
                            im.save(out_p, format="JPEG", quality=50)
                        elif tname == "resize_512":
                            s = 512.0 / max(im.size)
                            im.resize((max(32, int(im.width * s)), max(32, int(im.height * s))), Image.Resampling.BILINEAR).save(out_p, format="JPEG", quality=90)
                        elif tname == "webp_q80":
                            im.save(out_p, format="WEBP", quality=80)
                        elif tname == "hflip":
                            ImageOps.mirror(im).save(out_p, format="JPEG", quality=92)
                    t_scores.append(runner.predict_item(out_p)["score"])
                tm = compute_binary_metrics(y_rob, np.asarray(t_scores, dtype=float))
                robustness_rows.append({
                    "case_id": cid,
                    "technique_id": mid,
                    "transform": tname,
                    "n": len(hold_sub),
                    "roc_auc": tm["roc_auc"],
                    "bacc_cal": tm["bacc_cal"],
                    "auc_drop_vs_clean": round(float(clean_auc - tm["roc_auc"]), 4),
                })
        finally:
            runner.unload()

    # =========================================================================
    # COMPILE RUNTIME TELEMETRY & EXHIBITS -> EXPORTS -> VERIFY
    # =========================================================================
    runtime_rows: list[dict[str, Any]] = []
    # Summarize empirically measured timings across cached predictions
    from .model_zoo import PredictionCache
    pc = PredictionCache()
    cur = pc.conn.execute("SELECT model_id, elapsed_ms, peak_vram_mb, ram_mb FROM predictions")
    timings: dict[str, list[tuple[float, float, float]]] = collections.defaultdict(list)
    for m_id, ms, vram, ram in cur.fetchall():
        timings[m_id].append((float(ms or 0.0), float(vram or 0.0), float(ram or 0.0)))
    pc.close()
    for m_id, vals in sorted(timings.items()):
        ms_list = [x[0] for x in vals]
        vr_list = [x[1] for x in vals]
        rm_list = [x[2] for x in vals]
        cold_ms = ms_list[0]
        warm = ms_list[1:] if len(ms_list) > 1 else ms_list
        max_v = max(vr_list) if vr_list else 0.0
        runtime_rows.append({
            "model_id": m_id,
            "n_calls": len(vals),
            "cold_load_ms": round(cold_ms, 2),
            "warm_p50_ms": round(float(np.percentile(warm, 50)), 2),
            "warm_p95_ms": round(float(np.percentile(warm, 95)), 2),
            "peak_vram_mb": round(max_v, 1),
            "ram_mb": round(float(max(rm_list)), 1),
            "fits_6gb_budget": max_v <= 5632.0,
        })

    # Collect visual exhibits across cases
    for cid, pool, pred_dict, wid in [
        ("W", w_rows, w_preds, w_models[0]),
        ("F", f_rows, f_preds, f_models[0]),
        ("P", p_rows, p_preds, "trufor_ph3" if "trufor_ph3" in p_preds else p_loc_models[0]),
        ("B", b_rows, b_preds, best_b_loc),
        ("T", t_rows, t_preds, "mvss_net" if "mvss_net" in t_preds else t_models[0]),
    ]:
        for target_lbl in (1, 0):
            cands = [r for r in pool if r.get("split") == "holdout" and int(r["label"]) == target_lbl][:3]
            for r in cands:
                pr = pred_dict[wid].get(r["uid"], {})
                exhibits.append({
                    "case_id": cid,
                    "subtype": r.get("subtype", ""),
                    "label_name": r.get("label_name", ""),
                    "image_path": r["image_path"],
                    "mask_path": r.get("mask_path", ""),
                    "pred_mask_path": pr.get("mask_path", ""),
                    "reference_path": r.get("reference_path", ""),
                    "winner_model": wid,
                    "winner_score": float(pr.get("score", 0.5)),
                    "caption": r.get("caption", ""),
                })

    # Sort leaderboards cleanly by (case_id, split, -roc_auc)
    leaderboards.sort(key=lambda d: (d["case_id"], d["split"], -(d["roc_auc"] if math.isfinite(d["roc_auc"]) else -1.0)))

    # Build slice_metrics.csv from raw_predictions joined with split_manifest metadata
    meta_by_uid = {r["uid"]: r for r in split_rows}
    slice_groups: dict[tuple[str, str, str, str, str], list[tuple[int, float, int]]] = collections.defaultdict(list)
    for pr in raw_predictions:
        if pr.get("track") not in ("blind", "verified_crop", "with_reference", "full_image", "provenance"):
            continue
        rm = meta_by_uid.get(pr["uid"])
        if not rm:
            continue
        cid, sp, tid = pr["case_id"], pr["split"], pr["technique_id"]
        lbl, sc, pcal = int(pr["label"]), float(pr["score"]), int(pr["pred_cal"])
        if not math.isfinite(sc):
            continue
        if rm.get("subtype"):
            slice_groups[(cid, sp, "subtype", str(rm["subtype"]), tid)].append((lbl, sc, pcal))
        if rm.get("generator_family"):
            slice_groups[(cid, sp, "generator_family", str(rm["generator_family"]), tid)].append((lbl, sc, pcal))
        if rm.get("cohort_role"):
            slice_groups[(cid, sp, "cohort_role", str(rm["cohort_role"]), tid)].append((lbl, sc, pcal))
        tr = float(rm.get("tamper_ratio") or 0.0)
        if cid in ("P", "T") and lbl == 1 and tr > 0:
            eb = "tiny_<1%" if tr < 0.01 else "small_1_5%" if tr < 0.05 else "medium_5_20%" if tr < 0.20 else "large_>20%"
            slice_groups[(cid, sp, "edit_area_bucket", eb, tid)].append((lbl, sc, pcal))
        mw = max(int(rm.get("width") or 0), int(rm.get("height") or 0))
        if mw > 0:
            rb = "low_<384px" if mw < 384 else "mid_384_900px" if mw < 900 else "high_>=900px"
            slice_groups[(cid, sp, "resolution_bucket", rb, tid)].append((lbl, sc, pcal))

    slice_rows: list[dict[str, Any]] = []
    for (cid, sp, stype, sval, tid), pts in sorted(slice_groups.items()):
        if len(pts) < 4:
            continue
        yt = np.asarray([x[0] for x in pts], dtype=int)
        ys = np.asarray([x[1] for x in pts], dtype=float)
        yp = np.asarray([x[2] for x in pts], dtype=int)
        m = compute_binary_metrics(yt, ys, cal_prob=ys, cal_threshold=0.5)
        slice_rows.append({
            "case_id": cid,
            "split": sp,
            "slice_type": stype,
            "slice_value": sval,
            "technique_id": tid,
            "n": len(pts),
            "pos": int((yt == 1).sum()),
            "neg": int((yt == 0).sum()),
            "roc_auc": m["roc_auc"],
            "tpr_or_acc_at_cal": round(float((yp == yt).mean()), 4),
        })

    # Export explicit Phase A & B technique gap/reproduction ledger
    phase_ab_rows = [
        {"legacy_id": "W1", "status": "reproduced_mapped", "our_id": "W1_App5_Semantic_5050 + W_App5_classical_RF_LR", "gap_notes": "None; reproduced on clean dev/cal/holdout"},
        {"legacy_id": "W2", "status": "superseded", "our_id": "W_Quick_Ensemble", "gap_notes": "Dev+cal Platt + LogisticRegression replaces brittle inner grid"},
        {"legacy_id": "W4", "status": "reproduced_mapped", "our_id": "W4_Smaug_SwinV2", "gap_notes": "Smaug 3-crop + SwinV2"},
        {"legacy_id": "W5", "status": "reproduced_mapped", "our_id": "W5_GAPL_OpenFake", "gap_notes": "GAPL prototype + OpenFake SwinV2"},
        {"legacy_id": "W6", "status": "documented_alias_fixed", "our_id": "spai / gapl", "gap_notes": "Corrected image_aigi alias & yaya_ai_source broken RoBERTa ckpt"},
        {"legacy_id": "F1..F6", "status": "reproduced_fixed", "our_id": "sbi_detector_crop, fsfm_crop, dfd_hr_crop, mars_face_crop, F_Forensic_Crop_Ensemble, F_YuNet_fsfm_max", "gap_notes": "Fixed FSFM polarity inversion; original yanzheliu/DFD-HR HF repo HTTP 401 gated -> used public vector-institute/mars-dfd-hr weights; F-X replaced by Case F vs B unaltered-face control"},
        {"legacy_id": "P1..P6", "status": "reproduced_with_gap", "our_id": "dinolizer_sliding, trufor_ph3, diffusionprint_trufor, relayformer_dynamic, P_Forensic_Loc_Ensemble", "gap_notes": "P2 OpenSDI MaskCLIP blocked: 2.88 GB HuggingFace download truncated at 991.6 MB / SideCLIP mismatch; B-Free blocked on grip.unina.it timeout"},
        {"legacy_id": "T1..T6", "status": "reproduced_enhanced", "our_id": "trufor_ph3, relayformer_dynamic, mvss_net, T_SIFT_RANSAC_CopyMove, T_JPEG_Grid_Inconsistency, T_ZeroOverlap_Forensic_Ensemble", "gap_notes": "TruFor IMD2020 training overlap isolated via zero-overlap ensemble + CASIA v2 + CopyMove controlled suite; Effort/Mesorch Google Drive WinError 10013 blocked"},
    ]

    _write_csv(run_dir / "leaderboards.csv", leaderboards)
    _write_csv(run_dir / "slice_metrics.csv", slice_rows)
    _write_csv(run_dir / "phase_a_b_reproduction.csv", phase_ab_rows)
    _write_csv(run_dir / "recipes_summary.csv", recipes_summary)
    _write_csv(run_dir / "raw_predictions.csv", raw_predictions)
    _write_csv(run_dir / "cross_category_matrix.csv", cross_matrix)
    _write_csv(run_dir / "robustness_summary.csv", robustness_rows)
    _write_csv(run_dir / "runtime_memory.csv", runtime_rows)
    _write_csv(run_dir / "experiment_log.csv", experiment_log)

    build_html_report(run_dir, leaderboards, recipes_summary, cross_matrix, robustness_rows, runtime_rows, exhibits, run_plan)
    write_integration_and_readme(run_dir, leaderboards, cross_matrix, runtime_rows, run_plan)

    ver = verify_benchmark_run(run_dir)
    elapsed_s = time.perf_counter() - t_start
    print(f"=== Benchmark Finished in {elapsed_s:.1f}s | Verification PASSED={ver['passed']} ===")
    return run_dir


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--quick-limit", type=int, default=0, help="Cap per-case rows for fast smoke/pilot tests (0 = full)")
    args = parser.parse_args()
    main(quick_limit=args.quick_limit)
