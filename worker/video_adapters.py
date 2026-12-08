"""Native video forensic adapters (MARS R01, FTCN R04b, SyncNet R12) for KalDrishti Desktop.

All adapters execute strictly offline using verified checkpoints pinned in model-library/manifest.json,
with sequential single-GPU telemetry and honest abstention when audio, faces, or confidence gates fail.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path
import sys
from typing import Callable


def _extract_audio_mono_16k(video_path: str | Path):
    """Extract 16 kHz mono float PCM (scaled to int16 range for MFCC) via PyAV."""
    import numpy as np

    try:
        import av  # type: ignore

        container = av.open(str(video_path))
        try:
            if not container.streams.audio:
                return None, False
            resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
            chunks = []
            for frame in container.decode(audio=0):
                for resampled in resampler.resample(frame):
                    arr = resampled.to_ndarray()
                    if arr is not None and arr.size > 0:
                        chunks.append(arr.reshape(-1))
            if not chunks:
                return None, False
            pcm = np.concatenate(chunks).astype(np.float32)
            return pcm, True
        finally:
            container.close()
    except ImportError:
        return None, False
    except Exception:
        return None, False


def _track_yunet_faces(frames, face_proposals_fn, target_size: tuple[int, int], margin: float = 0.25):
    """Track largest YuNet face crop per frame (holding A2 Haar cascade out per policy)."""
    from PIL import Image

    crops = []
    boxes = []
    raw_detected = 0
    last_box = None
    for frame in frames:
        found, _ = face_proposals_fn(frame)
        chosen = None
        if found:
            raw_detected += 1
            x, y, fw, fh, pscore = max(found, key=lambda b: b[2] * b[3])
            x1 = max(0, round(x - fw * margin))
            y1 = max(0, round(y - fh * margin))
            x2 = min(frame.width, round(x + fw * (1.0 + margin)))
            y2 = min(frame.height, round(y + fh * (1.0 + margin)))
            if x2 > x1 and y2 > y1:
                chosen = (x1, y1, x2, y2)
                last_box = chosen
        elif last_box is not None:
            chosen = last_box

        boxes.append(chosen)
        if chosen is not None:
            crops.append(frame.crop(chosen).resize(target_size, Image.Resampling.BILINEAR))
        else:
            crops.append(frame.resize(target_size, Image.Resampling.BILINEAR))
    return crops, boxes, raw_detected


def run_mars(root: Path, video_path: str | Path, device: str) -> dict:
    """R01 Vector Institute MARS multi-stream native video synthesis detector."""
    import numpy as np
    import torch
    import torchvision.transforms as T
    import yaml
    from safetensors.torch import load_file
    from media_forensics import extract_video_frames

    upstream = str(root / "upstream")
    if upstream not in sys.path:
        sys.path.insert(0, upstream)
    from mars.models.factory import build_detector

    cfg = yaml.safe_load((root / "config.yaml").read_text(encoding="utf-8"))
    target_frames = int(cfg["data"]["n_frames"])
    detector = build_detector("mars", cfg)
    net = detector.build_network()
    net.load_state_dict(load_file(str(root / "model.safetensors")), strict=False)
    net.float().to(device).eval()

    all_frames, meta = extract_video_frames(video_path, max_frames=target_frames * 2)
    if not all_frames:
        return {"state": "inconclusive", "summary": "MARS could not decode any frames from video."}

    picks = all_frames[::2][:target_frames]
    n_valid = len(picks)
    valid_mask = np.zeros((target_frames,), dtype=bool)
    valid_mask[:n_valid] = True
    while len(picks) < target_frames:
        picks.append(picks[-1])

    pre = T.Compose([
        T.Resize((336, 336), interpolation=T.InterpolationMode.BICUBIC),
        T.ToTensor(),
        T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])
    batch = torch.stack([pre(item["image"]) for item in picks], dim=0).unsqueeze(0).to(device)
    valid_t = torch.from_numpy(valid_mask).unsqueeze(0).to(device)

    with torch.inference_mode():
        out = net(batch, valid_t)
        logits = out.logits
        fake_prob = float(torch.softmax(logits, dim=-1)[0, 1].item())

    return {
        "state": "completed",
        "summary": f"MARS (R01) evaluated {n_valid} strided native video frames.",
        "detail": "Separate native video synthesis observation (keep distinct from frame-sampled Smaug screening).",
        "score": round(fake_prob, 6),
        "semantics": "MARS R01 binary artificial-video softmax probability; uncalibrated.",
        "coverage": f"Evaluated {n_valid} strided frames of {meta.get('frameCount', n_valid)} ({meta.get('durationSec')}s).",
        "metadata": {
            "profile": "MARS (R01) Native Video",
            "nValidFrames": n_valid,
            "targetFrames": target_frames,
            "sampledPts": [p.get("pts") for p in picks[:n_valid]],
            "geometry": meta,
        },
    }


def run_ftcn(root: Path, video_path: str | Path, output: Path, device: str, face_proposals_fn: Callable) -> dict:
    """R04b FTCN 3D temporal convolution detector over tracked YuNet face crops."""
    import numpy as np
    import torch
    from PIL import ImageDraw
    from media_forensics import extract_video_frames

    clip_size = 32
    imsize = 224
    frames, meta = extract_video_frames(video_path, max_frames=clip_size)
    if len(frames) < 4:
        return {"state": "inconclusive", "summary": "Insufficient frames decoded for FTCN temporal sequence."}

    pil_list = [f["image"] for f in frames]
    while len(pil_list) < clip_size:
        pil_list.append(pil_list[-1])
    crops, boxes, raw_detected = _track_yunet_faces(pil_list, face_proposals_fn, (imsize, imsize), margin=0.25)
    valid_count = sum(1 for b in boxes if b is not None)
    if raw_detected < 4 or valid_count < 8:
        return {
            "state": "inconclusive",
            "summary": "No usable face tracks passed YuNet threshold for FTCN temporal check (NO_FACE_DETECTED).",
            "coverage": f"Detected faces on {raw_detected} of {len(frames)} sampled frames; minimum 4 detections required.",
            "metadata": {"profile": "FTCN (R04b) + YuNet", "rawDetectedFrames": raw_detected, "geometry": meta},
        }

    ftcn_src = root / "upstream"
    if str(ftcn_src) not in sys.path:
        sys.path.insert(0, str(ftcn_src))
    saved_utils = sys.modules.get("utils")
    saved_config = sys.modules.get("config")
    try:
        spec_u = importlib.util.spec_from_file_location("utils", str(ftcn_src / "utils" / "__init__.py"), submodule_search_locations=[str(ftcn_src / "utils")])
        mod_u = importlib.util.module_from_spec(spec_u)
        sys.modules["utils"] = mod_u
        spec_u.loader.exec_module(mod_u)

        spec_c = importlib.util.spec_from_file_location("config", str(ftcn_src / "config.py"))
        mod_c = importlib.util.module_from_spec(spec_c)
        sys.modules["config"] = mod_c
        spec_c.loader.exec_module(mod_c)

        from utils.plugin_loader import PluginLoader

        cfg = mod_c.config
        cfg.init_with_yaml()
        cfg.update_with_yaml(str(ftcn_src / "setting" / "ftcn_tt.yaml"))
        cfg.freeze()

        model = PluginLoader.get_classifier(cfg.classifier_type)()
        ckpt = torch.load(str(root / "ftcn_tt.pth"), map_location="cpu", weights_only=False)
        model.network.load_state_dict(ckpt)
        model.to(device).eval()

        mean = torch.tensor([0.485 * 255, 0.456 * 255, 0.406 * 255], device=device).view(1, 3, 1, 1, 1)
        std = torch.tensor([0.229 * 255, 0.224 * 255, 0.225 * 255], device=device).view(1, 3, 1, 1, 1)
        arr = np.stack([np.asarray(c, dtype=np.float32) for c in crops[:clip_size]], axis=0)
        clip_t = (torch.from_numpy(arr).permute(3, 0, 1, 2).unsqueeze(0).to(device) - mean) / std

        with torch.inference_mode():
            out = model(clip_t)
            logits = out[0] if isinstance(out, (tuple, list)) else out
            if logits.ndim > 1 and logits.shape[-1] == 2:
                prob = float(torch.softmax(logits, dim=-1)[0, 1].item())
            else:
                prob = float(torch.sigmoid(logits.reshape(-1)[0]).item())
    finally:
        if saved_utils is not None:
            sys.modules["utils"] = saved_utils
        else:
            sys.modules.pop("utils", None)
        if saved_config is not None:
            sys.modules["config"] = saved_config
        else:
            sys.modules.pop("config", None)

    first_idx = next(i for i, b in enumerate(boxes) if b is not None)
    b0 = boxes[first_idx]
    img0 = pil_list[first_idx]
    overlay_img = img0.copy()
    overlay_img.thumbnail((1280, 1280))
    sx, sy = overlay_img.width / img0.width, overlay_img.height / img0.height
    pen = ImageDraw.Draw(overlay_img)
    pen.rectangle([round(b0[0] * sx), round(b0[1] * sy), round(b0[2] * sx), round(b0[3] * sy)], outline="#39e1ff", width=2)
    overlay_img.save(output / "ftcn-face-track.jpg", quality=92)

    norm_box = [b0[0] / img0.width, b0[1] / img0.height, (b0[2] - b0[0]) / img0.width, (b0[3] - b0[1]) / img0.height]
    return {
        "state": "completed",
        "summary": f"FTCN (R04b) scored {raw_detected} YuNet-tracked face keyframes across {clip_size}-frame sequence.",
        "detail": "Temporal facial consistency score on tracked YuNet crops (Haar recipe bypassed per benchmark review).",
        "score": round(prob, 6),
        "semantics": "FTCN 3D temporal facial-manipulation score; uncalibrated pilot.",
        "coverage": f"Detected faces on {raw_detected} frames ({valid_count}/{clip_size} tracked).",
        "faces": [{"id": "Tracked Face 1", "box": norm_box, "score": round(prob, 6)}],
        "files": [{"file": "ftcn-face-track.jpg", "kind": "overlay"}],
        "metadata": {"profile": "FTCN (R04b) + YuNet", "rawDetectedFrames": raw_detected, "validTracked": valid_count, "geometry": meta},
    }


def run_syncnet(root: Path, video_path: str | Path, output: Path, device: str, face_proposals_fn: Callable) -> dict:
    """R12 SyncNet audio-visual synchronization review lead (abstain on no audio, no face, or conf < 1.5)."""
    import numpy as np
    import python_speech_features
    import torch
    import torch.nn.functional as F
    from media_forensics import extract_video_frames

    frames, meta = extract_video_frames(video_path, max_frames=64)
    if not meta.get("hasAudio"):
        return {
            "state": "inconclusive",
            "summary": "Video has no audio track for AV synchronization analysis (NO_AUDIO).",
            "coverage": "Abstained cleanly (video-only container).",
            "metadata": {"profile": "SyncNet (R12)", "status": "NO_AUDIO", "geometry": meta},
        }

    pcm, ok_audio = _extract_audio_mono_16k(video_path)
    if not ok_audio or pcm is None or len(pcm) < 16000:
        return {
            "state": "inconclusive",
            "summary": "Audio track is missing or shorter than 1.0s for SyncNet correlation (NO_AUDIO).",
            "coverage": "Abstained cleanly (insufficient 16 kHz PCM samples).",
            "metadata": {"profile": "SyncNet (R12)", "status": "NO_AUDIO", "geometry": meta},
        }

    crops, boxes, raw_detected = _track_yunet_faces([f["image"] for f in frames], face_proposals_fn, (224, 224), margin=0.25)
    if raw_detected < 10:
        return {
            "state": "inconclusive",
            "summary": "Insufficient speaking-face detections (< 10 frames) for SyncNet AV sync check (NO_FACE_DETECTED).",
            "coverage": f"Detected usable face on {raw_detected} of {len(frames)} frames.",
            "metadata": {"profile": "SyncNet (R12)", "status": "NO_FACE_DETECTED", "rawDetectedFrames": raw_detected, "geometry": meta},
        }

    mfcc = python_speech_features.mfcc(pcm, samplerate=16000, winlen=0.025, winstep=0.010, numcep=13, nfilt=26, preemph=0.97)
    mfcc_t = torch.from_numpy(mfcc.T).float().unsqueeze(0).unsqueeze(0)
    imgs_np = np.stack([np.asarray(c, dtype=np.float32) for c in crops], axis=0)
    imtv = torch.from_numpy(imgs_np).permute(3, 0, 1, 2).unsqueeze(0).float()

    sync_src = str(root / "upstream")
    if sync_src not in sys.path:
        sys.path.insert(0, sync_src)
    from SyncNetModel import S

    model = S()
    model.load_state_dict(torch.load(str(root / "syncnet_v2.model"), map_location="cpu", weights_only=False))
    model.to(device).eval()

    num_windows = min(len(crops) - 5, (mfcc.shape[0] - 20) // 4)
    if num_windows < 1:
        return {
            "state": "inconclusive",
            "summary": "Video/audio duration overlap too short for SyncNet 5-frame correlation.",
            "metadata": {"profile": "SyncNet (R12)", "geometry": meta},
        }

    im_feats, cc_feats = [], []
    with torch.inference_mode():
        for i in range(0, num_windows, 32):
            end_i = min(i + 32, num_windows)
            bv, ba = [], []
            for vf in range(i, end_i):
                bv.append(imtv[:, :, vf:vf + 5, :, :])
                aw = mfcc_t[:, :, :, vf * 4:vf * 4 + 20]
                if aw.shape[3] < 20:
                    aw = F.pad(aw, (0, 20 - aw.shape[3]))
                ba.append(aw)
            im_feats.append(model.forward_lip(torch.cat(bv, dim=0).to(device)).cpu())
            cc_feats.append(model.forward_aud(torch.cat(ba, dim=0).to(device)).cpu())

    im_feat = torch.cat(im_feats, dim=0)
    cc_feat = torch.cat(cc_feats, dim=0)
    vshift = 15
    win_size = vshift * 2 + 1
    cc_pad = F.pad(cc_feat, (0, 0, vshift, vshift))
    dists = np.mean([F.pairwise_distance(im_feat[i:i + 1].repeat(win_size, 1), cc_pad[i:i + win_size]).numpy() for i in range(len(im_feat))], axis=0)
    min_idx = int(np.argmin(dists))
    min_dist = float(dists[min_idx])
    med_dist = float(np.median(dists))
    conf = med_dist - min_dist
    fps = float(meta.get("fps") or 25.0)
    lag_frames = int(min_idx - vshift)
    lag_ms = round(lag_frames * (1000.0 / max(fps, 1.0)), 1)

    if conf < 1.5:
        return {
            "state": "inconclusive",
            "summary": f"SyncNet confidence ({conf:.2f}) below frozen threshold 1.5; abstained from AV sync lead.",
            "detail": f"Measured candidate offset {lag_ms} ms ({lag_frames} frames) is low-confidence (min dist {min_dist:.2f}, median {med_dist:.2f}).",
            "coverage": f"Abstained by frozen confidence gate (< 1.5) across {num_windows} windows.",
            "metadata": {"profile": "SyncNet (R12)", "confidence": round(conf, 4), "lagMs": lag_ms, "lagFrames": lag_frames, "minDistance": round(min_dist, 4), "geometry": meta},
        }

    desync_score = float(np.clip(1.0 / (1.0 + np.exp(1.5 * (conf - 2.5))), 0.0, 1.0))
    return {
        "state": "completed",
        "summary": f"SyncNet lead: AV lag {lag_ms} ms ({lag_frames} frames) at confidence {conf:.2f}.",
        "detail": "Review lead only (frozen gate confidence >= 1.5). Acoustic echo, background music, or AAC offset can affect correlation.",
        "score": round(desync_score, 6),
        "semantics": "SyncNet AV correlation offset lead (confidence-gated >= 1.5).",
        "coverage": f"Evaluated {num_windows} windows across {len(frames)} frames and 16 kHz mono audio.",
        "metadata": {"profile": "SyncNet (R12)", "confidence": round(conf, 4), "lagMs": lag_ms, "lagFrames": lag_frames, "minDistance": round(min_dist, 4), "geometry": meta},
    }
