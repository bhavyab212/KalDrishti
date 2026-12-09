"""Classical physical, spectral, compression, copy-move, segmentation, and reference-alignment signals."""
from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps
from scipy import ndimage
from skimage.feature import graycomatrix, graycoprops


APP5_FEATURE_COLS = [
    "score_haywoodsloan_swinv2",
    "score_detectra_v1",
    "score_mvss_net",
    "hf_energy_ratio",
    "noise_cv",
    "kurtosis",
    "ela_max",
    "ela_mean",
    "bac_h",
    "glcm_energy",
]

GLOBAL_FEATURE_COLS = [
    "hf_energy_ratio",
    "noise_cv",
    "kurtosis",
    "noise_var_est",
    "cfa_energy",
    "ela_mean",
    "ela_max",
    "bac_h",
    "glcm_homo",
    "glcm_energy",
]


def load_oriented_rgb(path: Path) -> tuple[np.ndarray, dict[str, Any]]:
    with Image.open(path) as opened:
        fmt = opened.format or path.suffix.lstrip(".").upper()
        exif_orient = int(opened.getexif().get(274, 1)) if hasattr(opened, "getexif") else 1
        n_frames = getattr(opened, "n_frames", 1)
        oriented = ImageOps.exif_transpose(opened)
        mode = oriented.mode
        if "A" in oriented.getbands() or "transparency" in oriented.info:
            rgba = oriented.convert("RGBA")
            bg = Image.new("RGB", rgba.size, "white")
            bg.paste(rgba, mask=rgba.getchannel("A"))
            rgb_img = bg
        else:
            rgb_img = oriented.convert("RGB")
        arr = np.asarray(rgb_img, dtype=np.uint8)
        meta = {
            "format": fmt,
            "width": int(arr.shape[1]),
            "height": int(arr.shape[0]),
            "exif_orientation": exif_orient,
            "original_mode": mode,
            "n_frames": int(n_frames),
        }
        return arr, meta


def extract_comprehensive_features(img_path: str | Path) -> dict[str, float]:
    """Exact reproduction of run_all_forensic_approaches.extract_comprehensive_features."""
    img_bgr = cv2.imread(str(img_path))
    if img_bgr is None:
        arr, _ = load_oriented_rgb(Path(img_path))
        img_bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)

    img_rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB).astype(np.float64)
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float64)
    h, w = gray.shape

    mu = ndimage.uniform_filter(gray, size=3)
    mu_sq = ndimage.uniform_filter(gray ** 2, size=3)
    var = np.maximum(0, mu_sq - mu ** 2)
    noise_var_est = float(np.percentile(var, 10))
    wiener = mu + (np.maximum(0, var - noise_var_est) / (var + 1e-6)) * (gray - mu)
    residual = gray - wiener
    res_var = float(np.var(residual) + 1e-8)
    kurtosis = float(np.mean(residual ** 4) / (res_var ** 2))

    hb, wb = max(1, h // 16), max(1, w // 16)
    p_vars = [
        np.var(residual[i * 16 : (i + 1) * 16, j * 16 : (j + 1) * 16])
        for i in range(hb)
        for j in range(wb)
    ]
    noise_cv = float(np.std(p_vars) / (np.mean(p_vars) + 1e-6))

    fshift = np.fft.fftshift(np.fft.fft2(gray))
    psd = np.abs(fshift) ** 2
    cy, cx = h // 2, w // 2
    y, x = np.ogrid[:h, :w]
    dist = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    max_r = int(min(cy, cx))
    hf_mask = dist > (0.75 * max_r)
    hf_energy_ratio = float(np.sum(psd[hf_mask]) / (np.sum(psd) + 1e-8))

    _, enc = cv2.imencode(".jpg", img_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    dec = cv2.imdecode(enc, cv2.IMREAD_COLOR)
    ela_diff = np.abs(img_bgr.astype(np.float32) - dec.astype(np.float32))
    ela_mean = float(np.mean(ela_diff))
    ela_max = float(np.max(ela_diff))

    diff_h = np.abs(gray[1:, :] - gray[:-1, :])
    bh = diff_h[7::8, :]
    ih_mean = (np.sum(diff_h) - np.sum(bh)) / (diff_h.size - bh.size + 1e-6)
    bac_h = float(np.mean(bh) / (ih_mean + 1e-6))

    step = 2 if max(h, w) > 400 else 1
    glcm = graycomatrix(
        gray.astype(np.uint8)[::step, ::step],
        distances=[1],
        angles=[0],
        levels=256,
        symmetric=True,
        normed=True,
    )
    glcm_homo = float(graycoprops(glcm, "homogeneity")[0, 0])
    glcm_energy = float(graycoprops(glcm, "energy")[0, 0])

    cfa_diff = img_rgb[:, :, 0] - 2 * img_rgb[:, :, 1] + img_rgb[:, :, 2]
    cfa_fft = np.abs(np.fft.fftshift(np.fft.fft2(cfa_diff)))
    cfa_energy = float(np.std(cfa_fft) / (np.mean(cfa_fft) + 1e-6))

    return {
        "noise_var_est": noise_var_est,
        "kurtosis": kurtosis,
        "noise_cv": noise_cv,
        "hf_energy_ratio": hf_energy_ratio,
        "ela_mean": ela_mean,
        "ela_max": ela_max,
        "bac_h": bac_h,
        "glcm_homo": glcm_homo,
        "glcm_energy": glcm_energy,
        "cfa_energy": cfa_energy,
    }


def extract_patch_features(path: str | Path) -> dict[str, float]:
    """Exact reproduction of extract_screening_spike.patch_features (smooth vs textured residuals + phase)."""
    gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if gray is None:
        arr, _ = load_oriented_rgb(Path(path))
        gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
    gray = gray.astype(np.float32) / 255.0
    side = 64
    h, w = gray.shape
    if min(h, w) < side:
        gray = cv2.resize(gray, (max(w, side), max(h, side)), interpolation=cv2.INTER_CUBIC)
        h, w = gray.shape
    coords = ((int(y), int(x)) for y in np.linspace(0, h - side, 5) for x in np.linspace(0, w - side, 5))
    patches = np.stack([gray[y : y + side, x : x + side] for y, x in coords])
    texture = np.mean(np.abs(np.diff(patches, axis=1)), axis=(1, 2))
    texture += np.mean(np.abs(np.diff(patches, axis=2)), axis=(1, 2))
    order = np.argsort(texture, kind="stable")
    win = np.outer(np.hanning(side), np.hanning(side))
    fy = np.fft.fftfreq(side)[:, None]
    fx = np.fft.rfftfreq(side)[None, :]
    rad = np.sqrt(fy * fy + fx * fx)
    bands = [(rad >= lo) & (rad < hi) for lo, hi in ((0.06, 0.15), (0.15, 0.25), (0.25, 0.37), (0.37, 0.52))]
    metrics = []
    for patch in patches:
        residual = patch - cv2.GaussianBlur(patch, (0, 0), 0.75)
        spectrum = np.fft.rfft2(residual * win)
        power = np.abs(spectrum) ** 2
        energy = np.array([np.mean(power[b]) for b in bands]) + 1e-12
        logenergy = np.log(energy)
        phase = spectrum / np.maximum(np.abs(spectrum), 1e-9)
        phase_step = phase[:, 1:] * phase[:, :-1].conj()
        match = (rad[:, 1:] >= 0.12) & (rad[:, 1:] <= 0.44)
        radius = np.sum(residual * residual) + 1e-9
        block = np.mean(np.abs(residual[8:] - residual[:-8]))
        neighbor = np.mean(np.abs(residual[1:] - residual[:-1]))
        abs_res = np.abs(residual)
        metrics.append([
            np.log(np.median(abs_res) + 1e-6),
            np.log(np.percentile(abs_res, 90) + 1e-6),
            logenergy[1] - logenergy[0],
            logenergy[2] - logenergy[1],
            logenergy[3] - logenergy[2],
            np.abs(phase_step[match].mean()),
            np.sum(residual[1:] * residual[:-1]) / radius,
            np.sum(residual[2:] * residual[:-2]) / radius,
            np.log((block + 1e-6) / (neighbor + 1e-6)),
        ])
    values = np.asarray(metrics)
    names = ("mad", "tail", "slope_low", "slope_mid", "slope_high", "phase", "lag1", "lag2", "lag8_ratio")
    subsets = {
        "smooth": np.median(values[order[:7]], axis=0),
        "textured": np.median(values[order[-7:]], axis=0),
        "spread": np.percentile(values, 75, axis=0) - np.percentile(values, 25, axis=0),
    }
    subsets["contrast"] = subsets["textured"] - subsets["smooth"]
    return {
        f"patch_{group}_{name}": float(value)
        for group, row in subsets.items()
        for name, value in zip(names, row)
    }


def detect_copymove_sift_ransac(
    rgb: np.ndarray,
    max_side: int = 1024,
    min_spatial_sep_px: float = 24.0,
    ratio_thresh: float = 0.72,
    min_inliers: int = 8,
) -> dict[str, Any]:
    """Explicit keypoint copy-move detector with geometric RANSAC verification and zero-displacement exclusion."""
    h0, w0 = rgb.shape[:2]
    scale = min(1.0, max_side / max(h0, w0))
    if scale < 1.0:
        img = cv2.resize(rgb, (max(1, round(w0 * scale)), max(1, round(h0 * scale))), interpolation=cv2.INTER_AREA)
    else:
        img = rgb
    gray = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
    h, w = gray.shape

    sift = cv2.SIFT_create(nfeatures=3000, contrastThreshold=0.02, edgeThreshold=12)
    kps, des = sift.detectAndCompute(gray, None)
    heatmap = np.zeros((h, w), dtype=np.float32)

    if des is None or len(kps) < 10:
        return {
            "score": 0.0,
            "inliers": 0,
            "cluster_pairs": 0,
            "map": cv2.resize(heatmap, (w0, h0), interpolation=cv2.INTER_LINEAR),
            "keypoints": 0 if kps is None else len(kps),
        }

    bf = cv2.BFMatcher(cv2.NORM_L2)
    matches = bf.knnMatch(des, des, k=4)
    pts = np.float32([kp.pt for kp in kps])

    src_pts, dst_pts = [], []
    for row in matches:
        for m in row:
            if m.queryIdx == m.trainIdx:
                continue
            p1, p2 = pts[m.queryIdx], pts[m.trainIdx]
            dist_spatial = float(np.linalg.norm(p1 - p2))
            if dist_spatial < min_spatial_sep_px:
                continue
            # Compare against next non-self distant match if available
            others = [x for x in row if x.trainIdx != m.queryIdx and np.linalg.norm(pts[x.trainIdx] - p1) >= min_spatial_sep_px]
            if len(others) >= 2 and others[0].queryIdx == m.queryIdx:
                if others[0].distance < ratio_thresh * others[1].distance:
                    src_pts.append(p1)
                    dst_pts.append(pts[others[0].trainIdx])
            break

    if len(src_pts) < min_inliers:
        return {
            "score": float(min(0.45, len(src_pts) / (min_inliers * 2.5))),
            "inliers": 0,
            "candidate_matches": len(src_pts),
            "map": cv2.resize(heatmap, (w0, h0), interpolation=cv2.INTER_LINEAR),
            "keypoints": len(kps),
        }

    src_arr = np.float32(src_pts)
    dst_arr = np.float32(dst_pts)
    M, mask = cv2.estimateAffine2D(src_arr, dst_arr, method=cv2.RANSAC, ransacReprojThreshold=4.0, maxIters=2000)
    if M is None or mask is None:
        return {
            "score": 0.1,
            "inliers": 0,
            "candidate_matches": len(src_pts),
            "map": cv2.resize(heatmap, (w0, h0), interpolation=cv2.INTER_LINEAR),
            "keypoints": len(kps),
        }

    inlier_idx = np.flatnonzero(mask.ravel() == 1)
    n_inliers = int(len(inlier_idx))
    # Reject degenerate identity/near-zero transforms or collinear lines
    det = abs(float(np.linalg.det(M[:, :2])))
    if det < 0.2 or det > 5.0:
        n_inliers = 0

    if n_inliers >= min_inliers:
        in_src = src_arr[inlier_idx]
        in_dst = dst_arr[inlier_idx]
        # Verify spatial spread (avoid tiny 2px textured edge cluster)
        spread_src = float(np.std(in_src[:, 0]) + np.std(in_src[:, 1]))
        spread_dst = float(np.std(in_dst[:, 0]) + np.std(in_dst[:, 1]))
        if min(spread_src, spread_dst) < 6.0:
            n_inliers = 0
        else:
            radius = max(12, int(round(min(h, w) * 0.035)))
            for p in np.vstack([in_src, in_dst]):
                cv2.circle(heatmap, (int(round(p[0])), int(round(p[1]))), radius, 1.0, -1)
            heatmap = cv2.GaussianBlur(heatmap, (0, 0), radius * 0.5)
            if heatmap.max() > 0:
                heatmap = np.clip(heatmap / max(float(heatmap.max()), 1e-6), 0.0, 1.0)

    # Smooth monotonic score calibrated on inlier count above threshold
    score = float(1.0 / (1.0 + np.exp(-(n_inliers - (min_inliers + 4)) / 3.5))) if n_inliers > 0 else 0.05
    return {
        "score": score,
        "inliers": n_inliers,
        "candidate_matches": len(src_pts),
        "map": cv2.resize(heatmap, (w0, h0), interpolation=cv2.INTER_LINEAR),
        "keypoints": len(kps),
    }


def compute_local_jpeg_grid_map(rgb: np.ndarray) -> tuple[np.ndarray, float]:
    """Local 8x8 JPEG block-boundary inconsistency map and global discontinuity ratio."""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    h, w = gray.shape
    diff_v = np.abs(np.diff(gray, axis=0, prepend=gray[:1, :]))
    diff_h = np.abs(np.diff(gray, axis=1, prepend=gray[:, :1]))
    b_v = np.zeros_like(gray)
    b_h = np.zeros_like(gray)
    b_v[8::8, :] = diff_v[8::8, :]
    b_h[:, 8::8] = diff_h[:, 8::8]
    grid_energy = cv2.boxFilter(b_v + b_h, -1, (32, 32))
    interior_energy = cv2.boxFilter(diff_v + diff_h, -1, (32, 32)) + 1e-4
    ratio_map = grid_energy / interior_energy
    # Variance of local grid ratio indicates spliced regions with misaligned/double JPEG grid
    local_dev = np.abs(ratio_map - np.median(ratio_map))
    norm_map = np.clip(local_dev / (np.percentile(local_dev, 99) + 1e-4), 0.0, 1.0)
    score = float(np.clip(np.std(ratio_map) * 4.0, 0.0, 1.0))
    return norm_map.astype(np.float32), score


def register_and_compare_reference(
    questioned_rgb: np.ndarray,
    reference_rgb: np.ndarray,
    method: str = "homography_sift_akaze",
    max_side: int = 1024,
) -> dict[str, Any]:
    """Register candidate reference to questioned image and compute overlap + localized difference."""
    qh0, qw0 = questioned_rgb.shape[:2]
    rh0, rw0 = reference_rgb.shape[:2]
    q_scale = min(1.0, max_side / max(qh0, qw0))
    r_scale = min(1.0, max_side / max(rh0, rw0))

    target = cv2.resize(questioned_rgb, (max(1, round(qw0 * q_scale)), max(1, round(qh0 * q_scale))), interpolation=cv2.INTER_AREA)
    source = cv2.resize(reference_rgb, (max(1, round(rw0 * r_scale)), max(1, round(rh0 * r_scale))), interpolation=cv2.INTER_AREA)
    th, tw = target.shape[:2]

    if target.shape == source.shape and np.array_equal(target, source):
        return {
            "matched": True,
            "alignment": "identity",
            "overlap_ratio": 1.0,
            "mean_diff": 0.0,
            "p99_diff": 0.0,
            "changed_area_frac": 0.0,
            "inliers": 999,
            "spread": 1.0,
            "diff_map": np.zeros((qh0, qw0), dtype=np.float32),
            "valid_mask": np.ones((qh0, qw0), dtype=bool),
        }

    t_gray = cv2.cvtColor(target, cv2.COLOR_RGB2GRAY)
    s_gray = cv2.cvtColor(source, cv2.COLOR_RGB2GRAY)

    det = cv2.SIFT_create(nfeatures=2000)
    kp_s, des_s = det.detectAndCompute(s_gray, None)
    kp_t, des_t = det.detectAndCompute(t_gray, None)
    norm_type = cv2.NORM_L2

    if (des_s is None or des_t is None or len(kp_s) < 12 or len(kp_t) < 12) and method != "app_sift_affine":
        akaze = cv2.AKAZE_create()
        kp_s, des_s = akaze.detectAndCompute(s_gray, None)
        kp_t, des_t = akaze.detectAndCompute(t_gray, None)
        norm_type = cv2.NORM_HAMMING

    if des_s is None or des_t is None or len(kp_s) < 8 or len(kp_t) < 8:
        return {"matched": False, "alignment": "insufficient_features", "overlap_ratio": 0.0, "inliers": 0, "mean_diff": 0.0, "p99_diff": 0.0, "changed_area_frac": 0.0}

    matches = cv2.BFMatcher(norm_type).knnMatch(des_s, des_t, k=2)
    good = [pair[0] for pair in matches if len(pair) == 2 and pair[0].distance < 0.72 * pair[1].distance]
    if len(good) < 12:
        return {"matched": False, "alignment": "few_matches", "overlap_ratio": 0.0, "inliers": len(good), "mean_diff": 0.0, "p99_diff": 0.0, "changed_area_frac": 0.0}

    src_xy = np.float32([kp_s[m.queryIdx].pt for m in good])
    dst_xy = np.float32([kp_t[m.trainIdx].pt for m in good])

    if method == "app_sift_affine":
        M, inlier = cv2.estimateAffinePartial2D(src_xy, dst_xy, method=cv2.RANSAC, ransacReprojThreshold=3.0)
        align_name = "affine-sift"
        if M is None or inlier is None or not np.isfinite(M).all():
            return {"matched": False, "alignment": "no_affine", "overlap_ratio": 0.0, "inliers": 0, "mean_diff": 0.0, "p99_diff": 0.0, "changed_area_frac": 0.0}
        support = int(inlier.sum())
        pts = dst_xy[inlier.ravel() == 1]
        spread = cv2.contourArea(cv2.convexHull(pts)) / (th * tw) if len(pts) >= 3 else 0.0
        if support < 12 or support / len(good) < 0.50 or spread < 0.035:
            return {"matched": False, "alignment": "low_support", "overlap_ratio": 0.0, "inliers": support, "spread": float(spread), "mean_diff": 0.0, "p99_diff": 0.0, "changed_area_frac": 0.0}
        warped = cv2.warpAffine(source, M, (tw, th))
        valid = cv2.warpAffine(np.full((source.shape[0], source.shape[1]), 255, np.uint8), M, (tw, th), flags=cv2.INTER_NEAREST) > 0
    else:
        H, inlier = cv2.findHomography(src_xy, dst_xy, cv2.RANSAC, 4.0)
        align_name = "homography-sift-akaze"
        if H is None or inlier is None or not np.isfinite(H).all():
            return {"matched": False, "alignment": "no_homography", "overlap_ratio": 0.0, "inliers": 0, "mean_diff": 0.0, "p99_diff": 0.0, "changed_area_frac": 0.0}
        support = int(inlier.sum())
        pts = dst_xy[inlier.ravel() == 1]
        spread = cv2.contourArea(cv2.convexHull(pts)) / (th * tw) if len(pts) >= 3 else 0.0
        if support < 15 or support / len(good) < 0.45 or spread < 0.04:
            return {"matched": False, "alignment": "low_support", "overlap_ratio": 0.0, "inliers": support, "spread": float(spread), "mean_diff": 0.0, "p99_diff": 0.0, "changed_area_frac": 0.0}
        warped = cv2.warpPerspective(source, H, (tw, th))
        valid = cv2.warpPerspective(np.full((source.shape[0], source.shape[1]), 255, np.uint8), H, (tw, th), flags=cv2.INTER_NEAREST) > 0

    overlap = float(valid.mean())
    if overlap < 0.35:
        return {"matched": False, "alignment": "low_overlap", "overlap_ratio": overlap, "inliers": support, "spread": float(spread), "mean_diff": 0.0, "p99_diff": 0.0, "changed_area_frac": 0.0}

    # Color normalization (median offset + robust scale per channel inside valid overlap)
    t_f = target.astype(np.float32)
    w_f = warped.astype(np.float32)
    offset = np.median((t_f - w_f)[valid], axis=0)
    raw_diff = np.abs(t_f - w_f - offset).mean(axis=2) / 255.0
    # Smooth tiny 1-2px resampling edge jitter
    diff_smooth = cv2.GaussianBlur(raw_diff, (5, 5), 1.0)
    diff_smooth[~valid] = 0.0

    # Wrong-reference sanity check: if normalized median residual across entire overlap is huge (>0.18), reject match
    med_diff = float(np.median(diff_smooth[valid]))
    if method != "app_sift_affine" and med_diff > 0.18:
        return {"matched": False, "alignment": "residual_mismatch_rejected", "overlap_ratio": overlap, "inliers": support, "spread": float(spread), "mean_diff": med_diff, "p99_diff": float(np.percentile(diff_smooth[valid], 99)), "changed_area_frac": 0.0}

    changed_frac = float((diff_smooth[valid] >= 0.08).mean())
    diff_full = cv2.resize(diff_smooth, (qw0, qh0), interpolation=cv2.INTER_LINEAR)
    valid_full = cv2.resize(valid.astype(np.uint8), (qw0, qh0), interpolation=cv2.INTER_NEAREST) > 0
    return {
        "matched": True,
        "alignment": align_name,
        "overlap_ratio": overlap,
        "inliers": support,
        "spread": float(spread),
        "mean_diff": float(diff_smooth[valid].mean()),
        "p99_diff": float(np.percentile(diff_smooth[valid], 99)),
        "changed_area_frac": changed_frac,
        "diff_map": diff_full.astype(np.float32),
        "valid_mask": valid_full,
    }
