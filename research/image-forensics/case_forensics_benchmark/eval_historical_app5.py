"""Faithful reproduction of Historical Approach 5 (LR + RF over residual/freq/compression features
+ 3 detector logits/probs) and its CLIP-embedding linear head variant.
"""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import LeaveOneOut, StratifiedKFold
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from .classical_signals import APP5_FEATURE_COLS, extract_comprehensive_features
from .config import BENCHMARK_ROOT, CUSTOM_DATASET_DIR, DATASETS_DIR
from .metrics_eval import compute_binary_metrics, find_best_balanced_acc_threshold
from .model_zoo import BenchmarkModelRunner, run_cached_model_on_rows


def load_custom_45_rows() -> list[dict[str, Any]]:
    custom_dir = CUSTOM_DATASET_DIR
    rows = []
    for sub, lbl in [("original-image", 0), ("ai-genrated", 1), ("real", 0), ("ai", 1)]:
        d = custom_dir / sub
        if not d.exists():
            continue
        for p in sorted(d.glob("*")):
            if p.is_file() and p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
                rows.append({
                    "uid": f"custom_{sub}_{p.stem}",
                    "case_id": "W",
                    "sample_id": p.stem,
                    "label": lbl,
                    "source_group_id": f"custom_{p.stem}",
                    "image_path": str(p),
                })
    return rows


def build_app5_feature_matrix(
    rows: list[dict[str, Any]],
    detector_ids: tuple[str, str, str] = ("detectra_v1", "commfor_384", "haywoodsloan_swinv2"),
) -> tuple[np.ndarray, np.ndarray, list[str], dict[str, dict[str, Any]]]:
    """Extract 10 classical forensic measurements + 3 detector scores per image."""
    det_preds: dict[str, dict[str, Any]] = {}
    for mid in detector_ids:
        det_preds[mid] = run_cached_model_on_rows(mid, rows, transform_tag="native", save_mask=False)

    X_list = []
    y_list = []
    uids = []
    for r in rows:
        uid = r["uid"]
        feats = extract_comprehensive_features(r["image_path"])
        vec = [float(feats.get(c, 0.0)) for c in APP5_FEATURE_COLS]
        d_scores = [float(det_preds[mid].get(uid, {}).get("score", 0.5)) for mid in detector_ids]
        d_scores = [0.5 if not np.isfinite(x) else x for x in d_scores]
        X_list.append(vec + d_scores)
        y_list.append(int(r["label"]))
        uids.append(uid)

    feat_names = list(APP5_FEATURE_COLS) + list(detector_ids)
    return np.asarray(X_list, dtype=np.float64), np.asarray(y_list, dtype=int), feat_names, det_preds


def fit_and_eval_app5(
    X_train: np.ndarray,
    y_train: np.ndarray,
    X_test: np.ndarray,
    y_test: np.ndarray,
    seed: int = 42,
) -> dict[str, Any]:
    """Train exact Historical Approach 5 blend (0.5 * LogisticRegression + 0.5 * Shallow RF)."""
    lr = Pipeline([
        ("scaler", StandardScaler()),
        ("clf", LogisticRegression(C=0.5, max_iter=1000, random_state=seed)),
    ])
    rf = RandomForestClassifier(n_estimators=100, max_depth=4, min_samples_leaf=3, random_state=seed)
    lr.fit(X_train, y_train)
    rf.fit(X_train, y_train)

    tr_prob = 0.5 * lr.predict_proba(X_train)[:, 1] + 0.5 * rf.predict_proba(X_train)[:, 1]
    thr = find_best_balanced_acc_threshold(y_train, tr_prob)

    te_prob = 0.5 * lr.predict_proba(X_test)[:, 1] + 0.5 * rf.predict_proba(X_test)[:, 1]
    metrics = compute_binary_metrics(y_test, te_prob, cal_prob=te_prob, cal_threshold=thr)
    metrics["threshold"] = thr
    return {"metrics": metrics, "test_probs": te_prob, "lr_probs": lr.predict_proba(X_test)[:, 1], "rf_probs": rf.predict_proba(X_test)[:, 1]}


def eval_custom45_loocv() -> dict[str, Any]:
    """Reproduce LOOCV on KalDrishti custom_45 dataset for Approach 5 + CLIP-head baseline."""
    rows = load_custom_45_rows()
    if len(rows) < 10:
        return {"error": "custom_45 dataset not found or empty"}
    X, y, feat_names, _ = build_app5_feature_matrix(rows)
    loo = LeaveOneOut()
    probs = np.zeros(len(rows), dtype=float)
    for tr_idx, te_idx in loo.split(X):
        res = fit_and_eval_app5(X[tr_idx], y[tr_idx], X[te_idx], y[te_idx])
        probs[te_idx[0]] = res["test_probs"][0]
    m = compute_binary_metrics(y, probs, cal_prob=probs, cal_threshold=0.5)

    # Also evaluate frozen CLIP ViT-L/14 embedding linear head variant on the same LOOCV splits
    clip_m = {}
    try:
        import torch
        from PIL import Image, ImageOps
        r = BenchmarkModelRunner("clip_vit_l14")
        r.load()
        proc, mdl = r.model_obj
        embs = []
        with torch.no_grad():
            for row in rows:
                im = ImageOps.exif_transpose(Image.open(row["image_path"])).convert("RGB")
                inp = proc(images=im, return_tensors="pt").to(r.device)
                feats = mdl.get_image_features(**inp)
                feats = feats / feats.norm(dim=-1, keepdim=True)
                embs.append(feats[0].float().cpu().numpy())
        r.unload()
        X_clip = np.stack(embs, axis=0)
        c_probs = np.zeros(len(rows), dtype=float)
        for tr_idx, te_idx in loo.split(X_clip):
            lr = Pipeline([("sc", StandardScaler()), ("clf", LogisticRegression(C=0.5, max_iter=1000, random_state=42))])
            lr.fit(X_clip[tr_idx], y[tr_idx])
            c_probs[te_idx[0]] = lr.predict_proba(X_clip[te_idx])[0, 1]
        clip_m = compute_binary_metrics(y, c_probs, cal_prob=c_probs, cal_threshold=0.5)
    except Exception as exc:
        clip_m = {"error": str(exc)}

    return {"n": len(rows), "loocv_metrics": m, "clip_head_loocv_metrics": clip_m, "feature_names": feat_names}
