"""Uniform evaluation metrics, pixel/boundary/foreground localization, calibration, and source-grouped 95% CIs."""

from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    average_precision_score,
    balanced_accuracy_score,
    brier_score_loss,
    f1_score,
    roc_auc_score,
    roc_curve,
)


def compute_ece(y_true: np.ndarray, y_prob: np.ndarray, n_bins: int = 10) -> float:
    bins = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    n = len(y_true)
    if n == 0:
        return float("nan")
    for b0, b1 in zip(bins[:-1], bins[1:]):
        mask = (y_prob >= b0) & (y_prob < b1 if b1 < 1.0 else y_prob <= b1)
        if mask.any():
            acc = float(y_true[mask].mean())
            conf = float(y_prob[mask].mean())
            ece += (float(mask.sum()) / n) * abs(acc - conf)
    return float(ece)


def tpr_at_fpr_budget(y_true: np.ndarray, y_score: np.ndarray, max_fpr: float) -> tuple[float, float]:
    """Return (best TPR achievable at FPR <= max_fpr, threshold)."""
    if len(np.unique(y_true)) < 2:
        return float("nan"), 0.5
    fpr, tpr, thr = roc_curve(y_true, y_score)
    valid = np.where(fpr <= max_fpr)[0]
    if len(valid) == 0:
        return 0.0, float(thr[0])
    idx = valid[-1]
    return float(tpr[idx]), float(thr[idx])


def find_best_balanced_acc_threshold(y_true: np.ndarray, y_score: np.ndarray) -> float:
    """Grid search threshold maximizing balanced accuracy on validation/cal data only."""
    if len(y_true) == 0 or len(np.unique(y_true)) < 2:
        return 0.5
    qs = np.unique(np.quantile(y_score, np.linspace(0.02, 0.98, 97)))
    best_t, best_ba = 0.5, -1.0
    for t in qs:
        ba = balanced_accuracy_score(y_true, (y_score >= t).astype(int))
        if ba > best_ba:
            best_ba = ba
            best_t = float(t)
    return best_t


def fit_platt_calibrator(scores: np.ndarray, labels: np.ndarray) -> LogisticRegression | None:
    if len(np.unique(labels)) < 2 or len(scores) < 12:
        return None
    lr = LogisticRegression(C=1.0, max_iter=500)
    lr.fit(scores.reshape(-1, 1), labels.astype(int))
    return lr


def apply_platt_calibrator(calibrator: LogisticRegression | None, scores: np.ndarray) -> np.ndarray:
    if calibrator is None:
        return np.clip(scores, 0.0, 1.0)
    return calibrator.predict_proba(scores.reshape(-1, 1))[:, 1]


def compute_binary_metrics(
    y_true: np.ndarray,
    y_score: np.ndarray,
    cal_prob: np.ndarray | None = None,
    cal_threshold: float = 0.5,
) -> dict[str, float]:
    """Compute comprehensive binary detection & calibration metrics cleanly."""
    y_true = np.asarray(y_true, dtype=int)
    y_score = np.asarray(y_score, dtype=float)
    valid = np.isfinite(y_score)
    y_true = y_true[valid]
    y_score = y_score[valid]
    prob = np.asarray(cal_prob, dtype=float)[valid] if cal_prob is not None else np.clip(y_score, 0.0, 1.0)

    n = len(y_true)
    pos = int((y_true == 1).sum())
    neg = int((y_true == 0).sum())
    if n == 0 or pos == 0 or neg == 0:
        pred = (y_score >= cal_threshold).astype(int)
        acc = float((pred == y_true).mean()) if n > 0 else float("nan")
        return {
            "n": float(n),
            "pos": float(pos),
            "neg": float(neg),
            "roc_auc": float("nan"),
            "pr_auc": float("nan"),
            "bacc_raw05": acc,
            "bacc_cal": acc,
            "f1_cal": float("nan"),
            "tpr_at_fpr5": float("nan"),
            "tpr_at_fpr1": float("nan"),
            "fpr_at_cal": float((pred[y_true == 0] == 1).mean()) if neg > 0 else float("nan"),
            "tpr_at_cal": float((pred[y_true == 1] == 1).mean()) if pos > 0 else float("nan"),
            "brier": float(brier_score_loss(y_true, np.clip(prob, 0.0, 1.0))) if n > 0 else float("nan"),
            "ece": compute_ece(y_true, np.clip(prob, 0.0, 1.0)),
        }

    pred05 = (y_score >= 0.5).astype(int)
    pred_cal = (prob >= cal_threshold).astype(int)
    tpr5, _ = tpr_at_fpr_budget(y_true, y_score, 0.05)
    tpr1, _ = tpr_at_fpr_budget(y_true, y_score, 0.01)

    return {
        "n": float(n),
        "pos": float(pos),
        "neg": float(neg),
        "roc_auc": float(roc_auc_score(y_true, y_score)),
        "pr_auc": float(average_precision_score(y_true, y_score)),
        "bacc_raw05": float(balanced_accuracy_score(y_true, pred05)),
        "bacc_cal": float(balanced_accuracy_score(y_true, pred_cal)),
        "f1_cal": float(f1_score(y_true, pred_cal, zero_division=0)),
        "tpr_at_fpr5": float(tpr5),
        "tpr_at_fpr1": float(tpr1),
        "fpr_at_cal": float((pred_cal[y_true == 0] == 1).mean()),
        "tpr_at_cal": float((pred_cal[y_true == 1] == 1).mean()),
        "brier": float(brier_score_loss(y_true, np.clip(prob, 0.0, 1.0))),
        "ece": float(compute_ece(y_true, np.clip(prob, 0.0, 1.0))),
    }


def group_bootstrap_ci(
    y_true: np.ndarray,
    y_score: np.ndarray,
    groups: list[str],
    metric: str = "roc_auc",
    n_boot: int = 2000,
    seed: int = 42,
    threshold: float = 0.5,
) -> tuple[float, float, float]:
    """Source-grouped bootstrap 95% CI [point, low, high] preventing within-group correlation."""
    y_true = np.asarray(y_true, dtype=int)
    y_score = np.asarray(y_score, dtype=float)
    valid = np.isfinite(y_score)
    y_true = y_true[valid]
    y_score = y_score[valid]
    g_arr = [groups[i] for i in range(len(groups)) if valid[i]]

    if len(y_true) < 10 or len(np.unique(y_true)) < 2:
        val = float("nan")
        return val, val, val

    def _calc(yt: np.ndarray, ys: np.ndarray) -> float:
        if len(np.unique(yt)) < 2:
            return float("nan")
        if metric == "roc_auc":
            return float(roc_auc_score(yt, ys))
        if metric == "pr_auc":
            return float(average_precision_score(yt, ys))
        return float(balanced_accuracy_score(yt, (ys >= threshold).astype(int)))

    point = _calc(y_true, y_score)
    uniq = sorted(set(g_arr))
    grp_indices: dict[str, list[int]] = {g: [] for g in uniq}
    for i, g in enumerate(g_arr):
        grp_indices[g].append(i)

    rng = np.random.default_rng(seed)
    n_u = len(uniq)
    boots = []
    for _ in range(n_boot):
        picked = rng.integers(0, n_u, size=n_u)
        idxs = [i for u_i in picked for i in grp_indices[uniq[u_i]]]
        v = _calc(y_true[idxs], y_score[idxs])
        if math.isfinite(v):
            boots.append(v)

    if len(boots) < 50:
        return point, float("nan"), float("nan")
    lo, hi = np.percentile(boots, [2.5, 97.5])
    return float(point), float(lo), float(hi)


def compute_pixel_localization_metrics(
    pred_mask_path: str,
    gt_mask_path: str,
    fg_mask_path: str = "",
    boundary_mask_path: str = "",
    thr: float = 0.5,
) -> dict[str, float]:
    """Compute pixel IoU, F1, foreground FPR, and boundary-band IoU on 2D probability maps."""
    p_im = cv2.imread(pred_mask_path, cv2.IMREAD_GRAYSCALE)
    g_im = cv2.imread(gt_mask_path, cv2.IMREAD_GRAYSCALE)
    if p_im is None or g_im is None:
        return {}
    if p_im.shape != g_im.shape:
        p_im = cv2.resize(p_im, (g_im.shape[1], g_im.shape[0]), interpolation=cv2.INTER_LINEAR)

    prob = p_im.astype(np.float32) / 255.0
    gt = g_im > 127
    pred = prob >= thr

    inter = float(np.logical_and(pred, gt).sum())
    union = float(np.logical_or(pred, gt).sum())
    iou = inter / union if union > 0 else (1.0 if not gt.any() else 0.0)
    f1 = (2.0 * inter) / (pred.sum() + gt.sum()) if (pred.sum() + gt.sum()) > 0 else (1.0 if not gt.any() else 0.0)
    gt_recall = inter / float(gt.sum()) if gt.any() else float("nan")

    res: dict[str, float] = {
        "pixel_iou": float(iou),
        "pixel_f1": float(f1),
        "edited_area_recall": float(gt_recall),
        "pred_mean": float(prob.mean()),
    }

    if fg_mask_path:
        fg_im = cv2.imread(fg_mask_path, cv2.IMREAD_GRAYSCALE)
        if fg_im is not None:
            if fg_im.shape != g_im.shape:
                fg_im = cv2.resize(fg_im, (g_im.shape[1], g_im.shape[0]), interpolation=cv2.INTER_NEAREST)
            fg = fg_im > 127
            # Preserved foreground is FG pixels NOT inside GT edited mask
            preserved_fg = np.logical_and(fg, ~gt)
            res["fg_fpr"] = float(pred[preserved_fg].mean()) if preserved_fg.any() else float("nan")

    if boundary_mask_path:
        bd_im = cv2.imread(boundary_mask_path, cv2.IMREAD_GRAYSCALE)
        if bd_im is not None:
            if bd_im.shape != g_im.shape:
                bd_im = cv2.resize(bd_im, (g_im.shape[1], g_im.shape[0]), interpolation=cv2.INTER_NEAREST)
            bd = bd_im > 127
            if bd.any():
                b_pred = pred[bd]
                b_gt = gt[bd]
                b_inter = float(np.logical_and(b_pred, b_gt).sum())
                b_union = float(np.logical_or(b_pred, b_gt).sum())
                res["boundary_iou"] = b_inter / b_union if b_union > 0 else float("nan")
                res["boundary_mean_prob"] = float(prob[bd].mean())
    return res
