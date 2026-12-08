"""Run pinned audio benchmark adapters on preserved evidence, fully offline."""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time

AUDIO_CHECKS = {"audioSpeech", "audioPartial", "audioMusic", "audioSinging", "audioSound", "audioEdits"}


def decode(path):
    from src.data.audio_io import probe_media, resample_mono_16k
    import numpy as np

    info = probe_media(path)
    if not info["ok"]:
        if info.get("error") == "no_audio_stream":
            return None, None, info
        raise ValueError("FFprobe could not read the audio stream.")
    rate, channels = info["sample_rate"], info["channels"]
    if not (8000 <= rate <= 192000 and 1 <= channels <= 8):
        raise ValueError("Audio exceeds the decoder's supported sample-rate or channel limits.")
    # Bound native PCM to 64 MiB and ten minutes. Keep native channels for A4.
    limit = min(600, (64 * 1024 * 1024) // (rate * channels * 4))
    command = ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
               "-i", str(path), "-map", f"0:{info['audio_stream_index']}", "-t", str(limit),
               "-acodec", "pcm_f32le", "-f", "f32le", "pipe:1"]
    output = subprocess.run(command, capture_output=True, timeout=45, check=True).stdout
    native = np.frombuffer(output, dtype="<f4").reshape(-1, channels).copy()
    if not np.isfinite(native).all():
        raise ValueError("Decoded audio contains non-finite samples.")
    if len(native) >= limit * rate:
        info["decodeLimitSec"] = limit
    if channels == 1:
        native = native[:, 0].copy()
    return native, resample_mono_16k(native, rate), info


def interval(start, end, label, score=None):
    return {"startSec": round(float(start), 3), "endSec": round(float(end), 3),
            "label": label, **({"score": float(score)} if score is not None else {})}


def speech(samples, device, forensic):
    from src.adapters.pellav2_adapter import Pellav2Adapter
    from src.applied.a1_speech_windows import select_speech_windows

    vad = select_speech_windows(samples)
    if vad["status"] != "ok":
        active = vad["vad"]["speech_duration_s"]
        reason = (f"Voice activity detection found {active:.2f}s of speech. This method requires at least 0.35s."
                  if active > 0.05 else "Voice activity detection found no usable speech.")
        return None, [], reason, 0, active, "Pella v2"
    model = Pellav2Adapter(device=device)
    if not forensic:
        start = max(0, (len(samples) - 64000) // 2) / 16000
        end = min(start + 4, len(samples) / 16000)
        if not any(min(end, b) - max(start, a) >= 0.25 for a, b in vad["vad"]["segments_s"]):
            return None, [], "The four-second center window contains insufficient speech.", 0, vad["actual_speech_s"], "Pella v2 R01"
        result = model.predict_waveform(samples)
        score = result["oriented_score"]
        return score, [interval(start, end, "Center speech sample", score)], None, end - start, vad["actual_speech_s"], "Pella v2 R01"
    model.ensure_loaded()
    rows = [interval(start / 16000, end / 16000, "Speech-active sampled window", model.score_window(samples[start:end])[0])
            for start, end, _, _ in vad["windows"]]
    return (round(sum(row["score"] for row in rows) / len(rows), 6), rows, None,
            vad["scanned_duration_s"], vad["actual_speech_s"], "Pella v2 A1 speech-window mean")


def specialized(check, samples, device):
    if check == "audioMusic":
        from src.adapters.fakeprint_adapter import FakeprintAdapter
        model = FakeprintAdapter()
    elif check == "audioSinging":
        from src.adapters.ctrsvdd_adapter import CtrSVDDBaselineAdapter
        model = CtrSVDDBaselineAdapter(device=device)
    else:
        from src.adapters.envsdd_adapter import EnvSDDBEATsAdapter
        model = EnvSDDBEATsAdapter(variant="ATA", device=device)
    # The benchmark used excerpts. Bound Fakeprint's spectrogram memory and
    # describe the exact excerpt used for longer evidence.
    viewed = samples[:60 * 16000] if check == "audioMusic" else samples
    reply = model.predict_waveform(viewed)
    score = reply.get("oriented_score")
    coverage = min(float(reply.get("scanned_duration_s", 0)), len(viewed) / 16000)
    if score is None:
        return model, None, [], coverage
    start = (len(viewed) / 16000 - coverage) / 2 if check == "audioSinging" else 0
    return model, score, [interval(start, start + coverage, "Model input excerpt", score)], coverage


def partial(samples, device):
    import numpy as np
    from src.adapters.partialspoof_adapter import PartialSpoofMultiresoAdapter
    from src.adapters.tools_adapter import run_silero_vad
    from src.applied.a3_partial_localization import decode_intervals_from_curve

    viewed = samples[:35 * 16000]
    vad = run_silero_vad(viewed)
    if vad["speech_duration_s"] < 0.35:
        return None, [], 0
    result = PartialSpoofMultiresoAdapter(device=device).predict_waveform(viewed)
    values = np.asarray((result.get("native_details") or {}).get("seg16_scores", []), dtype=np.float32)
    times = np.arange(len(values)) * 0.16 + 0.08
    duration = len(viewed) / 16000
    active = [(t < duration and any(a - 0.10 <= t <= b + 0.10 for a, b in vad["segments_s"])) for t in times]
    if not any(active):
        return None, [], 0
    curve = np.where(active, values, 0)
    spans = decode_intervals_from_curve(times, curve, high_thresh=0.52, low_thresh=0.45, min_dur_s=0.16, merge_gap_s=0.20)
    rows = [interval(a, min(b, duration), "Suspected speech replacement span") for a, b in spans if a < duration]
    return float(curve.max()), rows, duration


def compare_audio(data):
    """Locate a candidate offset, then compare only the aligned overlap."""
    import numpy as np
    from scipy.signal import correlate

    _, query, _ = decode(Path(data["input"]))
    _, reference, _ = decode(Path(data["reference"]))
    method = "Audio reference alignment (normalized correlation)"
    meta = {"audioReference": True, "profile": method, "device": "cpu"}
    base = {"methodVersion": method, "device": "cpu", "metadata": meta}
    if query is None or reference is None or min(len(query), len(reference)) < 16000:
        return {**base, "state": "inconclusive", "summary": "Both recordings need at least one second of decoded audio."}

    # Limit cost and require the matching window to have its own normalized energy.
    query = query[:60 * 16000].astype(np.float64)
    reference = reference[:60 * 16000].astype(np.float64)
    count = min(len(query), len(reference), 32000)
    anchor_start = (len(query) - count) // 2
    anchor = query[anchor_start:anchor_start + count].copy()
    anchor -= anchor.mean()
    norm = np.linalg.norm(anchor)
    if norm / math.sqrt(count) < 1e-4:
        return {**base, "state": "inconclusive", "summary": "The alignment window has too little signal."}
    prefix = np.r_[0.0, np.cumsum(reference)]
    squares = np.r_[0.0, np.cumsum(reference ** 2)]
    energy = np.maximum(0, squares[count:] - squares[:-count] - (prefix[count:] - prefix[:-count]) ** 2 / count)
    product = correlate(reference, anchor, mode="valid", method="fft")
    values = np.divide(product, norm * np.sqrt(energy), out=np.zeros_like(product), where=energy > count * 1e-8)
    best = int(np.argmax(np.abs(values)))
    strength = float(np.clip(abs(values[best]), 0, 1))
    lag = best - anchor_start
    meta.update({"anchorCorrelation": strength, "referenceOffsetSec": lag / 16000})
    if strength < 0.65:
        return {**base, "state": "inconclusive", "summary": "No candidate alignment met the correlation cutoff.",
                "detail": "The first 60 seconds of each recording were eligible. Audio derived from the same source may still fail to align."}
    q_start, r_start = max(0, -lag), max(0, lag)
    overlap = min(len(query) - q_start, len(reference) - r_start)
    q, r = query[q_start:q_start + overlap], reference[r_start:r_start + overlap]
    gain = float(np.dot(q, r) / max(float(np.dot(r, r)), 1e-8))
    residual = q - gain * r
    scale = max(float(np.sqrt(np.mean(q ** 2))), 1e-6)
    block_count = overlap // 1600
    changes = np.sqrt(np.mean(residual[:block_count * 1600].reshape(-1, 1600) ** 2, axis=1)) / scale > 0.35
    edges = np.flatnonzero(np.diff(np.r_[False, changes, False])).reshape(-1, 2)
    rows = [interval(q_start / 16000 + a / 10, q_start / 16000 + b / 10, "Aligned signal difference")
            for a, b in edges[:100]]
    meta.update({"gainRatio": gain, "alignedRmse": float(np.sqrt(np.mean(residual ** 2))),
                 "alignedDurationSec": overlap / 16000, "candidateOffsetOnly": True})
    return {**base, "state": "completed", "summary": "Candidate reference alignment found. Verify the matching audio.",
            "detail": f"Reference offset {lag / 16000:+.3f}s. Anchor correlation {strength:.4f}. Differences may reflect editing, encoding, noise, or timing drift. The revised matcher has not been validated on the full benchmark.",
            "coverage": f"{overlap / 16000:.2f}s aligned. Up to the first 60s of each recording were eligible.",
            "audioFindings": rows}


def run_audio(data, media_kind):
    check = data["check"]
    profile = data.get("profile")
    if not profile:
        return {"state": "unavailable", "summary": "Install the local benchmark audio profile."}
    root = Path(profile["root"])
    sys.path.insert(0, str(root))
    os.environ["TORCH_FORCE_WEIGHTS_ONLY_LOAD"] = "1"
    if check == "compare":
        result = compare_audio(data)
        info = result.setdefault("metadata", {})
        info["adapterSha256"] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
        return result
    import torch
    import numpy as np

    started = time.perf_counter()
    torch.set_num_threads(min(4, torch.get_num_threads()))
    device = "cuda:0" if data.get("useGpu") and torch.cuda.is_available() else "cpu"
    if device.startswith("cuda"):
        torch.cuda.reset_peak_memory_stats()
    native, samples, info = decode(Path(data["input"]))
    if samples is None:
        return {"state": "inconclusive", "summary": "No audio stream was found.", "reason": "no_audio"}
    duration = len(samples) / 16000
    if duration < 0.4 or float(np.max(np.abs(samples))) < 1e-6:
        return {"state": "inconclusive", "summary": "The audio stream is silent or too short to score."}
    config = json.loads((root / "configs/frozen_calibration.json").read_text(encoding="utf-8"))
    detail = "The score measures model response for this claim. The cutoff was fixed on the benchmark development set."
    speech_seconds = None
    reason = None
    revision = None
    if check == "audioSpeech":
        forensic = bool(data.get("forensic"))
        score, rows, reason, coverage, speech_seconds, method = speech(samples, device, forensic)
        revision = "94b899915ee5"
        threshold = config["raw_models"]["R01"]["threshold"]
        detail += " Background speech mixtures were weak in testing."
        if media_kind == "video":
            detail += " Audio-track screening from a video container is an exploratory application. Times are relative to the start of the audio stream."
    elif check == "audioEdits":
        from src.adapters.conventional_edit_adapter import analyze_blind_conventional_edits
        device = "cpu"
        coverage = min(duration, 30)
        result = analyze_blind_conventional_edits(samples[:30 * 16000], native[:30 * info["sample_rate"]])
        score = result["score"] if result["status"] == "scored" else None
        rows = [interval(e["time_s"], e["time_s"], ", ".join(e["cues"]), e["strength"]) for e in result["events"][:100]]
        threshold = config["applied_recipes"]["A4"]["threshold"]
        method = "A4 conventional edit signal analysis"
        detail = "Signal discontinuities and repeats are investigation leads. In testing only 3 of 13 known edit points were located within 250 ms."
    elif check == "audioPartial":
        score, rows, coverage = partial(samples, device)
        method = "PartialSpoof A3 speech-gated localization"
        revision = "847347aaec6f"
        threshold = 0.52
        detail = "Candidate spans follow the benchmark A3 hysteresis rule. The method located 2 of 15 positive spans at 50% overlap and produced about 25 false alerts per minute."
    else:
        model, score, rows, coverage = specialized(check, samples, device)
        device, method, revision = model.device, model.model_name, model.revision
        threshold = config["raw_models"][model.model_id]["threshold"]
        detail += {
            "audioMusic": " Interpret only on music. Full-length performance is unverified.",
            "audioSinging": " Research profile for singing vocals. It falsely flagged 3 of 6 genuine benchmark clips.",
            "audioSound": " Interpret only for environmental sound. The model gives no finding about whether a voice is synthetic.",
        }[check]

    if score is not None and not math.isfinite(score):
        return {"state": "failed", "summary": "The audio adapter produced a non-finite score."}
    flagged = None if score is None else bool(rows) if check == "audioPartial" else score >= threshold
    label = "Signal crossed the method cutoff. Review required." if flagged else "Signal stayed below the method cutoff."
    if check == "audioPartial" and score is not None:
        label = "Candidate replacement spans for review." if rows else "The method found no span meeting its duration and score rule."
    if score is None:
        label = reason or "The audio supplied insufficient usable input for this method."
    coverage_text = f"{coverage:.2f}s examined across {duration:.2f}s decoded."
    if "decodeLimitSec" in info:
        coverage_text += f" Decode capped at {info['decodeLimitSec']}s; later audio was unexamined."
    files = profile["files"]
    inventory = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()
    return {
        "state": "completed" if score is not None else "inconclusive", "summary": label,
        **({"score": score} if score is not None else {}),
        "semantics": "Method response on a 0–1 scale",
        "detail": detail, "coverage": coverage_text, "device": device, "precision": "fp32",
        "methodVersion": method + (f" ({revision})" if revision else " (2026-11-30 benchmark)"),
        "timingMs": round((time.perf_counter() - started) * 1000),
        **({"peakVramMb": round(torch.cuda.max_memory_allocated() / 1048576, 2)} if device.startswith("cuda") else {}),
        "audioFindings": rows,
        "metadata": {"profile": method, "device": device, "benchmark": "2026-11-30",
                     "adapterSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                     "modelInventorySha256": inventory, "modelFiles": files, "torch": torch.__version__,
                     "threshold": threshold, "flagged": flagged, "audioStream": info,
                     "speechSeconds": speech_seconds, "examinedSeconds": coverage, "decodedSeconds": duration},
    }
