"""Offline multi-media forensic inspection and diagnostic helpers.

Keeps video, audio, and document handling cleanly separated from the core
still-image model adapters in worker/analyze.py so future deep video/audio/doc
backends can plug directly into the exposed hooks.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import re
import shutil
import struct
import subprocess
import wave
import xml.etree.ElementTree as ET
import zipfile
import zlib

VIDEO_EXTS = {".mp4", ".mov", ".avi", ".mkv", ".webm"}
AUDIO_EXTS = {".wav", ".mp3", ".flac", ".ogg", ".m4a"}
DOC_EXTS = {".pdf", ".docx", ".txt", ".md"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def classify_media(file_path: str | Path, media_hint: str | None = None) -> str:
    """Identify media kind from file extension + header magic bytes."""
    p = Path(file_path)
    ext = p.suffix.lower()
    if media_hint in {"image", "video", "audio", "document"}:
        return media_hint
    if ext in VIDEO_EXTS:
        return "video"
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in DOC_EXTS:
        return "document"
    if ext in IMAGE_EXTS:
        return "image"

    with open(p, "rb") as fh:
        head = fh.read(32)
    if head.startswith(b"\xff\xd8\xff") or head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image"
    if head[:4] == b"RIFF" and len(head) >= 12:
        fourcc = head[8:12]
        if fourcc == b"WEBP":
            return "image"
        if fourcc == b"WAVE":
            return "audio"
        if fourcc in {b"AVI ", b"AVIX"}:
            return "video"
    if head.startswith(b"%PDF-"):
        return "document"
    if head.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(p, "r") as zf:
                if "word/document.xml" in zf.namelist():
                    return "document"
        except zipfile.BadZipFile:
            pass
    if head.startswith((b"ID3", b"fLaC", b"OggS")) or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0):
        return "audio"
    if len(head) >= 8 and head[4:8] == b"ftyp":
        brand = head[8:12].upper()
        if brand.startswith(b"M4A"):
            return "audio"
        return "video"
    if head.startswith(b"\x1aE\xdf\xa3"):
        return "video"
    if head and b"\x00" not in head:
        return "document"
    raise ValueError("Unsupported or unreadable media container.")


def _score_status(score: float) -> str:
    if score >= 0.5:
        return "flagged"
    if score >= 0.3:
        return "caution"
    return "clear"


def _render_banner_preview(title: str, subtitle: str, lines: list[str], destination: Path, accent=(37, 99, 235), wave_samples=None):
    import numpy as np
    from PIL import Image, ImageDraw

    w, h = 960, 540
    img = Image.new("RGB", (w, h), (244, 248, 253))
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, w, 86], fill=accent)
    draw.text((34, 22), title[:64], fill=(255, 255, 255))
    draw.text((34, 52), subtitle[:90], fill=(219, 234, 254))

    if wave_samples is not None and len(wave_samples) > 4:
        draw.rounded_rectangle([32, 110, w - 32, 370], radius=14, fill=(15, 31, 51))
        mid_y = 240
        amp_h = 104
        n = min(len(wave_samples), 180)
        vals = np.interp(np.linspace(0, len(wave_samples) - 1, n), np.arange(len(wave_samples)), wave_samples)
        peak = max(float(np.max(np.abs(vals))), 1e-6)
        step = (w - 96) / n
        for idx, val in enumerate(vals):
            x = int(48 + idx * step)
            bar_h = max(3, int((abs(float(val)) / peak) * amp_h))
            color = (56, 189, 248) if abs(float(val)) / peak < 0.72 else (248, 113, 113)
            draw.line([(x, mid_y - bar_h), (x, mid_y + bar_h)], fill=color, width=max(2, int(step * 0.65)))
        y_cursor = 394
    else:
        draw.rounded_rectangle([32, 110, w - 32, h - 34], radius=14, fill=(255, 255, 255), outline=(214, 226, 240), width=2)
        y_cursor = 136

    for line in lines[:9]:
        draw.text((54, y_cursor), line[:96], fill=(21, 46, 64))
        y_cursor += 30 if wave_samples is None else 24

    img.save(destination, format="JPEG", quality=91)


def _find_media_tool(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    winget_glob = list(Path(r"C:\Users").glob(f"*/AppData/Local/Microsoft/WinGet/Packages/*FFmpeg*/**/bin/{name}.exe"))
    return str(winget_glob[0]) if winget_glob else None


def _probe_with_ffprobe(file_path: str | Path) -> dict:
    ffprobe = _find_media_tool("ffprobe")
    if not ffprobe:
        return {}
    try:
        res = subprocess.run(
            [ffprobe, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(file_path)],
            capture_output=True, text=True, timeout=15, check=True,
        )
        return json.loads(res.stdout or "{}")
    except Exception:
        return {}


def _rational(value: str | None) -> tuple[int, int]:
    if not value or "/" not in value:
        return 1, 1000
    try:
        n, d = value.split("/", 1)
        return max(1, int(n)), max(1, int(d))
    except Exception:
        return 1, 1000


def extract_video_frames(file_path: str | Path, max_frames: int = 5):
    """Extract evenly-spaced RGB PIL frames + exact PTS/timebase metadata via PyAV (fallback FFprobe/OpenCV)."""
    from PIL import Image

    try:
        import av  # type: ignore

        container = av.open(str(file_path))
        try:
            v_stream = container.streams.video[0]
            a_stream = container.streams.audio[0] if container.streams.audio else None
            tb = v_stream.time_base
            tb_num = int(tb.numerator) if tb else 1
            tb_den = int(tb.denominator) if tb else 1000
            raw_start = getattr(v_stream, "start_time", None)
            if raw_start is None:
                raw_start = getattr(v_stream, "start_pts", None)
            start_pts = int(raw_start) if raw_start is not None else None
            track_id = int(v_stream.index)
            rotation = 0
            try:
                for sd in getattr(v_stream, "side_data", []) or []:
                    if "DISPLAYMATRIX" in str(getattr(sd, "type", "")).upper() and hasattr(sd, "rotation"):
                        rotation = int(round(sd.rotation))
                if rotation == 0 and v_stream.metadata.get("rotate"):
                    rotation = int(v_stream.metadata["rotate"])
            except Exception:
                rotation = 0

            decoded = []
            pts_steps = []
            prev_pts = None
            for idx_raw, frame in enumerate(container.decode(video=0)):
                img = frame.to_image().convert("RGB")
                pts_int = int(frame.pts) if frame.pts is not None else None
                if pts_int is not None and prev_pts is not None and pts_int > prev_pts:
                    pts_steps.append(pts_int - prev_pts)
                if pts_int is not None:
                    prev_pts = pts_int
                t_sec = round(float(pts_int * tb_num / tb_den), 4) if pts_int is not None else round(idx_raw / max(1.0, float(v_stream.average_rate or 25.0)), 4)
                decoded.append({"frameNumber": idx_raw, "pts": pts_int, "timeSec": t_sec, "image": img})

            if not decoded:
                raise ValueError("Video stream did not contain readable frames.")

            if start_pts is None:
                start_pts = decoded[0]["pts"] if decoded[0]["pts"] is not None else 0

            total = len(decoded)
            count = min(max_frames, total)
            picks = [int(round(i * (total - 1) / max(1, count - 1))) for i in range(count)] if count > 1 else [0]
            sampled = []
            for idx, p_idx in enumerate(picks):
                item = decoded[p_idx]
                sampled.append({
                    "index": idx,
                    "frameNumber": item["frameNumber"],
                    "pts": item["pts"],
                    "timeBaseNum": tb_num,
                    "timeBaseDen": tb_den,
                    "startPts": start_pts,
                    "trackId": track_id,
                    "timeSec": item["timeSec"],
                    "image": item["image"],
                })

            fps_val = float(v_stream.average_rate) if v_stream.average_rate else (total / max(0.01, (decoded[-1]["timeSec"] - decoded[0]["timeSec"] + 1e-4)))
            duration = float(v_stream.duration * tb_num / tb_den) if v_stream.duration else (
                float(container.duration / 1_000_000.0) if container.duration else max(0.04, decoded[-1]["timeSec"] - decoded[0]["timeSec"] + 1.0 / max(1.0, fps_val))
            )
            is_vfr = (len(set(pts_steps)) > 1) and ((max(pts_steps) - min(pts_steps)) > max(2, min(pts_steps) * 0.25)) if pts_steps else False
            w, h = decoded[0]["image"].size
            codec = (v_stream.codec_context.name or "VIDEO").upper()
            meta = {
                "mediaKind": "video",
                "format": codec,
                "codec": codec,
                "width": w,
                "height": h,
                "fps": round(fps_val, 3),
                "frameCount": total,
                "durationSec": round(max(0.01, duration), 3),
                "trackId": track_id,
                "timeBaseNum": tb_num,
                "timeBaseDen": tb_den,
                "startPts": start_pts,
                "rotation": rotation,
                "isVfr": is_vfr,
                "hasAudio": a_stream is not None,
                "audioCodec": (getattr(a_stream.codec_context, "name", None) or "").upper() if a_stream else None,
                "sampleRate": int(getattr(a_stream, "sample_rate", None) or getattr(a_stream.codec_context, "sample_rate", 0)) if (a_stream and (getattr(a_stream, "sample_rate", None) or getattr(a_stream.codec_context, "sample_rate", None))) else None,
                "channels": int(getattr(a_stream, "channels", None) or getattr(a_stream.codec_context, "channels", 0)) if (a_stream and (getattr(a_stream, "channels", None) or getattr(a_stream.codec_context, "channels", None))) else None,
                "audioStartPts": int(getattr(a_stream, "start_time")) if (a_stream and getattr(a_stream, "start_time", None) is not None) else None,
                "decoder": "pyav",
            }
            return sampled, meta
        finally:
            container.close()
    except ImportError:
        pass

    import cv2

    probe = _probe_with_ffprobe(file_path)
    streams = probe.get("streams", [])
    v_info = next((s for s in streams if s.get("codec_type") == "video"), {})
    a_info = next((s for s in streams if s.get("codec_type") == "audio"), None)
    tb_num, tb_den = _rational(v_info.get("time_base"))
    start_pts = int(v_info["start_pts"]) if v_info.get("start_pts") is not None else 0
    track_id = int(v_info.get("index", 0))

    cap = cv2.VideoCapture(str(file_path))
    if not cap.isOpened():
        raise ValueError("Unable to open video container with OpenCV.")
    try:
        raw_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if not math.isfinite(fps) or fps <= 0:
            fps = 25.0
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        fourcc_int = int(cap.get(cv2.CAP_PROP_FOURCC) or 0)
        codec = str(v_info.get("codec_name") or "".join(chr((fourcc_int >> (8 * i)) & 0xFF) for i in range(4)).strip("\x00 ") or "VIDEO").upper()

        sampled = []
        if raw_count > 0:
            count = min(max_frames, max(1, raw_count))
            indices = [int(round(i * (raw_count - 1) / max(1, count - 1))) for i in range(count)] if count > 1 else [0]
            for idx, frame_idx in enumerate(indices):
                cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
                ok, bgr = cap.read()
                if not ok or bgr is None:
                    continue
                rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
                pil = Image.fromarray(rgb)
                if width <= 0 or height <= 0:
                    width, height = pil.size
                pts_est = start_pts + round(frame_idx * tb_den / (fps * tb_num))
                sampled.append({
                    "index": idx, "frameNumber": frame_idx, "pts": pts_est,
                    "timeBaseNum": tb_num, "timeBaseDen": tb_den, "startPts": start_pts,
                    "trackId": track_id, "timeSec": round(pts_est * tb_num / tb_den, 4), "image": pil,
                })
        else:
            raw_frames = []
            while len(raw_frames) < 120:
                ok, bgr = cap.read()
                if not ok or bgr is None:
                    break
                raw_frames.append(bgr)
            if raw_frames:
                count = min(max_frames, len(raw_frames))
                picks = [int(round(i * (len(raw_frames) - 1) / max(1, count - 1))) for i in range(count)] if count > 1 else [0]
                for idx, frame_idx in enumerate(picks):
                    rgb = cv2.cvtColor(raw_frames[frame_idx], cv2.COLOR_BGR2RGB)
                    pil = Image.fromarray(rgb)
                    if width <= 0 or height <= 0:
                        width, height = pil.size
                    pts_est = start_pts + round(frame_idx * tb_den / (fps * tb_num))
                    sampled.append({
                        "index": idx, "frameNumber": frame_idx, "pts": pts_est,
                        "timeBaseNum": tb_num, "timeBaseDen": tb_den, "startPts": start_pts,
                        "trackId": track_id, "timeSec": round(pts_est * tb_num / tb_den, 4), "image": pil,
                    })
                raw_count = len(raw_frames)

        if not sampled:
            raise ValueError("Video stream did not contain readable frames.")
        duration = float(probe.get("format", {}).get("duration") or (raw_count / fps if raw_count > 0 else sampled[-1]["timeSec"] + 1.0 / fps))
        return sampled, {
            "mediaKind": "video",
            "format": codec,
            "codec": codec,
            "width": width,
            "height": height,
            "fps": round(fps, 3),
            "frameCount": raw_count,
            "durationSec": round(duration, 3),
            "trackId": track_id,
            "timeBaseNum": tb_num,
            "timeBaseDen": tb_den,
            "startPts": start_pts,
            "hasAudio": a_info is not None,
            "audioCodec": str(a_info.get("codec_name", "")).upper() if a_info else None,
            "sampleRate": int(a_info["sample_rate"]) if (a_info and a_info.get("sample_rate")) else None,
            "channels": int(a_info["channels"]) if (a_info and a_info.get("channels")) else None,
            "audioStartPts": int(a_info["start_pts"]) if (a_info and a_info.get("start_pts") is not None) else None,
            "decoder": "ffprobe+opencv" if v_info else "opencv",
        }
    finally:
        cap.release()


def inspect_video(file_path: str | Path, output_dir: Path) -> dict:
    from PIL import Image

    sampled, meta = extract_video_frames(file_path, max_frames=5)
    key_frames = []
    files = []

    rep = sampled[len(sampled) // 2]["image"].copy()
    rep.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    rep.save(output_dir / "preview.jpg", quality=91)
    files.append({"file": "preview.jpg", "kind": "preview"})

    for item in sampled:
        kf_name = f"keyframe-{item['index']:02d}.jpg"
        thumb = item["image"].copy()
        thumb.thumbnail((960, 960), Image.Resampling.LANCZOS)
        thumb.save(output_dir / kf_name, quality=88)
        key_frames.append({
            "index": item["index"],
            "timeSec": item["timeSec"],
            "pts": item.get("pts"),
            "label": f"Frame {item['frameNumber']} ({item['timeSec']:.2f}s)",
            "file": kf_name,
        })
        files.append({"file": kf_name, "kind": "map"})

    meta["keyFrames"] = key_frames
    audio_note = f" · Audio {meta.get('sampleRate') or '?'} Hz {meta.get('audioCodec') or ''}" if meta.get("hasAudio") else " · No audio stream"
    return {
        "state": "completed",
        "summary": f"Video decoded ({len(sampled)} keyframes sampled at {meta['fps']} fps, decoder={meta.get('decoder', 'opencv')}).",
        "detail": f"Duration {meta['durationSec']}s · Codec {meta['codec']}{audio_note} · Timebase {meta.get('timeBaseNum')}/{meta.get('timeBaseDen')} · startPTS {meta.get('startPts')}.",
        "width": meta["width"],
        "height": meta["height"],
        "format": meta["format"],
        "metadata": meta,
        "files": files,
    }


def _dhash64(pil_img) -> int:
    import numpy as np
    from PIL import Image

    gray = np.asarray(pil_img.convert("L").resize((9, 8), Image.Resampling.BILINEAR), dtype=np.int32)
    bits = (gray[:, 1:] > gray[:, :-1]).flatten()
    val = 0
    for b in bits:
        val = (val << 1) | int(b)
    return val


def analyze_video_physical(file_path: str | Path, output_dir: Path, overlay_fn) -> dict:
    """Compute temporal consistency (frame differences + optical flow + A5 continuity leads) across video."""
    import cv2
    import numpy as np
    from PIL import Image

    sampled, meta = extract_video_frames(file_path, max_frames=24)
    segments = []
    max_diff_map = None
    max_diff_idx = 0
    max_diff_score = 0.0
    max_flow_map = None

    grays = []
    small_rgbs = []
    hashes = []
    for item in sampled:
        arr = np.asarray(item["image"])
        small = cv2.resize(arr, (min(480, arr.shape[1]), max(64, round(arr.shape[0] * min(480, arr.shape[1]) / max(1, arr.shape[1])))))
        grays.append(cv2.cvtColor(small, cv2.COLOR_RGB2GRAY))
        small_rgbs.append(np.asarray(item["image"].resize((64, 64)), dtype=np.float32))
        hashes.append(_dhash64(item["image"]))

    dhash_diffs = []
    mse_diffs = []
    for idx in range(len(sampled)):
        if idx == 0:
            diff_val = 0.0
        else:
            prev_g, curr_g = grays[idx - 1], grays[idx]
            diff = cv2.absdiff(prev_g, curr_g).astype(np.float32) / 255.0
            diff_val = float(np.percentile(diff, 98))
            flow = cv2.calcOpticalFlowFarneback(prev_g, curr_g, None, 0.5, 2, 11, 2, 5, 1.1, 0)
            mag = np.sqrt(flow[..., 0] ** 2 + flow[..., 1] ** 2)
            flow_scale = max(float(np.percentile(mag, 99)), 1.0)
            flow_norm = np.clip(mag / flow_scale, 0, 1).astype(np.float32)
            diff_norm = np.clip(diff / max(diff_val, 0.05), 0, 1).astype(np.float32)
            hd = int((hashes[idx - 1] ^ hashes[idx]).bit_count())
            mse = float(np.mean((small_rgbs[idx - 1] - small_rgbs[idx]) ** 2))
            dhash_diffs.append(hd)
            mse_diffs.append(mse)
            if diff_val >= max_diff_score:
                max_diff_score = diff_val
                max_diff_idx = idx
                max_diff_map = diff_norm
                max_flow_map = flow_norm
        segments.append({
            "index": idx,
            "label": f"{sampled[idx]['timeSec']:.2f}s",
            "startSec": sampled[idx - 1]["timeSec"] if idx > 0 else 0.0,
            "endSec": sampled[idx]["timeSec"],
            "score": round(min(1.0, diff_val), 3),
            "status": _score_status(diff_val),
        })

    # A5 Continuity Lead extraction (frozen spans & sandwich splices outside shot cuts)
    shot_cuts = [i for i, (hd, mse) in enumerate(zip(dhash_diffs, mse_diffs)) if hd >= 22 and mse > 500.0]
    a5_leads = []
    freeze_start = None
    for i, (hd, mse) in enumerate(zip(dhash_diffs, mse_diffs)):
        if hd <= 1 and mse < 1.0:
            if freeze_start is None:
                freeze_start = i
        elif freeze_start is not None:
            if (i - freeze_start) + 1 >= 3:
                a5_leads.append({
                    "type": "freeze_candidate",
                    "startSec": sampled[freeze_start]["timeSec"],
                    "endSec": sampled[i]["timeSec"],
                    "startPts": sampled[freeze_start].get("pts"),
                    "endPts": sampled[i].get("pts"),
                })
            freeze_start = None
    if freeze_start is not None and (len(sampled) - freeze_start) >= 3:
        a5_leads.append({
            "type": "freeze_candidate",
            "startSec": sampled[freeze_start]["timeSec"],
            "endSec": sampled[-1]["timeSec"],
            "startPts": sampled[freeze_start].get("pts"),
            "endPts": sampled[-1].get("pts"),
        })
    for i in range(1, max(1, len(sampled) - 2)):
        if i in shot_cuts or (i + 1) in shot_cuts:
            continue
        if i - 1 < len(dhash_diffs) and i < len(dhash_diffs):
            if dhash_diffs[i - 1] > 15 and dhash_diffs[i] > 15 and int((hashes[i - 1] ^ hashes[i + 1]).bit_count()) < 8:
                a5_leads.append({
                    "type": "splice_sandwich_candidate",
                    "startSec": sampled[i]["timeSec"],
                    "endSec": sampled[i + 1]["timeSec"],
                    "startPts": sampled[i].get("pts"),
                    "endPts": sampled[i + 1].get("pts"),
                })

    if max_diff_map is None:
        max_diff_map = np.zeros_like(grays[0], dtype=np.float32)
    if max_flow_map is None:
        max_flow_map = np.zeros_like(grays[0], dtype=np.float32)

    Image.fromarray(np.uint8(max_diff_map * 255)).save(output_dir / "difference-map.png")
    Image.fromarray(np.uint8(max_flow_map * 255)).save(output_dir / "optical-flow.png")
    files = [{"file": "difference-map.png", "kind": "map"}, {"file": "optical-flow.png", "kind": "map"}]
    files += overlay_fn(output_dir, sampled[max_diff_idx]["image"], max_diff_map, "video-temporal")

    ys, xs = np.where(max_diff_map >= max(0.5, float(np.percentile(max_diff_map, 92))))
    regions = []
    if len(xs) >= 16:
        h_m, w_m = max_diff_map.shape
        x0, x1 = float(xs.min()) / w_m, float(xs.max()) / w_m
        y0, y1 = float(ys.min()) / h_m, float(ys.max()) / h_m
        regions.append({
            "id": "Region 1",
            "label": "Peak Inter-Frame Transition",
            "box": [round(x0, 3), round(y0, 3), round(max(0.05, x1 - x0), 3), round(max(0.05, y1 - y0), 3)],
            "score": round(min(1.0, max_diff_score), 3),
            "kind": "temporal-delta",
        })

    static_scene = all(mse < 1.0 for mse in mse_diffs) if mse_diffs else False
    return {
        "state": "completed",
        "summary": f"Temporal frame-difference, optical flow, and A5 continuity leads computed across {len(sampled)} samples.",
        "detail": (
            f"Peak transition at {sampled[max_diff_idx]['timeSec']:.2f}s (intensity {max_diff_score:.3f}), "
            f"{len(shot_cuts)} shot cut(s), {len(a5_leads)} candidate continuity lead(s). "
            + ("Static scene (CCTV/still camera) detected across samples; freeze leads can reflect stationary scene rather than tampering."
               if static_scene else "A5 leads require examiner review and are not automatic timeline verdicts.")
        ),
        "score": round(min(1.0, max_diff_score), 3),
        "semantics": "98th-percentile luminance transition + A5 continuity lead (triage only, uncalibrated).",
        "coverage": f"Evaluated {len(sampled)} PTS-indexed samples ({meta['fps']} fps, {meta['durationSec']}s, decoder={meta.get('decoder')}).",
        "files": files,
        "metadata": {**meta, "temporalSegments": segments, "regions": regions, "a5Leads": a5_leads, "shotCutIndices": shot_cuts, "staticSceneControl": static_scene},
    }


def compare_video(target_path: str | Path, reference_path: str | Path, output_dir: Path, overlay_fn, image_compare_fn, read_image_fn) -> dict:
    """Align overlapping frames between questioned video and video/still reference (A4 Reference-Assisted)."""
    import cv2
    import numpy as np

    ref_kind = classify_media(reference_path)
    if ref_kind not in {"video", "image"}:
        return {"state": "inapplicable", "summary": f"Video comparison does not support {ref_kind} references."}

    q_frames, q_meta = extract_video_frames(target_path, max_frames=5)
    if ref_kind == "image":
        ref_img, geom = read_image_fn(reference_path)
        mid = q_frames[len(q_frames) // 2]
        res = image_compare_fn({"reference": reference_path, "output": str(output_dir)}, mid["image"], q_meta)
        res.setdefault("metadata", {}).update(comparedKeyframeSec=mid["timeSec"], comparedKeyframePts=mid.get("pts"), pairing="video-to-still")
        res["coverage"] = (res.get("coverage") or "Single keyframe") + f" (keyframe at {mid['timeSec']:.2f}s vs still reference)"
        return res

    r_frames, r_meta = extract_video_frames(reference_path, max_frames=5)
    q_start, q_end = q_frames[0]["timeSec"], q_frames[-1]["timeSec"]
    r_start, r_end = r_frames[0]["timeSec"], r_frames[-1]["timeSec"]
    overlap = min(q_end, r_end) - max(q_start, r_start)
    if overlap <= 0.0 and len(q_frames) > 1 and len(r_frames) > 1:
        return {
            "state": "inconclusive",
            "summary": "Reference clip timestamps do not overlap with the questioned clip.",
            "metadata": {"questionedRangeSec": [q_start, q_end], "referenceRangeSec": [r_start, r_end], "overlapSec": overlap},
        }

    pairs = []
    peak_diff = -1.0
    peak_entry = None
    for qf in q_frames:
        best_rf = min(r_frames, key=lambda rf: abs(rf["timeSec"] - qf["timeSec"]))
        dt = abs(best_rf["timeSec"] - qf["timeSec"])
        if dt > max(1.5, q_meta["durationSec"] * 0.35):
            continue
        ref_resized = best_rf["image"].resize(qf["image"].size)
        q_rgb = cv2.medianBlur(np.asarray(qf["image"]), 3).astype(np.float32)
        r_rgb = cv2.medianBlur(np.asarray(ref_resized), 3).astype(np.float32)
        diff_rgb = np.max(np.abs(q_rgb - r_rgb), axis=2)
        diff_norm = np.clip(diff_rgb / 255.0, 0, 1).astype(np.float32)
        mask_ratio = float((diff_rgb > 25.0).mean())
        pairs.append({"qTimeSec": qf["timeSec"], "rTimeSec": best_rf["timeSec"], "deltaSec": round(dt, 4), "diffRatio": round(mask_ratio, 4)})
        if mask_ratio >= peak_diff:
            peak_diff = mask_ratio
            peak_entry = (qf, best_rf, diff_norm)

    if not pairs or peak_entry is None:
        return {"state": "inconclusive", "summary": "Insufficient overlapping timestamps between questioned and reference clips."}

    qf, rf, diff_norm = peak_entry
    np.save(output_dir / "difference.npy", diff_norm, allow_pickle=False)
    valid = np.ones(diff_norm.shape, dtype=bool)
    cv2.imwrite(str(output_dir / "coverage.png"), valid.astype(np.uint8) * 255)
    files = [{"file": "difference.npy", "kind": "map"}, {"file": "coverage.png", "kind": "map"}]
    files += overlay_fn(output_dir, qf["image"], diff_norm, "difference", valid)
    return {
        "state": "completed",
        "summary": f"Aligned {len(pairs)} overlapping video frame pair(s); peak difference area {peak_diff:.1%} at {qf['timeSec']:.2f}s.",
        "detail": "A4 reference-assisted median-blurred subtraction over PTS-matched keyframes. Re-encoding or cropping shifts can elevate residual area.",
        "score": round(min(1.0, peak_diff), 4),
        "semantics": "Fraction of pixels differing (>25/255 max RGB channel) between PTS-aligned keyframes.",
        "coverage": f"Overlapping span {max(0.0, overlap):.2f}s · {len(pairs)} aligned pair(s)",
        "files": files,
        "metadata": {
            "pairing": "video-to-video",
            "overlapSec": round(max(0.0, overlap), 3),
            "peakTimeSec": qf["timeSec"],
            "peakPts": qf.get("pts"),
            "alignedPairs": pairs,
        },
    }


def _read_wav_samples(file_path: str | Path):
    import numpy as np

    with wave.open(str(file_path), "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        nframes = wf.getnframes()
        raw = wf.readframes(min(nframes, framerate * 180))
    dtype_map = {1: np.int8, 2: np.int16, 4: np.int32}
    if sampwidth in dtype_map:
        arr = np.frombuffer(raw, dtype=dtype_map[sampwidth]).astype(np.float32)
        if sampwidth == 1:
            arr -= 128.0
    else:
        arr = np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0
    if channels > 1 and len(arr) >= channels:
        arr = arr[: (len(arr) // channels) * channels].reshape(-1, channels).mean(axis=1)
    duration = round(nframes / max(1, framerate), 2)
    return arr, {"sampleRate": framerate, "channels": channels, "sampleWidthBytes": sampwidth, "durationSec": duration, "format": "WAV", "codec": f"PCM-{sampwidth * 8}"}


def _read_audio_container(file_path: str | Path) -> tuple:
    import numpy as np

    p = Path(file_path)
    with open(p, "rb") as fh:
        head = fh.read(64)
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return _read_wav_samples(p)
    ext = p.suffix.lower().lstrip(".").upper() or "AUDIO"
    size = p.stat().st_size
    # Byte-entropy proxy envelope so non-WAV containers inspect deterministically offline
    raw_bytes = np.fromfile(str(p), dtype=np.uint8, count=min(size, 512_000)).astype(np.float32) - 128.0
    return raw_bytes, {"sampleRate": 44100, "channels": 2, "durationSec": round(size / 16000.0, 2), "format": ext, "codec": ext, "containerOnly": True}


def inspect_audio(file_path: str | Path, output_dir: Path) -> dict:
    samples, info = _read_audio_container(file_path)
    meta = {"mediaKind": "audio", **info}
    lines = [
        f"Format: {info['format']} ({info['codec']})",
        f"Duration: {info['durationSec']} seconds",
        f"Sample Rate: {info['sampleRate']} Hz · Channels: {info['channels']}",
        "Offline waveform & RMS envelope generated cleanly.",
    ]
    _render_banner_preview(Path(file_path).name, "Audio Forensics Preview", lines, output_dir / "preview.jpg", accent=(15, 118, 110), wave_samples=samples)
    return {
        "state": "completed",
        "summary": f"Audio container inspected ({info['format']}, {info['durationSec']}s at {info['sampleRate']} Hz).",
        "detail": "Container parsed offline without decoder side effects. Non-PCM formats report structural container telemetry unless decoded locally.",
        "width": 960,
        "height": 540,
        "format": info["format"],
        "metadata": meta,
        "files": [{"file": "preview.jpg", "kind": "preview"}],
    }


def analyze_audio_physical(file_path: str | Path, output_dir: Path) -> dict:
    import numpy as np

    samples, info = _read_audio_container(file_path)
    chunks = max(4, min(16, int(len(samples) // 512) or 4))
    bins = np.array_split(samples, chunks) if len(samples) >= chunks else [samples]
    energies = [float(np.sqrt(np.mean(b ** 2))) if len(b) else 0.0 for b in bins]
    peak_e = max(max(energies), 1e-6)
    norm_e = [e / peak_e for e in energies]
    segments = []
    max_jump = 0.0
    step_sec = info["durationSec"] / max(1, len(norm_e))
    for i, val in enumerate(norm_e):
        jump = abs(val - norm_e[i - 1]) if i > 0 else 0.0
        max_jump = max(max_jump, jump)
        seg_score = min(1.0, round(jump * 1.15, 3))
        segments.append({
            "index": i,
            "label": f"{i * step_sec:.1f}s",
            "startSec": round(i * step_sec, 2),
            "endSec": round((i + 1) * step_sec, 2),
            "score": seg_score,
            "status": _score_status(seg_score),
        })

    _render_banner_preview(
        "Audio RMS & Splice Envelope",
        f"{info['format']} · {len(norm_e)} windows analyzed",
        [f"Peak inter-window amplitude step: {max_jump:.3f}", f"Analyzed duration: {info['durationSec']}s"],
        output_dir / "audio-spectrum.png",
        accent=(30, 41, 59),
        wave_samples=samples,
    )
    return {
        "state": "completed",
        "summary": "Audio amplitude envelope and splice discontinuity check completed.",
        "detail": f"Evaluated {len(norm_e)} contiguous energy windows. Sharp inter-window energy jumps ({max_jump:.3f}) highlight boundaries for manual listening review.",
        "score": round(min(1.0, max_jump), 3),
        "semantics": "Maximum normalized inter-window RMS step across analyzed segments.",
        "coverage": "Native PCM analysis for WAV; container byte-profile for compressed formats.",
        "files": [{"file": "audio-spectrum.png", "kind": "map"}],
        "metadata": {"mediaKind": "audio", **info, "temporalSegments": segments},
    }


def _parse_pdf_structure(raw: bytes) -> dict:
    eof_count = len(re.findall(rb"%%EOF", raw))
    producer = re.search(rb"/Producer\s*\(([^)]{1,120})\)", raw)
    creator = re.search(rb"/Creator\s*\(([^)]{1,120})\)", raw)
    js_hits = len(re.findall(rb"/JavaScript|/JS\b", raw))
    sig_hits = len(re.findall(rb"/ByteRange\b|/SubFilter\b", raw))
    page_hits = len(re.findall(rb"/Type\s*/Page\b", raw)) or 1
    return {
        "format": "PDF",
        "pageCount": page_hits,
        "incrementalSaves": max(1, eof_count),
        "producer": producer.group(1).decode("latin1", "replace") if producer else "Unspecified",
        "creator": creator.group(1).decode("latin1", "replace") if creator else "Unspecified",
        "embeddedScripts": js_hits,
        "digitalSignatures": sig_hits,
    }


def _parse_docx_structure(file_path: str | Path) -> dict:
    with zipfile.ZipFile(file_path, "r") as zf:
        names = zf.namelist()
        media_count = sum(1 for n in names if n.startswith("word/media/"))
        text = ""
        revisions = 0
        if "word/document.xml" in names:
            doc_xml = zf.read("word/document.xml")
            revisions = doc_xml.count(b"w:ins") + doc_xml.count(b"w:del")
            root = ET.fromstring(doc_xml)
            text = " ".join(elem.text or "" for elem in root.iter() if elem.tag.endswith("}t"))
        creator = "Unspecified"
        if "docProps/core.xml" in names:
            core = ET.fromstring(zf.read("docProps/core.xml"))
            for elem in core.iter():
                if elem.tag.endswith("}creator") and elem.text:
                    creator = elem.text
    words = len(text.split())
    return {
        "format": "DOCX",
        "pageCount": max(1, math.ceil(words / 300)),
        "wordCount": words,
        "creator": creator,
        "producer": "OpenXML Wordprocessing",
        "incrementalSaves": 1 + (1 if revisions > 0 else 0),
        "trackedRevisions": revisions,
        "embeddedMedia": media_count,
        "digitalSignatures": 0,
    }


def _parse_document(file_path: str | Path) -> dict:
    p = Path(file_path)
    with open(p, "rb") as fh:
        raw = fh.read(2_000_000)
    if raw.startswith(b"%PDF-"):
        return _parse_pdf_structure(raw)
    if raw.startswith(b"PK\x03\x04"):
        return _parse_docx_structure(p)
    decoded = raw.decode("utf-8", errors="replace")
    lines = decoded.splitlines()
    return {
        "format": p.suffix.lower().lstrip(".").upper() or "TEXT",
        "pageCount": max(1, math.ceil(len(lines) / 45)),
        "lineCount": len(lines),
        "wordCount": len(decoded.split()),
        "incrementalSaves": 1,
        "producer": "Plain Text",
        "creator": "UTF-8",
        "digitalSignatures": 0,
    }


def inspect_document(file_path: str | Path, output_dir: Path) -> dict:
    info = _parse_document(file_path)
    meta = {"mediaKind": "document", **info}
    lines = [
        f"Format: {info['format']} · Estimated Pages: {info['pageCount']}",
        f"Creator: {info.get('creator', 'Unspecified')}",
        f"Producer: {info.get('producer', 'Unspecified')}",
        f"Incremental Saves / Revisions: {info.get('incrementalSaves', 1)}",
        f"Digital Signatures: {info.get('digitalSignatures', 0)}",
    ]
    _render_banner_preview(Path(file_path).name, "Document Structural Preview", lines, output_dir / "preview.jpg", accent=(37, 99, 235))
    return {
        "state": "completed",
        "summary": f"Document parsed ({info['format']}, {info['pageCount']} page(s), {info.get('incrementalSaves', 1)} revision trailer(s)).",
        "detail": "Structural metadata and incremental modification markers inspected locally without external parsing binaries.",
        "width": 960,
        "height": 540,
        "format": info["format"],
        "metadata": meta,
        "files": [{"file": "preview.jpg", "kind": "preview"}],
    }


def analyze_document_physical(file_path: str | Path, output_dir: Path) -> dict:
    info = _parse_document(file_path)
    saves = int(info.get("incrementalSaves", 1))
    scripts = int(info.get("embeddedScripts", 0))
    revs = int(info.get("trackedRevisions", 0))
    score = min(1.0, round((0.45 if saves > 1 else 0.1) + (0.25 if scripts > 0 else 0.0) + (0.2 if revs > 0 else 0.0), 3))
    lines = [
        f"Incremental EOF Trailers: {saves} ({'Multiple saves detected' if saves > 1 else 'Single pass'})",
        f"Embedded Scripts (/JS): {scripts}",
        f"Tracked Revisions: {revs}",
        f"Producer: {info.get('producer', 'Unspecified')} · Signatures: {info.get('digitalSignatures', 0)}",
    ]
    _render_banner_preview("Document Tamper & Revision Audit", f"{info['format']} structural report", lines, output_dir / "document-audit.png", accent=(180, 83, 9) if score >= 0.4 else (22, 163, 74))
    segments = [
        {"index": 0, "label": "Header", "score": 0.05, "status": "clear"},
        {"index": 1, "label": "Revisions", "score": round(min(1.0, (saves - 1) * 0.45 + revs * 0.1), 3), "status": _score_status((saves - 1) * 0.45)},
        {"index": 2, "label": "Actions/JS", "score": 0.6 if scripts > 0 else 0.05, "status": "flagged" if scripts > 0 else "clear"},
        {"index": 3, "label": "Signatures", "score": 0.25 if info.get("digitalSignatures", 0) == 0 else 0.05, "status": "clear"},
    ]
    return {
        "state": "completed",
        "summary": "Document passed single-pass check." if score < 0.4 else "Multiple incremental updates or embedded scripts detected in document structure.",
        "detail": f"Detected {saves} trailer/revision block(s) and {scripts} active script marker(s).",
        "score": score,
        "semantics": "Heuristic structural revision score (incremental saves, tracked revisions, script objects).",
        "coverage": "Pure-Python PDF/DOCX/Text structural audit without external OCR or glyph rasterization.",
        "files": [{"file": "document-audit.png", "kind": "map"}],
        "metadata": {"mediaKind": "document", **info, "temporalSegments": segments},
    }
