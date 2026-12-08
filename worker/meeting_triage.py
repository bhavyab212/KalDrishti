"""Local cascaded meeting-stream triage worker (JSON-lines stdin/stdout)."""
from __future__ import annotations

import base64
from collections import deque
from dataclasses import dataclass, field, replace
import hashlib
import io
import json
import math
import os
from pathlib import Path
import sys
import time
import uuid

# Ensure bundled worker modules resolve cleanly on Windows embeddable Python.
sys.path.insert(0, str(Path(__file__).resolve().parent))

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")


def _offline_audit_hook(event: str, _args: object) -> None:
    if event in {
        "socket.socket",
        "socket.connect",
        "socket.getaddrinfo",
        "socket.gethostbyname",
        "socket.gethostbyaddr",
    }:
        raise PermissionError("Meeting triage worker operates strictly offline.")


sys.addaudithook(_offline_audit_hook)

import cv2  # noqa: E402
import numpy as np  # noqa: E402
from PIL import Image, ImageFile  # noqa: E402

ImageFile.LOAD_TRUNCATED_IMAGES = False

YUNET_FILENAME = "face_detection_yunet_2023mar.onnx"
YUNET_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
MAX_FRAME_BYTES = 512 * 1024
DISMISS_COOLDOWN_MS = 20_000
SUSTAINED_WINDOW_MS = 5_000
COUNT_WINDOW_SIZE = 5
COUNT_HIT_THRESHOLD = 3
COUNT_HIT_MAX_AGE_MS = 10_000
LATENCY_BUDGET_MS = 250.0
CAVEAT_TEXT = "Triage indicator on compressed meeting stream — verify before acting."

VALID_PLATFORMS = {"google_meet", "zoom_web", "generic"}
VALID_SENSITIVITIES = {"conservative", "balanced", "strict"}
COUNT_CATEGORIES = ("face_swap", "person_swap", "multiple_faces")
SUSTAINED_CATEGORIES = ("off_screen_gaze", "replay_loop")

CATEGORY_SEVERITY = {
    "face_swap": "high",
    "person_swap": "high",
    "multiple_faces": "attention",
    "replay_loop": "attention",
    "off_screen_gaze": "attention",
}

SENSITIVITY_PRESETS = {
    "conservative": {
        "face_score_min": 0.78,
        "yaw_thresh": 0.55,
        "swap_dist_thresh": 0.34,
        "deepfake_thresh": 0.75,
        "replay_max_hamming": 1,
        "replay_max_mad": 1.2,
    },
    "balanced": {
        "face_score_min": 0.70,
        "yaw_thresh": 0.45,
        "swap_dist_thresh": 0.24,
        "deepfake_thresh": 0.65,
        "replay_max_hamming": 2,
        "replay_max_mad": 1.8,
    },
    "strict": {
        "face_score_min": 0.65,
        "yaw_thresh": 0.35,
        "swap_dist_thresh": 0.18,
        "deepfake_thresh": 0.55,
        "replay_max_hamming": 3,
        "replay_max_mad": 2.5,
    },
}


def _clamp01(value: float) -> float:
    if not math.isfinite(value):
        return 0.0
    return float(min(1.0, max(0.0, value)))


def _normalize_box(x: float, y: float, w: float, h: float, frame_w: int, frame_h: int) -> dict[str, float]:
    fw = max(1.0, float(frame_w))
    fh = max(1.0, float(frame_h))
    x0 = _clamp01(x / fw)
    y0 = _clamp01(y / fh)
    x1 = _clamp01((x + w) / fw)
    y1 = _clamp01((y + h) / fh)
    return {
        "x": round(x0, 4),
        "y": round(y0, 4),
        "w": round(max(0.0, x1 - x0), 4),
        "h": round(max(0.0, y1 - y0), 4),
    }


def _l2_normalize(vec: np.ndarray) -> np.ndarray:
    arr = np.asarray(vec, dtype=np.float32).reshape(-1)
    norm = float(np.linalg.norm(arr))
    if norm <= 1e-8 or not math.isfinite(norm):
        return np.zeros_like(arr, dtype=np.float32)
    return arr / norm


def _dhash64(gray: np.ndarray) -> int:
    resized = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = 0
    for idx, val in enumerate(diff.flatten()):
        if val:
            bits |= 1 << idx
    return bits


def _hamming64(a: int, b: int) -> int:
    return (a ^ b).bit_count()


def _probe_runtime_providers() -> dict[str, object]:
    ort_providers: list[str] = []
    ort_available = False
    try:
        import onnxruntime as ort  # type: ignore

        ort_available = True
        ort_providers = list(ort.get_available_providers())
    except Exception:
        ort_available = False
        ort_providers = []

    cv2_cuda_ok = False
    try:
        if hasattr(cv2, "cuda") and cv2.cuda.getCudaEnabledDeviceCount() > 0:
            cv2_cuda_ok = True
    except Exception:
        cv2_cuda_ok = False

    return {
        "ort_available": ort_available,
        "ort_providers": ort_providers,
        "cv2_cuda_ok": cv2_cuda_ok,
    }


def _decode_jpeg_base64(raw_b64: object) -> tuple[np.ndarray, str]:
    if not isinstance(raw_b64, str):
        raise ValueError("frameJpegBase64 must be a non-empty base64 string.")
    cleaned = "".join(raw_b64.split())
    if not cleaned:
        raise ValueError("frameJpegBase64 is empty.")
    try:
        raw_bytes = base64.b64decode(cleaned, validate=True)
    except Exception as exc:
        raise ValueError(f"Invalid base64 image payload: {exc}") from exc

    if len(raw_bytes) < 3:
        raise ValueError("Decoded frame is too small to be a valid JPEG.")
    if len(raw_bytes) > MAX_FRAME_BYTES:
        raise ValueError("Decoded frame exceeds the 512 KB limit.")
    if raw_bytes[:3] != b"\xff\xd8\xff":
        raise ValueError("Decoded frame does not start with JPEG magic bytes.")

    try:
        with Image.open(io.BytesIO(raw_bytes)) as pil_img:
            if pil_img.format != "JPEG":
                raise ValueError(f"Unsupported image format: {pil_img.format}")
            pil_img.load()
    except Exception as exc:
        raise ValueError(f"Corrupt or truncated JPEG stream: {exc}") from exc

    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is None or bgr.ndim != 3 or bgr.shape[0] < 16 or bgr.shape[1] < 16:
        raise ValueError("Failed to decode JPEG pixels.")
    return bgr, cleaned


def _compute_fallback_descriptor(bgr: np.ndarray, face_row: np.ndarray) -> np.ndarray:
    """Deterministic aligned grayscale + HOG + LAB descriptor fallback when SFace is absent."""
    fh, fw = bgr.shape[:2]
    fx, fy, box_w, box_h = [float(v) for v in face_row[:4]]
    re_x, re_y, le_x, le_y = [float(v) for v in face_row[4:8]]

    eye_cx = 0.5 * (re_x + le_x)
    eye_cy = 0.5 * (re_y + le_y)
    angle = math.degrees(math.atan2(le_y - re_y, le_x - re_x))
    rot = cv2.getRotationMatrix2D((eye_cx, eye_cy), angle, 1.0)
    aligned = cv2.warpAffine(bgr, rot, (fw, fh), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    x0 = max(0, int(round(fx + 0.08 * box_w)))
    y0 = max(0, int(round(fy + 0.08 * box_h)))
    x1 = min(fw, int(round(fx + 0.92 * box_w)))
    y1 = min(fh, int(round(fy + 0.94 * box_h)))
    if x1 - x0 < 8 or y1 - y0 < 8:
        crop = aligned
    else:
        crop = aligned[y0:y1, x0:x1]

    patch64 = cv2.resize(crop, (64, 64), interpolation=cv2.INTER_AREA)
    gray64 = cv2.cvtColor(patch64, cv2.COLOR_BGR2GRAY)

    # 1. Zero-mean unit-variance 16x16 appearance vector
    g16 = cv2.resize(gray64, (16, 16), interpolation=cv2.INTER_AREA).astype(np.float32).flatten()
    g16 = g16 - float(np.mean(g16))
    app_vec = _l2_normalize(g16)

    # 2. 4x4 spatial cell x 8-bin gradient orientation (128-d HOG-like)
    g32 = cv2.resize(gray64, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    gx = cv2.Sobel(g32, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(g32, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.hypot(gx, gy)
    ori = (np.rad2deg(np.arctan2(gy, gx)) % 180.0) / 22.5  # [0, 8)
    ori_bin = np.clip(ori.astype(np.int32), 0, 7)
    hog_cells = []
    for cy_cell in range(4):
        for cx_cell in range(4):
            cell_mag = mag[cy_cell * 8 : (cy_cell + 1) * 8, cx_cell * 8 : (cx_cell + 1) * 8]
            cell_bin = ori_bin[cy_cell * 8 : (cy_cell + 1) * 8, cx_cell * 8 : (cx_cell + 1) * 8]
            hist = np.bincount(cell_bin.ravel(), weights=cell_mag.ravel(), minlength=8).astype(np.float32)
            hog_cells.append(hist)
    hog_vec = _l2_normalize(np.concatenate(hog_cells))

    # 3. Coarse 4x4 LAB color signature + AB chromatic histogram
    lab64 = cv2.cvtColor(patch64, cv2.COLOR_BGR2LAB)
    lab4 = cv2.resize(lab64, (4, 4), interpolation=cv2.INTER_AREA).astype(np.float32).reshape(-1)
    ab_hist = cv2.calcHist([lab64], [1, 2], None, [6, 6], [0, 256, 0, 256]).astype(np.float32).reshape(-1)
    color_vec = _l2_normalize(np.concatenate([_l2_normalize(lab4), _l2_normalize(ab_hist)]))

    combined = np.concatenate([app_vec * 0.45, hog_vec * 0.35, color_vec * 0.20])
    return _l2_normalize(combined)


@dataclass
class FrameCandidate:
    timestamp_ms: int
    jpeg_b64: str
    region_box: dict[str, float]
    sharpness: float
    hit: bool = False
    reason: str = ""


@dataclass
class HashEntry:
    timestamp_ms: int
    frame_dhash: int
    face_dhash: int
    thumb32: np.ndarray
    jpeg_b64: str
    region_box: dict[str, float]
    sharpness: float


class TemporalDebouncer:
    """Per-(sessionId, targetId) temporal confirmation, burst recommendation, and dismiss cooldown."""

    def __init__(self) -> None:
        self.count_windows: dict[str, deque[FrameCandidate]] = {
            cat: deque(maxlen=COUNT_WINDOW_SIZE) for cat in COUNT_CATEGORIES
        }
        self.sustained_runs: dict[str, list[FrameCandidate]] = {
            cat: [] for cat in SUSTAINED_CATEGORIES
        }
        self.sustained_start_ms: dict[str, int | None] = {
            cat: None for cat in SUSTAINED_CATEGORIES
        }
        self.dismiss_until_ms: dict[str, int] = {}
        self.category_floor_ms: dict[str, int] = {}
        self.pending_dismiss: set[str] = set()
        self.last_timestamp_ms: int | None = None

    def get_floor_ms(self, category: str) -> int | None:
        return self.category_floor_ms.get(category)

    def _prune_count_window(self, category: str, now_ms: int) -> None:
        win = self.count_windows.get(category)
        if not win:
            return
        while win and (now_ms - win[0].timestamp_ms) > COUNT_HIT_MAX_AGE_MS:
            win.popleft()

    def is_suppressed(self, category: str, timestamp_ms: int) -> bool:
        if category in self.pending_dismiss:
            self.pending_dismiss.discard(category)
            until = timestamp_ms + DISMISS_COOLDOWN_MS
            self.dismiss_until_ms[category] = until
            self.category_floor_ms[category] = until
            self._clear_category(category)
        until = self.dismiss_until_ms.get(category)
        return until is not None and timestamp_ms < until

    def dismiss(self, category: str, timestamp_ms: int | None) -> int:
        if timestamp_ms is not None:
            until = int(timestamp_ms) + DISMISS_COOLDOWN_MS
            self.dismiss_until_ms[category] = until
            self.category_floor_ms[category] = until
            self.pending_dismiss.discard(category)
        elif self.last_timestamp_ms is not None:
            until = self.last_timestamp_ms + DISMISS_COOLDOWN_MS
            self.dismiss_until_ms[category] = until
            self.category_floor_ms[category] = until
            self.pending_dismiss.discard(category)
        else:
            until = DISMISS_COOLDOWN_MS
            self.pending_dismiss.add(category)
        self._clear_category(category)
        return until

    def _clear_category(self, category: str) -> None:
        if category in self.count_windows:
            self.count_windows[category].clear()
        if category in self.sustained_runs:
            self.sustained_runs[category].clear()
            self.sustained_start_ms[category] = None

    def has_pending_hits(self, category: str, timestamp_ms: int | None = None) -> bool:
        if category in self.count_windows:
            if timestamp_ms is not None:
                self._prune_count_window(category, timestamp_ms)
            return any(item.hit for item in self.count_windows[category])
        if category in self.sustained_runs:
            return len(self.sustained_runs[category]) > 0
        return False

    def record_count(
        self,
        category: str,
        hit: bool,
        candidate: FrameCandidate,
    ) -> FrameCandidate | None:
        if self.is_suppressed(category, candidate.timestamp_ms):
            return None
        self._prune_count_window(category, candidate.timestamp_ms)
        win = self.count_windows[category]
        win.append(
            FrameCandidate(
                timestamp_ms=candidate.timestamp_ms,
                jpeg_b64=candidate.jpeg_b64,
                region_box=candidate.region_box,
                sharpness=candidate.sharpness,
                hit=hit,
                reason=candidate.reason,
            )
        )
        hits = [item for item in win if item.hit]
        if len(hits) >= COUNT_HIT_THRESHOLD:
            sharpest = max(hits, key=lambda item: item.sharpness)
            win.clear()
            return sharpest
        return None

    def record_sustained(
        self,
        category: str,
        hit: bool,
        candidate: FrameCandidate,
        observed_since_ms: int | None = None,
        extra_candidates: list[FrameCandidate] | None = None,
    ) -> FrameCandidate | None:
        if self.is_suppressed(category, candidate.timestamp_ms):
            return None
        floor_ms = self.category_floor_ms.get(category)
        if floor_ms is not None and candidate.timestamp_ms < floor_ms:
            return None
        if not hit:
            self.sustained_runs[category].clear()
            self.sustained_start_ms[category] = None
            return None

        run = self.sustained_runs[category]
        run.append(
            FrameCandidate(
                timestamp_ms=candidate.timestamp_ms,
                jpeg_b64=candidate.jpeg_b64,
                region_box=candidate.region_box,
                sharpness=candidate.sharpness,
                hit=True,
                reason=candidate.reason,
            )
        )
        start_ms = self.sustained_start_ms[category]
        if start_ms is None:
            start_ms = candidate.timestamp_ms
        if observed_since_ms is not None:
            if floor_ms is not None:
                observed_since_ms = max(observed_since_ms, floor_ms)
            start_ms = min(start_ms, observed_since_ms)
        if floor_ms is not None:
            start_ms = max(start_ms, floor_ms)
        self.sustained_start_ms[category] = start_ms

        if candidate.timestamp_ms - start_ms >= SUSTAINED_WINDOW_MS:
            pool = list(run)
            if extra_candidates:
                pool.extend(extra_candidates)
            sharpest = replace(max(pool, key=lambda item: item.sharpness), reason=candidate.reason)
            self.sustained_runs[category].clear()
            self.sustained_start_ms[category] = None
            self.category_floor_ms[category] = candidate.timestamp_ms + 1
            return sharpest
        return None

    def burst_recommended(self, timestamp_ms: int) -> bool:
        for cat, win in self.count_windows.items():
            if self.is_suppressed(cat, timestamp_ms):
                continue
            self._prune_count_window(cat, timestamp_ms)
            hits = sum(1 for item in win if item.hit)
            if 1 <= hits < COUNT_HIT_THRESHOLD:
                return True
        for cat, run in self.sustained_runs.items():
            if self.is_suppressed(cat, timestamp_ms):
                continue
            if len(run) > 0:
                return True
        return False


@dataclass
class TargetState:
    frame_index: int = 0
    hash_ring: deque[HashEntry] = field(default_factory=lambda: deque(maxlen=30))
    baseline_samples: list[np.ndarray] = field(default_factory=list)
    baseline_embedding: np.ndarray | None = None
    baseline_locked: bool = False
    debouncer: TemporalDebouncer = field(default_factory=TemporalDebouncer)

    def reset(self) -> None:
        self.frame_index = 0
        self.hash_ring.clear()
        self.baseline_samples.clear()
        self.baseline_embedding = None
        self.baseline_locked = False
        self.debouncer = TemporalDebouncer()


class MeetingTriageEngine:
    """Cascaded Stage-A / Stage-B local GPU/CPU meeting stream triage engine."""

    def __init__(self, worker_dir: Path | None = None) -> None:
        self.worker_dir = worker_dir or Path(__file__).resolve().parent
        self.root_dir = self.worker_dir.parent
        self.sensitivity = "balanced"
        self.use_gpu = False
        self.latency_degraded = False
        self.probe = _probe_runtime_providers()

        self.yunet_path = self.worker_dir / YUNET_FILENAME
        if not self.yunet_path.exists():
            raise FileNotFoundError(f"Missing YuNet model: {self.yunet_path}")
        digest = hashlib.sha256(self.yunet_path.read_bytes()).hexdigest()
        if digest != YUNET_SHA256:
            raise ValueError("YuNet checkpoint SHA-256 mismatch.")

        self._detector_cache: cv2.FaceDetectorYN | None = None
        self._detector_size: tuple[int, int] | None = None
        self._detector_use_gpu: bool | None = None
        self._sface = self._load_optional_sface()
        self._deepfake_use_gpu: bool | None = None
        self._deepfake_session = self._load_optional_deepfake_onnx()
        self.targets: dict[tuple[str, str], TargetState] = {}

    def _load_optional_sface(self) -> tuple[object | None, str]:
        candidates = [
            self.worker_dir / "face_recognition_sface_2021dec.onnx",
            self.root_dir / "model-library" / "meeting" / "face_recognition_sface_2021dec.onnx",
        ]
        for path in candidates:
            if path.exists():
                try:
                    recognizer = cv2.FaceRecognizerSF.create(str(path), "")
                    return recognizer, "sface-2021dec"
                except Exception:
                    pass
        return None, "stage-a-identity-fallback"

    def _load_optional_deepfake_onnx(self) -> tuple[object | None, str | None]:
        self._deepfake_use_gpu = self.use_gpu
        if not self.probe["ort_available"]:
            return None, None
        candidates = [
            self.worker_dir / "face_swap.onnx",
            self.root_dir / "model-library" / "meeting" / "face_swap.onnx",
            self.root_dir / "model-library" / "meeting" / "deepfake_triage.onnx",
        ]
        for path in candidates:
            if path.exists():
                try:
                    import onnxruntime as ort  # type: ignore

                    if self.use_gpu:
                        providers = [
                            p
                            for p in ("CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider")
                            if p in self.probe["ort_providers"]
                        ] or ["CPUExecutionProvider"]
                    else:
                        providers = ["CPUExecutionProvider"]
                    sess = ort.InferenceSession(str(path), providers=providers)
                    return sess, path.stem
                except Exception:
                    pass
        return None, None

    def provider_status(self) -> tuple[str, bool]:
        ort_providers: list[str] = self.probe["ort_providers"]  # type: ignore[assignment]
        ort_available = bool(self.probe["ort_available"])
        cv2_cuda_ok = bool(self.probe["cv2_cuda_ok"])

        if self.use_gpu:
            if "CUDAExecutionProvider" in ort_providers:
                return "CUDAExecutionProvider", self.latency_degraded
            if cv2_cuda_ok:
                return "OpenCV-CUDA", self.latency_degraded
            if "DmlExecutionProvider" in ort_providers:
                return "DmlExecutionProvider", self.latency_degraded
            fallback = "CPUExecutionProvider" if ort_available else "OpenCV-CPU"
            return fallback, True

        provider = "CPUExecutionProvider" if ort_available else "OpenCV-CPU"
        return provider, self.latency_degraded

    def model_versions(self) -> dict[str, str]:
        versions = {
            "yunet": "yunet-2023mar",
            "identity": str(self._sface[1]),
        }
        if self._deepfake_session[1]:
            versions["deepfake"] = str(self._deepfake_session[1])
        return versions

    def _get_detector(self, width: int, height: int, score_threshold: float) -> cv2.FaceDetectorYN:
        size = (width, height)
        if self._detector_cache is None or self._detector_use_gpu != self.use_gpu:
            backend = cv2.dnn.DNN_BACKEND_DEFAULT
            target = cv2.dnn.DNN_TARGET_CPU
            if self.use_gpu and self.probe["cv2_cuda_ok"]:
                backend = cv2.dnn.DNN_BACKEND_CUDA
                target = cv2.dnn.DNN_TARGET_CUDA
            self._detector_cache = cv2.FaceDetectorYN.create(
                str(self.yunet_path), "", size, score_threshold, 0.3, 5000, backend, target
            )
            self._detector_size = size
            self._detector_use_gpu = self.use_gpu
        else:
            if self._detector_size != size:
                self._detector_cache.setInputSize(size)
                self._detector_size = size
            self._detector_cache.setScoreThreshold(score_threshold)
        return self._detector_cache

    def _get_target(self, session_id: str, target_id: str) -> TargetState:
        key = (session_id, target_id)
        if key not in self.targets:
            self.targets[key] = TargetState()
        return self.targets[key]

    def _detect_replay_loop(
        self,
        ring: deque[HashEntry],
        max_hamming: int,
        max_mad: float,
        min_timestamp_ms: int | None = None,
    ) -> tuple[bool, int | None, list[FrameCandidate]]:
        entries = [
            e for e in ring if min_timestamp_ms is None or e.timestamp_ms >= min_timestamp_ms
        ]
        n = len(entries)
        if n < 4:
            return False, None, []

        for k in range(2, min(13, n // 2 + 1)):
            matched = 0
            for idx in range(n - 1, k - 1, -1):
                cur = entries[idx]
                prev = entries[idx - k]
                h_frame = _hamming64(cur.frame_dhash, prev.frame_dhash)
                h_face = _hamming64(cur.face_dhash, prev.face_dhash)
                mad = float(np.mean(np.abs(cur.thumb32.astype(np.int16) - prev.thumb32.astype(np.int16))))
                if h_frame <= max_hamming and h_face <= max_hamming and mad <= max_mad:
                    matched += 1
                else:
                    break

            if matched < max(k, 4):
                continue

            # Reject static idle listeners: require genuine non-trivial motion between cycle steps.
            cycle_slice = entries[n - k : n]
            max_step_mad = 0.0
            max_step_bits = 0
            for step in range(1, len(cycle_slice)):
                a = cycle_slice[step - 1]
                b = cycle_slice[step]
                step_mad = float(np.mean(np.abs(b.thumb32.astype(np.int16) - a.thumb32.astype(np.int16))))
                step_bits = max(_hamming64(a.frame_dhash, b.frame_dhash), _hamming64(a.face_dhash, b.face_dhash))
                max_step_mad = max(max_step_mad, step_mad)
                max_step_bits = max(max_step_bits, step_bits)

            if max_step_mad < 2.0 or max_step_bits < 2:
                continue

            start_idx = max(0, (n - matched) - k)
            seq_entries = entries[start_idx:]
            candidates = [
                FrameCandidate(
                    timestamp_ms=e.timestamp_ms,
                    jpeg_b64=e.jpeg_b64,
                    region_box=e.region_box,
                    sharpness=e.sharpness,
                    hit=True,
                )
                for e in seq_entries
            ]
            return True, entries[start_idx].timestamp_ms, candidates

        return False, None, []

    def _extract_embedding(self, bgr: np.ndarray, face_row: np.ndarray) -> np.ndarray:
        recognizer = self._sface[0]
        if recognizer is not None:
            aligned = recognizer.alignCrop(bgr, face_row)
            feat = recognizer.feature(aligned)
            return _l2_normalize(feat)
        return _compute_fallback_descriptor(bgr, face_row)

    def _run_optional_deepfake(self, bgr: np.ndarray, face_row: np.ndarray) -> float | None:
        sess = self._deepfake_session[0]
        if sess is None:
            return None
        fh, fw = bgr.shape[:2]
        fx, fy, bw, bh = [float(v) for v in face_row[:4]]
        x0 = max(0, int(fx))
        y0 = max(0, int(fy))
        x1 = min(fw, int(fx + bw))
        y1 = min(fh, int(fy + bh))
        crop = bgr[y0:y1, x0:x1]
        if crop.size == 0:
            return None
        rgb = cv2.cvtColor(cv2.resize(crop, (224, 224)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        inp = np.transpose(rgb, (2, 0, 1))[None, ...]
        input_name = sess.get_inputs()[0].name
        out = sess.run(None, {input_name: inp})[0]
        arr = np.asarray(out, dtype=np.float32).reshape(-1)
        if arr.size == 0 or not np.all(np.isfinite(arr)):
            return None
        if arr.size == 2:
            if float(arr.min()) >= 0.0 and float(arr.max()) <= 1.0 and abs(float(arr.sum()) - 1.0) < 1e-3:
                return float(arr[1])
            logits = arr[:2]
            exp_logits = np.exp(logits - float(np.max(logits)))
            return float(exp_logits[1] / np.sum(exp_logits))
        val = float(arr[0])
        if val < 0.0 or val > 1.0:
            clamped = max(-60.0, min(60.0, val))
            val = 1.0 / (1.0 + math.exp(-clamped))
        return val

    def _build_alert(
        self,
        *,
        session_id: str,
        target_id: str,
        participant_label: str,
        platform: str,
        timestamp_ms: int,
        category: str,
        winner: FrameCandidate,
        sensitivity: str,
    ) -> dict[str, object]:
        return {
            "alertId": str(uuid.uuid4()),
            "sessionId": session_id,
            "targetId": target_id,
            "participantLabel": participant_label,
            "platform": platform if platform in VALID_PLATFORMS else "generic",
            "timestampMs": timestamp_ms,
            "severity": CATEGORY_SEVERITY[category],
            "category": category,
            "reason": winner.reason,
            "caveat": CAVEAT_TEXT,
            "frameJpegBase64": winner.jpeg_b64,
            "regionBox": winner.region_box,
            "modelVersions": self.model_versions(),
            "sensitivity": sensitivity,
        }

    def handle_request(self, req: dict[str, object]) -> dict[str, object]:
        op = req.get("op")
        if op == "ping":
            provider, degraded = self.provider_status()
            return {
                "op": "pong",
                "provider": provider,
                "degraded": degraded,
                "modelVersions": self.model_versions(),
            }

        if op == "set_config":
            sens = req.get("sensitivity", self.sensitivity)
            if sens not in VALID_SENSITIVITIES:
                return {"op": "error", "error": f"Invalid sensitivity: {sens}"}
            self.sensitivity = str(sens)
            if "useGpu" in req:
                next_use_gpu = bool(req.get("useGpu"))
                if next_use_gpu != self.use_gpu:
                    self.use_gpu = next_use_gpu
                    self._detector_cache = None
                    self._detector_use_gpu = None
                    self._deepfake_session = self._load_optional_deepfake_onnx()
            provider, degraded = self.provider_status()
            return {
                "op": "config_ok",
                "sensitivity": self.sensitivity,
                "provider": provider,
                "degraded": degraded,
            }

        if op == "reset_target":
            session_id = str(req.get("sessionId", ""))
            target_id = str(req.get("targetId", ""))
            self._get_target(session_id, target_id).reset()
            return {"op": "reset_ok", "sessionId": session_id, "targetId": target_id}

        if op == "remove_target":
            session_id = str(req.get("sessionId", ""))
            target_id = str(req.get("targetId", ""))
            removed = self.targets.pop((session_id, target_id), None) is not None
            return {
                "op": "remove_ok",
                "sessionId": session_id,
                "targetId": target_id,
                "removed": removed,
            }

        if op == "dismiss":
            session_id = str(req.get("sessionId", ""))
            target_id = str(req.get("targetId", ""))
            category = str(req.get("category", ""))
            ts_raw = req.get("timestampMs")
            ts = int(ts_raw) if isinstance(ts_raw, (int, float)) else None
            until = self._get_target(session_id, target_id).debouncer.dismiss(category, ts)
            return {
                "op": "dismiss_ok",
                "sessionId": session_id,
                "targetId": target_id,
                "category": category,
                "suppressedUntilMs": until,
            }

        if op == "frame":
            return self._handle_frame(req)

        return {"op": "error", "error": f"Unknown operation: {op}"}

    def _handle_frame(self, req: dict[str, object]) -> dict[str, object]:
        session_id = str(req.get("sessionId") or "")
        target_id = str(req.get("targetId") or "")
        participant_label = str(req.get("participantLabel") or target_id or "Participant")
        platform = str(req.get("platform") or "generic")
        ts_raw = req.get("timestampMs")
        timestamp_ms = int(ts_raw) if isinstance(ts_raw, (int, float)) else int(time.time() * 1000)

        raw_sens = req.get("sensitivity")
        sens = str(raw_sens) if isinstance(raw_sens, str) and raw_sens in VALID_SENSITIVITIES else self.sensitivity
        preset = SENSITIVITY_PRESETS[sens]

        t0 = time.perf_counter()
        try:
            bgr, clean_b64 = _decode_jpeg_base64(req.get("frameJpegBase64"))
        except ValueError as exc:
            provider, degraded = self.provider_status()
            return {
                "op": "result",
                "sessionId": session_id,
                "targetId": target_id,
                "provider": provider,
                "degraded": degraded,
                "burstRecommended": False,
                "alert": None,
                "error": str(exc),
            }

        frame_h, frame_w = bgr.shape[:2]
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        target = self._get_target(session_id, target_id)
        target.frame_index += 1
        target.debouncer.last_timestamp_ms = timestamp_ms

        # Stage A: YuNet face detection
        detector = self._get_detector(frame_w, frame_h, float(preset["face_score_min"]))
        _, raw_faces = detector.detect(bgr)
        faces: list[np.ndarray] = []
        if raw_faces is not None and len(raw_faces) > 0:
            for row in raw_faces:
                if float(row[14]) >= float(preset["face_score_min"]) and float(row[2]) >= 12.0 and float(row[3]) >= 12.0:
                    faces.append(row)
            faces.sort(key=lambda r: (-float(r[14]), -(float(r[2]) * float(r[3]))))

        # Region box + sharpness calculation
        if faces:
            primary = faces[0]
            px, py, pw, ph = [float(v) for v in primary[:4]]
            primary_box = _normalize_box(px, py, pw, ph, frame_w, frame_h)
            x0, y0 = max(0, int(px)), max(0, int(py))
            x1, y1 = min(frame_w, int(px + pw)), min(frame_h, int(py + ph))
            roi_gray = gray[y0:y1, x0:x1] if (x1 - x0 >= 8 and y1 - y0 >= 8) else gray
            sharpness = float(cv2.Laplacian(roi_gray, cv2.CV_64F).var())
            frame_dhash = _dhash64(gray)
            face_dhash = _dhash64(roi_gray)
            thumb32 = cv2.resize(roi_gray, (32, 32), interpolation=cv2.INTER_AREA)

            min_x = min(float(f[0]) for f in faces)
            min_y = min(float(f[1]) for f in faces)
            max_x = max(float(f[0]) + float(f[2]) for f in faces)
            max_y = max(float(f[1]) + float(f[3]) for f in faces)
            union_box = _normalize_box(min_x, min_y, max_x - min_x, max_y - min_y, frame_w, frame_h)
        else:
            primary = None
            primary_box = {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
            union_box = primary_box
            sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            frame_dhash = _dhash64(gray)
            face_dhash = frame_dhash
            thumb32 = cv2.resize(gray, (32, 32), interpolation=cv2.INTER_AREA)

        # Ring buffer for replay-loop detection
        target.hash_ring.append(
            HashEntry(
                timestamp_ms=timestamp_ms,
                frame_dhash=frame_dhash,
                face_dhash=face_dhash,
                thumb32=thumb32,
                jpeg_b64=clean_b64,
                region_box=primary_box,
                sharpness=sharpness,
            )
        )

        # Stage A checks: multi-face, yaw/gaze, replay loop
        alerts_to_emit: list[tuple[str, FrameCandidate]] = []

        multi_hit = len(faces) > 1
        multi_win = target.debouncer.record_count(
            "multiple_faces",
            multi_hit,
            FrameCandidate(
                timestamp_ms=timestamp_ms,
                jpeg_b64=clean_b64,
                region_box=union_box,
                sharpness=sharpness,
                hit=multi_hit,
                reason=f"Detected {len(faces)} distinct faces in participant video region.",
            ),
        )
        if multi_win is not None:
            alerts_to_emit.append(("multiple_faces", multi_win))

        yaw_metric = 0.0
        gaze_hit = False
        if primary is not None:
            fx, _, fw, _ = [float(v) for v in primary[:4]]
            re_x, le_x, nose_x = float(primary[4]), float(primary[6]), float(primary[8])
            eye_span = max(1.0, abs(le_x - re_x))
            d_right = abs(nose_x - re_x)
            d_left = abs(le_x - nose_x)
            yaw_asym = abs(d_right - d_left) / eye_span
            nose_box_offset = abs(nose_x - (fx + 0.5 * fw)) / max(1.0, fw)
            yaw_metric = max(yaw_asym, nose_box_offset * 1.6)
            gaze_hit = yaw_metric >= float(preset["yaw_thresh"])

        gaze_win = target.debouncer.record_sustained(
            "off_screen_gaze",
            gaze_hit,
            FrameCandidate(
                timestamp_ms=timestamp_ms,
                jpeg_b64=clean_b64,
                region_box=primary_box,
                sharpness=sharpness,
                hit=gaze_hit,
                reason=f"Sustained extreme head yaw / off-screen gaze asymmetry ({yaw_metric:.2f}) for >= 5s.",
            ),
        )
        if gaze_win is not None:
            alerts_to_emit.append(("off_screen_gaze", gaze_win))

        replay_hit, replay_start_ms, replay_candidates = self._detect_replay_loop(
            target.hash_ring,
            int(preset["replay_max_hamming"]),
            float(preset["replay_max_mad"]),
            min_timestamp_ms=target.debouncer.get_floor_ms("replay_loop"),
        )
        replay_win = target.debouncer.record_sustained(
            "replay_loop",
            replay_hit,
            FrameCandidate(
                timestamp_ms=timestamp_ms,
                jpeg_b64=clean_b64,
                region_box=primary_box,
                sharpness=sharpness,
                hit=replay_hit,
                reason="Detected periodic cyclic frame replay loop across >= 5s window.",
            ),
            observed_since_ms=replay_start_ms,
            extra_candidates=replay_candidates,
        )
        if replay_win is not None:
            alerts_to_emit.append(("replay_loop", replay_win))

        # Stage B: every 2nd frame, during baseline lock, on yaw spike, or during burst confirmation
        run_stage_b = (
            not target.baseline_locked
            or (target.frame_index % 2 == 0)
            or yaw_metric >= 0.30
            or target.debouncer.has_pending_hits("person_swap", timestamp_ms)
            or target.debouncer.has_pending_hits("face_swap", timestamp_ms)
        )
        if run_stage_b and primary is not None:
            is_frontal_single = len(faces) == 1 and yaw_metric < 0.35
            if not target.baseline_locked:
                if is_frontal_single:
                    emb = self._extract_embedding(bgr, primary)
                    target.baseline_samples.append(emb)
                    if len(target.baseline_samples) >= 3:
                        mean_emb = np.mean(np.stack(target.baseline_samples, axis=0), axis=0)
                        target.baseline_embedding = _l2_normalize(mean_emb)
                        target.baseline_locked = True
            elif target.baseline_embedding is not None and is_frontal_single:
                emb = self._extract_embedding(bgr, primary)
                cos_sim = float(np.dot(emb, target.baseline_embedding))
                cos_dist = 1.0 - cos_sim
                swap_hit = cos_dist >= float(preset["swap_dist_thresh"])
                swap_win = target.debouncer.record_count(
                    "person_swap",
                    swap_hit,
                    FrameCandidate(
                        timestamp_ms=timestamp_ms,
                        jpeg_b64=clean_b64,
                        region_box=primary_box,
                        sharpness=sharpness,
                        hit=swap_hit,
                        reason=f"Sharp facial identity shift from locked participant baseline (cosine distance {cos_dist:.2f}).",
                    ),
                )
                if swap_win is not None:
                    alerts_to_emit.append(("person_swap", swap_win))

            deepfake_prob = self._run_optional_deepfake(bgr, primary)
            if deepfake_prob is not None:
                df_hit = deepfake_prob >= float(preset["deepfake_thresh"])
                df_win = target.debouncer.record_count(
                    "face_swap",
                    df_hit,
                    FrameCandidate(
                        timestamp_ms=timestamp_ms,
                        jpeg_b64=clean_b64,
                        region_box=primary_box,
                        sharpness=sharpness,
                        hit=df_hit,
                        reason=f"Stage-B deepfake face-swap classifier score {deepfake_prob:.2f} exceeded threshold.",
                    ),
                )
                if df_win is not None:
                    alerts_to_emit.append(("face_swap", df_win))

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self.latency_degraded = elapsed_ms > LATENCY_BUDGET_MS
        provider, degraded = self.provider_status()

        alert_payload = None
        if alerts_to_emit:
            # Prefer highest-severity alert if multiple fire on the same frame.
            alerts_to_emit.sort(key=lambda item: 0 if CATEGORY_SEVERITY[item[0]] == "high" else 1)
            cat, winner = alerts_to_emit[0]
            alert_payload = self._build_alert(
                session_id=session_id,
                target_id=target_id,
                participant_label=participant_label,
                platform=platform,
                timestamp_ms=timestamp_ms,
                category=cat,
                winner=winner,
                sensitivity=sens,
            )

        burst_recommended = False if alert_payload is not None else target.debouncer.burst_recommended(timestamp_ms)
        return {
            "op": "result",
            "sessionId": session_id,
            "targetId": target_id,
            "provider": provider,
            "degraded": degraded,
            "burstRecommended": burst_recommended,
            "alert": alert_payload,
        }


def main() -> int:
    engine = MeetingTriageEngine()
    while True:
        line = sys.stdin.readline()
        if not line:
            break
        stripped = line.strip()
        if not stripped:
            continue
        try:
            req = json.loads(stripped)
            if not isinstance(req, dict):
                raise ValueError("Request line must be a JSON object.")
            resp = engine.handle_request(req)
        except Exception as exc:
            resp = {"op": "error", "error": str(exc)}
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
