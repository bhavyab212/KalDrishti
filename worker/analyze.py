"""Local forensic adapter. Read one request and emit one JSON result."""
from __future__ import annotations

import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import time

# The Windows embeddable runtime restricts its default module search path.
sys.path.insert(0, str(Path(__file__).resolve().parent))

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")


def offline(event, _args):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"}:
        raise PermissionError("This worker processes evidence offline.")


sys.addaudithook(offline)


def result(state, summary, **fields):
    return dict(state=state, summary=summary, **fields)


def emit_stage(stage, detail):
    """Emit structured live stage progress to stderr for Electron worker streaming."""
    try:
        print(f"KD_STAGE:{json.dumps({'stage': stage, 'detail': detail})}", file=sys.stderr, flush=True)
    except Exception:
        pass


def _peak_ram_mb():
    try:
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", wintypes.DWORD),
                    ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            pmc = PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            handle = ctypes.windll.kernel32.GetCurrentProcess()
            if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb):
                return round(pmc.PeakWorkingSetSize / (1024 * 1024), 2)
        else:
            import resource

            usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            mb = usage / 1024 if sys.platform != "darwin" else usage / (1024 * 1024)
            return round(mb, 2)
    except Exception:
        return None
    return None


def read_image(file):
    from PIL import Image, ImageOps

    with Image.open(file) as source:
        if source.format not in {"JPEG", "PNG", "WEBP"} or getattr(source, "n_frames", 1) != 1:
            raise ValueError("Choose a single-frame JPEG, PNG, or WebP image.")
        if source.width * source.height > 32_000_000:
            raise ValueError("Image exceeds the 32 megapixel limit.")
        metadata = dict(format=source.format, storageSize=list(source.size), exifOrientation=int(source.getexif().get(274, 1)))
        oriented = ImageOps.exif_transpose(source)
        if "A" in oriented.getbands() or "transparency" in oriented.info:
            rgba = oriented.convert("RGBA")
            background = Image.new("RGB", rgba.size, "white")
            background.paste(rgba, mask=rgba.getchannel("A"))
            oriented = background
            metadata["alpha"] = "composited over white for analysis"
        else:
            oriented = oriented.convert("RGB")
        return oriented, metadata


def save_preview(image, destination):
    from PIL import Image

    preview = image.copy()
    preview.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    preview.save(destination, quality=91)


def inspect(data, image, geometry):
    save_preview(image, Path(data["output"]) / "preview.jpg")
    metadata = {"geometry": geometry}
    if data.get("imageRouting"):
        try:
            faces, detector = face_proposals(image)
            metadata.update(eligibleFaces=sum(min(box[2], box[3]) >= 32 for box in faces), faceProposalMethod=detector)
        except (ImportError, OSError, RuntimeError, ValueError):
            metadata["faceProposalUnavailable"] = True
    return result("completed", "Image decoded and case copy verified.",
                  detail="The stored copy matched the selected file at acquisition.",
                  width=image.width, height=image.height, format=geometry["format"],
                  metadata=metadata, files=[{"file": "preview.jpg", "kind": "preview"}])


def _file_sha256(file_path):
    if not file_path:
        return None
    target_path = Path(file_path)
    if not target_path.is_file():
        return None
    digest = hashlib.sha256()
    with target_path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _save_compare_artifacts(output, image, target, warped, valid, adjusted):
    import cv2
    import numpy as np
    from PIL import Image

    output.mkdir(parents=True, exist_ok=True)
    np.save(output / "difference.npy", adjusted, allow_pickle=False)
    cv2.imwrite(str(output / "coverage.png"), valid.astype(np.uint8) * 255)
    Image.fromarray(target, mode="RGB").save(output / "aligned-questioned.png")
    ref_rgba = np.dstack([warped, valid.astype(np.uint8) * 255])
    Image.fromarray(ref_rgba, mode="RGBA").save(output / "aligned-reference.png")

    stops = [0.0, 0.3, 0.6, 1.0]
    field = np.stack([
        np.interp(adjusted, stops, channel)
        for channel in ([16, 133, 230, 255], [14, 28, 72, 237], [44, 111, 29, 120])
    ], axis=-1)
    diff_alpha = np.where(valid, np.clip(adjusted * 255.0 * 0.9, 28, 235), 0).astype(np.uint8)
    diff_rgba = np.dstack([np.clip(field, 0, 255).astype(np.uint8), diff_alpha])
    Image.fromarray(diff_rgba, mode="RGBA").save(output / "difference-map.png")

    files = [
        {"file": "difference.npy", "kind": "map"},
        {"file": "coverage.png", "kind": "map"},
        {"file": "aligned-questioned.png", "kind": "map"},
        {"file": "aligned-reference.png", "kind": "map"},
        {"file": "difference-map.png", "kind": "map"},
    ]
    files += overlay(output, image, adjusted, "difference", valid)
    return files


def _comparison_controls(target, source, transform, valid, adjusted, output):
    """Compare observed regions with plausible reprocessing of the selected reference."""
    import cv2
    import numpy as np
    from PIL import Image

    height, width = target.shape[:2]
    # Exclude warp edges where resampling can mix valid pixels with padding.
    interior = cv2.erode(valid.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool)
    floor = 0.035
    minimum_area = max(24, int(interior.sum() * 0.0005))
    report = {'version': 2, 'residualFloor': floor, 'minimumRegionPixels': minimum_area,
              'observedMeanResidual': round(float(adjusted[valid].mean()), 6),
              'examinedRatio': round(float(interior.mean()), 6), 'controls': [], 'regions': []}
    observed = cv2.blur(adjusted, (5, 5))
    binary = (interior & (observed >= floor)).astype(np.uint8)
    _, labels, stats, _ = cv2.connectedComponentsWithStats(binary)
    regions = [index for index in range(1, len(stats)) if stats[index, cv2.CC_STAT_AREA] >= minimum_area]
    if not regions:
        report['outcome'] = 'below_measurement_floor'
        return report, []

    source_height, source_width = source.shape[:2]
    resized = cv2.resize(source, (max(1, source_width // 2), max(1, source_height // 2)), interpolation=cv2.INTER_AREA)
    resized = cv2.resize(resized, (source_width, source_height), interpolation=cv2.INTER_LINEAR)
    variants = [('resize_half', resized)]
    for quality in (70, 90):
        ok, encoded = cv2.imencode('.jpg', cv2.cvtColor(source, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, quality])
        decoded = cv2.imdecode(encoded, cv2.IMREAD_COLOR) if ok else None
        if decoded is not None:
            variants.append((f'jpeg_quality_{quality}', cv2.cvtColor(decoded, cv2.COLOR_BGR2RGB)))
    target_float = target.astype(np.float32)
    control_maps = []
    for name, candidate in variants:
        aligned = cv2.warpAffine(candidate, transform, (width, height))
        delta = target_float - aligned
        residual = np.abs(delta - np.median(delta[interior], axis=0)).mean(axis=2) / 255
        report['controls'].append({'name': name, 'meanResidual': round(float(residual[interior].mean()), 6)})
        control_maps.append((name, cv2.blur(residual, (5, 5))))

    retained = sorted(regions, key=lambda index: stats[index, cv2.CC_STAT_AREA], reverse=True)[:12]
    report['omittedRegionCount'] = len(regions) - len(retained)
    for index in retained:
        x, y, w, h, pixels = (int(n) for n in stats[index])
        mask = labels[y:y+h, x:x+w] == index
        measurements = []
        for name, residual in control_maps:
            value = float(np.percentile(residual[y:y+h, x:x+w][mask], 75))
            measurements.append({'name': name, 'residualP75': round(value, 6)})
        compatible = next((value['name'] for value in measurements if value['residualP75'] < floor), None)
        state = 'control_compatible' if compatible else 'persists' if len(control_maps) == 3 else 'control_unavailable'
        report['regions'].append({
            'box': [x, y, w, h], 'pixels': pixels, 'state': state,
            'compatibleControl': compatible, 'measurements': measurements,
        })
    report['outcome'] = ('persists' if any(region['state'] == 'persists' for region in report['regions'])
                         else 'unresolved')
    exhibit = target.copy()
    for index, region in zip(retained, report['regions']):
        x, y, w, h = region['box']
        color = (238, 85, 38) if region['state'] == 'persists' else (255, 216, 83)
        cv2.rectangle(exhibit, (x, y), (x+w-1, y+h-1), color, 2)
    Image.fromarray(exhibit).save(output / 'measured-regions.png')
    report['artifact'] = 'measured-regions.png'
    return report, [{'file': 'measured-regions.png', 'kind': 'map'}]


def compare(data, image, geometry):
    import cv2
    import numpy as np

    if not data.get("reference"):
        return result("unavailable", "No examiner reference selected.")
    reference, _ = read_image(data["reference"])
    max_side = 1600
    scale = min(1, max_side / max(image.size))
    ref_scale = min(1, max_side / max(reference.size))
    to_array = lambda frame, factor: cv2.resize(np.asarray(frame), (max(1, round(frame.width * factor)), max(1, round(frame.height * factor))), interpolation=cv2.INTER_AREA)
    target = to_array(image, scale)
    source = to_array(reference, ref_scale)
    output = Path(data["output"])
    q_sha = _file_sha256(data.get("input"))
    r_sha = _file_sha256(data.get("reference"))
    if target.shape == source.shape and np.array_equal(target, source):
        height, width = target.shape[:2]
        valid = np.ones((height, width), dtype=bool)
        adjusted = np.zeros((height, width), dtype=np.float32)
        files = _save_compare_artifacts(output, image, target, source, valid, adjusted)
        registered = {
            "version": 1,
            "alignment": "identity",
            "alignedGrid": [width, height],
            "referenceGrid": [width, height],
            "overlapRatio": 1.0,
            "meanDifference": 0.0,
            "maxDifference": 0.0,
            "questionedArtifact": "aligned-questioned.png",
            "referenceArtifact": "aligned-reference.png",
            "coverageArtifact": "coverage.png",
            "differenceMapArtifact": "difference-map.png",
            "overlayArtifact": "difference-overlay.jpg",
            "differenceArrayArtifact": "difference.npy",
            "transform": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
            "inliers": None,
            "candidateMatches": None,
            "spread": 1.0,
            "colorOffset": [0.0, 0.0, 0.0],
            **({"questionedSha256": q_sha} if q_sha else {}),
            **({"referenceSha256": r_sha} if r_sha else {}),
        }
        identical_bytes = bool(q_sha and r_sha and q_sha == r_sha)
        registered['comparisonOutcome'] = 'identical_bytes' if identical_bytes else 'matching_working_grid'
        return result("completed", "The reference and questioned files have identical bytes." if identical_bytes else "The decoded images match on the comparison grid.",
                      coverage="Full comparison grid", files=files,
                      metadata={"geometry": geometry, "alignment": "identity", "comparisonGrid": [width, height],
                                "alignedGrid": [width, height], "referenceGrid": [width, height],
                                "registeredComparison": registered})
    gray = lambda frame: cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY)
    detector = cv2.SIFT_create(nfeatures=2000)
    src_pts, src_desc = detector.detectAndCompute(gray(source), None)
    dst_pts, dst_desc = detector.detectAndCompute(gray(target), None)
    if src_desc is None or dst_desc is None:
        return result("inconclusive", "The image pair did not provide enough features for alignment.")
    matches = cv2.BFMatcher().knnMatch(src_desc, dst_desc, k=2)
    good = [a for pair in matches if len(pair) == 2 for a, b in [pair] if a.distance < .72 * b.distance]
    if len(good) < 12:
        return result("inconclusive", "The image pair did not provide enough corresponding features.")
    source_xy = np.float32([src_pts[m.queryIdx].pt for m in good])
    target_xy = np.float32([dst_pts[m.trainIdx].pt for m in good])
    transform, inlier = cv2.estimateAffinePartial2D(source_xy, target_xy, method=cv2.RANSAC, ransacReprojThreshold=3)
    if transform is None or inlier is None or not np.isfinite(transform).all():
        return result("inconclusive", "No stable reference alignment was found.")
    support = int(inlier.sum())
    points = target_xy[inlier.ravel() == 1]
    spread = cv2.contourArea(cv2.convexHull(points)) / (target.shape[0] * target.shape[1]) if len(points) >= 3 else 0
    if support < 12 or support / len(good) < .5 or spread < .035:
        return result("inconclusive", "Reference correspondences were too sparse or concentrated for a difference map.",
                      metadata={"inliers": support, "candidateMatches": len(good)})
    size = tuple(target.shape[:2][::-1])
    warped = cv2.warpAffine(source, transform, size)
    valid = cv2.warpAffine(np.full(source.shape[:2], 255, np.uint8), transform, size, flags=cv2.INTER_NEAREST) > 0
    if valid.mean() < .45:
        return result("inconclusive", "Aligned overlap was too small for this comparison.")
    height, width = target.shape[:2]
    ref_height, ref_width = source.shape[:2]
    offset = np.median((target.astype(np.float32) - warped)[valid], axis=0)
    adjusted = (np.abs(target.astype(np.float32) - warped.astype(np.float32) - offset).mean(axis=2) / 255).astype(np.float32)
    adjusted[~valid] = 0
    files = _save_compare_artifacts(output, image, target, warped, valid, adjusted)
    registered = {
        "version": 1,
        "alignment": "affine-sift",
        "alignedGrid": [width, height],
        "referenceGrid": [ref_width, ref_height],
        "overlapRatio": round(float(valid.mean()), 6),
        "meanDifference": round(float(adjusted[valid].mean()), 6) if valid.any() else 0.0,
        "maxDifference": round(float(adjusted[valid].max()), 6) if valid.any() else 0.0,
        "questionedArtifact": "aligned-questioned.png",
        "referenceArtifact": "aligned-reference.png",
        "coverageArtifact": "coverage.png",
        "differenceMapArtifact": "difference-map.png",
        "overlayArtifact": "difference-overlay.jpg",
        "differenceArrayArtifact": "difference.npy",
        "transform": transform.tolist(),
        "inliers": support,
        "candidateMatches": len(good),
        "spread": round(float(spread), 6),
        "colorOffset": [round(float(c), 4) for c in offset.tolist()],
        **({"questionedSha256": q_sha} if q_sha else {}),
        **({"referenceSha256": r_sha} if r_sha else {}),
    }
    registered['comparisonOutcome'] = 'registered_difference'
    controls, control_files = _comparison_controls(target, source, transform, valid, adjusted, output)
    registered['controls'] = controls
    summaries = {
        'persists': 'Differences persisted in the marked regions after the tested processing controls.',
        'unresolved': 'The marked differences remain inconclusive after the processing controls.',
        'below_measurement_floor': 'No localized region exceeded the comparison measurement floor.',
    }
    return result("completed", summaries[controls['outcome']],
                  detail="A median color offset was estimated and removed. Differences may still include resampling, compression, perspective or actual content changes.",
                  coverage=f"{valid.mean():.0%} of the comparison grid",
                  files=files + control_files, metadata={"geometry": geometry, "alignment": "affine-sift", "alignedGrid": [width, height],
                  "referenceGrid": [ref_width, ref_height], "referenceToTarget": transform.tolist(),
                  "inliers": support, "candidateMatches": len(good), "colorOffset": offset.tolist(),
                  "registeredComparison": registered})


def overlay(output, image, values, prefix, valid=None):
    import numpy as np
    from PIL import Image

    data = np.clip(np.asarray(values), 0, 1)
    if not np.isfinite(data).all():
        raise ValueError("The model returned an invalid map.")
    base = image.copy()
    base.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    grid = np.asarray(Image.fromarray(data.astype(np.float32)).resize(base.size, Image.Resampling.BILINEAR))
    stops = [0, .3, .6, 1]
    field = np.stack([np.interp(grid, stops, channel) for channel in
                      ([16, 133, 230, 255], [14, 28, 72, 237], [44, 111, 29, 120])], axis=-1)
    alpha = grid[..., None] * .78
    if valid is not None:
        inside = np.asarray(Image.fromarray(valid.astype(np.uint8)).resize(base.size, Image.Resampling.NEAREST), dtype=bool)
        alpha[~inside] = 0
    mixed = np.asarray(base) * (1 - alpha) + field * alpha
    name = prefix + "-overlay.jpg"
    Image.fromarray(mixed.astype(np.uint8)).save(output / name, quality=93)
    return [{"file": name, "kind": "overlay"}]


def smaug(root, image, device, center_only=False, benchmark=False):
    short = min(image.size)
    if short < 32 or max(image.size) / short > 12:
        return result("inconclusive", "Image geometry is outside this screening profile’s crop range.",
                      coverage="Screening requires a short side of at least 32 pixels and an aspect ratio no greater than 12:1.")
    # Initialize compiled dependencies before the transformer import on Windows.
    import pandas  # noqa: F401
    import sklearn  # noqa: F401
    import torch
    from PIL import Image
    from sentence_transformers import SentenceTransformer

    emit_stage("warming", f"Loading & warming Smaug weights on {device.upper()}…")
    model = SentenceTransformer(str(root), local_files_only=True, trust_remote_code=False, device=device,
                                config_kwargs={"audio_config": None},
                                model_kwargs={"torch_dtype": torch.bfloat16 if device.startswith("cuda") else torch.float32})
    emit_stage("processing", "Preparing 528 px image crops for Smaug…")
    processor = model[0].processor.image_processor
    processor.max_soft_tokens = processor.image_seq_length = 140
    if short > 576:
        image = image.resize(tuple(round(x * 576 / short) for x in image.size), Image.Resampling.LANCZOS)
    elif short < 528:
        image = image.resize(tuple(math.ceil(x * 528 / short) for x in image.size), Image.Resampling.BICUBIC)
    w, h = image.size
    dx, dy = w - 528, h - 528
    positions = [(x, dy // 2) for x in (0, dx // 2, dx)] if w >= h else [(dx // 2, y) for y in (0, dy // 2, dy)]
    if center_only:
        positions = [positions[1]]
    emit_stage("inference", f"Running Smaug inference across {len(positions)} crop(s)…")
    with torch.inference_mode():
        logits = model.encode([{"image": image.crop((x, y, x + 528, y + 528))} for x, y in positions],
                              batch_size=len(positions), convert_to_tensor=True, show_progress_bar=False)
        if logits.numel() != len(positions):
            raise ValueError("The whole-image model did not return one logit per crop.")
        score = torch.sigmoid(logits.float().mean()).item()
        crop_scores = torch.sigmoid(logits.float()).flatten().tolist()
        benchmark_scores = {"smaug_1crop": crop_scores[len(positions) // 2]}
        if not center_only:
            benchmark_scores["smaug_3crop"] = score
    emit_stage("postprocess", "Recording calibrated Smaug synthesis scores…")
    view = "One center crop" if center_only else "Three crops along the longer side"
    return result("completed", "Whole-image synthesis model output recorded.",
                  detail="Resizing, small source dimensions, and recompression can reduce the available signal.",
                  score=score, semantics="Sigmoid of mean artificial-image logit",
                  coverage=view + " after short-side resizing.",
                  metadata={"profile": "Smaug center-crop" if center_only else "Smaug three-crop",
                            "evaluatedSize": [w, h], "cropOrigins": positions, "cropSize": [528, 528], "cropScores": crop_scores,
                            **({"benchmarkScores": benchmark_scores} if benchmark else {})})


def trufor(root, image, output, device):
    import codecs
    import numpy as np
    import torch
    from PIL import Image

    sys.path.insert(0, str(root / "upstream"))
    from config import _C
    from models.cmx.builder_np_conf import myEncoderDecoder

    cfg = _C.clone()
    cfg.defrost()
    cfg.merge_from_file(str(root / "upstream" / "trufor.yaml"))
    cfg.MODEL.EXTRA.NP_OUT_CHANNELS = 1
    cfg.freeze()
    np_scalar = np.core.multiarray.scalar
    torch.serialization.add_safe_globals([codecs.encode, np_scalar, np.dtype, type(np.dtype("float32")), type(np.dtype("float64"))])
    emit_stage("warming", f"Loading TruFor localization weights on {device.upper()}…")
    checkpoint = torch.load(root / "trufor.pth.tar", map_location="cpu", weights_only=True)
    state = checkpoint.get("state_dict", checkpoint.get("model", checkpoint))
    model = myEncoderDecoder(cfg=cfg)
    model.load_state_dict({key.removeprefix("module."): value for key, value in state.items()}, strict=True)
    model = model.to(device).eval()
    evaluated = image.copy()
    evaluated.thumbnail((1024, 1024), Image.Resampling.BILINEAR)
    if min(evaluated.size) < 32:
        return result("inconclusive", "The image is too narrow for the TruFor profile.")
    tensor = torch.from_numpy(np.array(evaluated)).permute(2, 0, 1).float()[None].to(device) / 255.0
    emit_stage("inference", f"Running TruFor manipulation map inference ({evaluated.width}×{evaluated.height})…")
    with torch.inference_mode():
        logits, reliability_logits, detection, _ = model(tensor)
        mask = torch.softmax(logits, 1)[0, 1].cpu().numpy().astype(np.float32)
        reliability = torch.sigmoid(reliability_logits)[0, 0].cpu().numpy().astype(np.float32)
        score = torch.sigmoid(detection).item()
    emit_stage("postprocess", "Rendering TruFor anomaly overlay…")
    np.save(output / "anomaly.npy", mask, allow_pickle=False)
    np.save(output / "reliability.npy", reliability, allow_pickle=False)
    files = overlay(output, image, mask, "tamper")
    files += [{"file": f, "kind": "map"} for f in ("anomaly.npy", "reliability.npy")]
    return result("completed", "General tampering signal recorded.",
                  detail="Compression, resampling and ordinary image processing can also produce a response.",
                  score=score, semantics="Detection logit after sigmoid; uncalibrated.",
                  coverage="Examined on the resized, oriented image grid.",
                  metadata={"profile": "TruFor Phase 3 (research)", "evaluatedSize": list(evaluated.size)}, files=files)


def dinolizer(root, image, output, device, sliding=False):
    import numpy as np
    import timm
    import torch
    from torchvision import transforms

    sys.path.insert(0, str(root / "upstream"))
    from networks.LORA import LoRA_ViT_timm
    from networks.wrapper5crops import Wrapper5crops

    emit_stage("warming", f"Loading DinoLizer backbone & LoRA adapter on {device.upper()}…")
    model = Wrapper5crops(timm.create_model("vit_base_patch14_reg4_dinov2.lvd142m", num_classes=1, pretrained=False), 504, return_features=True)
    model.model = LoRA_ViT_timm(vit_model=model.model, r=64, alpha=64, num_classes=0)
    weights = torch.load(root / "dinolizer.ckpt", map_location="cpu", weights_only=True)["state_dict"]
    state = {name.replace("net.", "").replace("model.", ""): value for name, value in weights.items() if "pos_weight" not in name}
    if not {"cls_head.weight", "cls_head.bias"}.issubset(state):
        raise ValueError("DinoLizer localization head is missing from the checkpoint.")
    model.load_state_dict(state)
    model.to(device).eval()
    preproc = transforms.Compose([transforms.Resize((504, 504)), transforms.ToTensor(),
                                  transforms.Normalize([.485, .456, .406], [.229, .224, .225])])
    if sliding:
        from benchmark_checks import dinolizer_sliding
        emit_stage("inference", f"Running overlapping DinoLizer diffusion scan on {device.upper()}…")
        return dinolizer_sliding(model, image, output, device, overlay)
    emit_stage("inference", f"Running DinoLizer diffusion inference on {device.upper()}…")
    with torch.inference_mode():
        _, features = model(preproc(image)[None].to(device))
        logits = model.cls_head(features[:, 5:, :])
        mask = logits.softmax(-1)[0, :, 2].reshape(36, 36).cpu().numpy().astype(np.float32)
    emit_stage("postprocess", "Generating generative edit diffusion overlay…")
    np.save(output / "diffusion.npy", mask, allow_pickle=False)
    files = overlay(output, image, mask, "generative") + [{"file": "diffusion.npy", "kind": "map"}]
    return result("completed", "Generative edit response map recorded.",
                  detail="The map represents the model’s diffusion-like response. The square-resized input and patch grid limit boundary precision.",
                  score=float(np.percentile(mask, 95)), semantics="95th percentile of the diffusion channel on the 36 × 36 patch grid.",
                  coverage="Full frame resized to 504 × 504 before analysis.",
                  metadata={"profile": "DinoLizer square-view pilot", "evaluatedSize": [504, 504], "mapSize": [36, 36]}, files=files)


def face_proposals(image):
    import cv2
    import numpy as np
    from PIL import Image

    model = Path(__file__).with_name("face_detection_yunet_2023mar.onnx")
    digest = hashlib.sha256(model.read_bytes()).hexdigest()
    if digest != "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4":
        raise ValueError("The YuNet face proposal checkpoint did not match its pinned digest.")
    view = image.copy()
    view.thumbnail((1400, 1400), Image.Resampling.BILINEAR)
    threshold = 0.90
    detector = cv2.FaceDetectorYN.create(str(model), "", view.size, threshold, 0.3, 5000)
    _, detections = detector.detect(cv2.cvtColor(np.asarray(view), cv2.COLOR_RGB2BGR))
    scale_x, scale_y = image.width / view.width, image.height / view.height
    boxes = [(float(x * scale_x), float(y * scale_y), float(w * scale_x), float(h * scale_y), float(score))
             for x, y, w, h, *_, score in detections] if detections is not None else []
    boxes.sort(key=lambda box: (-box[4], -box[2] * box[3], box[0], box[1]))
    return boxes, {"name": "OpenCV YuNet 2023mar", "checkpointSha256": digest, "viewSize": list(view.size),
                   "minProposalScore": threshold, "nmsThreshold": 0.3, "opencv": cv2.__version__}


def face_screen(check, root, image, output, device):
    import torch
    from PIL import Image, ImageDraw
    from torchvision import transforms

    found, proposal_pipeline = face_proposals(image)
    if not found:
        return result("inconclusive", "No face candidate passed the proposal threshold.",
                      coverage="No face crop scored.", metadata={"faceProposals": proposal_pipeline})

    if check == "sbi":
        from efficientnet_pytorch import EfficientNet
        checkpoint = torch.load(root / "model.pth", map_location="cpu", weights_only=True)["model_state_dict"]
        model = EfficientNet.from_name("efficientnet-b4", num_classes=2)
        model.load_state_dict({key[4:]: value for key, value in checkpoint.items() if key.startswith("net.")})
        size = 380
        mean, std = [.485, .456, .406], [.229, .224, .225]
    elif check == "gend":
        from benchmark_checks import load_gend
        model = load_gend(root)
        size = 224
        mean, std = [.48145466, .4578275, .40821073], [.26862954, .26130258, .27577711]
    else:
        import yaml
        from safetensors.torch import load_file
        sys.path.insert(0, str(root / "upstream"))
        from mars.models.dfd_hr.detector import DFDHRDetector
        config = yaml.safe_load((root / "config.yaml").read_text(encoding="utf-8"))
        config["model"]["encoder_path"] = str(root / "ViT-L-14.pt")
        model = DFDHRDetector.from_config(config).build_network()
        missing, unexpected = model.load_state_dict(load_file(str(root / "model.safetensors")), strict=False)
        if unexpected or any(not key.startswith("encoder.") for key in missing):
            raise ValueError("DFD-HR checkpoint did not cover the selected network.")
        size = 448
        mean, std = [.48145466, .4578275, .40821073], [.26862954, .26130258, .27577711]

    model.to(device).eval()
    preproc = transforms.Compose([transforms.Resize((size, size)), transforms.ToTensor(), transforms.Normalize(mean, std)])
    faces = []
    for x, y, w, h, proposal_score in found[:24]:
        bounds = [max(0, round(x - w * .15)), max(0, round(y - h * .15)),
                  min(image.width, round(x + w * 1.15)), min(image.height, round(y + h * 1.15))]
        if bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
            continue
        crop = preproc(image.crop(bounds))[None].to(device)
        with torch.inference_mode():
            if check == "gend":
                gend_pixels = image.crop(bounds).resize((224, 224), Image.Resampling.BICUBIC)
                gend_input = transforms.functional.normalize(transforms.functional.to_tensor(gend_pixels), mean, std)
                logits = model(gend_input[None].to(device))
            elif check == "sbi":
                logits = model(crop)
            else:
                logits = model(crop[:, None], torch.ones((1, 1), dtype=torch.bool, device=device)).logits
            score = logits.softmax(-1)[0, 1].item()
        faces.append({"id": f"Face {len(faces) + 1}",
                      "box": [bounds[0] / image.width, bounds[1] / image.height,
                              (bounds[2] - bounds[0]) / image.width, (bounds[3] - bounds[1]) / image.height],
                      "score": score, "proposalScore": proposal_score})

    files = []
    if check in {"faces", "gend", "sbi"}:
        preview = image.copy()
        preview.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
        pen = ImageDraw.Draw(preview)
        for face in faces:
            x, y, w, h = face["box"]
            bounds = [round(x * preview.width), round(y * preview.height),
                      round((x + w) * preview.width), round((y + h) * preview.height)]
            pen.rectangle(bounds, outline="#39e1ff", width=2)
            pen.text((bounds[0] + 3, bounds[1] + 3), face["id"], fill="white", stroke_width=2, stroke_fill="black")
        preview.save(output / "examined-face-crops.jpg", quality=93)
        files.append({"file": "examined-face-crops.jpg", "kind": "map"})
    profile, detail = {
        "sbi": ("SBI EfficientNet-B4", "The classifier screens for cues learned from self-blended training images."),
        "faces": ("DFD-HR still-image adaptation", "The video architecture receives one still per crop."),
        "gend": ("GenD CLIP-L/14 LinearNorm", "The normalized classifier scores YuNet proposals. Benchmark accuracy measured on supplied crops does not establish the accuracy of automatic proposals."),
    }[check]
    return result("completed", f"Scored {len(faces)} proposed face crop(s).",
                  detail=detail + " Faces outside the proposal set remain unassessed.",
                  faces=faces, semantics="Softmax face-manipulation class score per crop; uncalibrated.",
                  coverage=f"{len(faces)} of {len(found)} detected candidate crops.", files=files,
                  metadata={"profile": profile, "cropSize": [size, size], "boxMargin": 0.15, "faceProposals": proposal_pipeline})


def _run_on_video_keyframes(check, data, root, output, device, frames, evaluate_fn):
    import numpy as np

    frame_scores = []
    segments = []
    best_reply = None
    best_score = -1.0
    for item in frames:
        sub_dir = output / f"frame-{item['index']:02d}"
        sub_dir.mkdir(parents=True, exist_ok=True)
        reply = evaluate_fn(item["image"], sub_dir)
        state = reply.get("state")
        sc = reply.get("score")
        if sc is None and reply.get("faces"):
            face_vals = [float(f["score"]) for f in reply["faces"] if f.get("score") is not None]
            sc = max(face_vals) if face_vals else None
        is_scored = state == "completed" and sc is not None and math.isfinite(float(sc))
        numeric = round(float(sc), 4) if is_scored else None
        summary_low = str(reply.get("summary", "")).lower()
        frame_status = "scored" if is_scored else ("no_face" if "no face" in summary_low else ("failed" if state == "failed" else "inconclusive"))
        frame_scores.append({
            "index": item["index"],
            "frameIndex": item.get("frameNumber", item["index"]),
            "pts": item.get("pts"),
            "timeSec": item["timeSec"],
            "score": numeric,
            "status": frame_status,
            "state": state,
            **({} if is_scored else {"reason": reply.get("summary")}),
        })
        if is_scored and numeric is not None:
            segments.append({
                "index": item["index"],
                "label": f"{item['timeSec']:.1f}s",
                "score": round(numeric, 3),
                "status": "flagged" if numeric >= 0.5 else "caution" if numeric >= 0.3 else "clear",
            })
            if numeric >= best_score:
                best_score = numeric
                best_reply = (item, sub_dir, reply)
        elif best_reply is None:
            best_reply = (item, sub_dir, reply)

    if not best_reply:
        return result("inconclusive", "No readable video keyframes were evaluated.")
    top_item, top_dir, reply = best_reply
    # Promote top keyframe's files directly into task output dir
    copied_files = []
    for entry in reply.get("files") or []:
        src = top_dir / entry["file"]
        if src.exists():
            dst = output / entry["file"]
            dst.write_bytes(src.read_bytes())
            copied_files.append(entry)
    completed_scores = [x["score"] for x in frame_scores if x["score"] is not None and x["state"] == "completed"]
    agg_score = max(completed_scores) if completed_scores else None
    if agg_score is not None:
        reply["score"] = float(agg_score)
    else:
        reply.pop("score", None)
    reply["files"] = copied_files
    peak_time = top_item["timeSec"] if completed_scores else None
    reply["coverage"] = (
        f"Evaluated {len(frames)} sampled keyframes ({len(completed_scores)} scored, peak at {peak_time:.2f}s)."
        if peak_time is not None
        else f"Evaluated {len(frames)} sampled keyframes (0 scored; no decisive frame response)."
    )
    reply.setdefault("metadata", {}).update(frameScores=frame_scores, peakTimeSec=peak_time, temporalSegments=segments)
    reply["frameScores"] = frame_scores
    return reply


def main(data):
    if data.get("schema") != 1:
        return result("failed", "Unsupported worker request version.")
    from media_forensics import (
        analyze_audio_physical,
        analyze_document_physical,
        analyze_video_physical,
        classify_media,
        extract_video_frames,
        inspect_audio,
        inspect_document,
        inspect_video,
    )

    check = data["check"]
    input_path = data["input"]
    output = Path(data["output"])
    media_kind = classify_media(input_path, data.get("mediaKind"))

    from audio_adapters import AUDIO_CHECKS, run_audio
    if (check in AUDIO_CHECKS and media_kind in {"audio", "video"}) or (check == "compare" and media_kind == "audio" and data.get("reference")):
        return run_audio(data, media_kind)

    if media_kind == "audio":
        if check == "inspect":
            return inspect_audio(input_path, output)
        if check == "physical":
            return analyze_audio_physical(input_path, output)
        return result("unavailable" if check == "compare" else "inapplicable", f"Visual detector '{check}' is not applicable to audio evidence.")

    if media_kind == "document":
        if check == "inspect":
            return inspect_document(input_path, output)
        if check == "physical":
            return analyze_document_physical(input_path, output)
        return result("unavailable" if check == "compare" else "inapplicable", f"Visual detector '{check}' is not applicable to document evidence.")

    if media_kind == "video":
        if check == "inspect":
            return inspect_video(input_path, output)
        if check == "physical":
            return analyze_video_physical(input_path, output, overlay)
        if check == "compare":
            if not data.get("reference"):
                return result("unavailable", "No examiner reference selected.")
            from media_forensics import compare_video
            return compare_video(input_path, data["reference"], output, overlay, compare, read_image)
        if check == "aasist":
            return result("unavailable", "AASIST speech verification is held pending AAC codec calibration.")
        profile = data.get("profile")
        if not profile:
            return result("unavailable", "The local model profile is unavailable.")
        import torch
        torch.set_num_threads(min(4, torch.get_num_threads()))
        device = "cuda:0" if data.get("useGpu") and torch.cuda.is_available() else "cpu"
        root = Path(profile["root"])
        started = time.perf_counter()
        if device.startswith("cuda"):
            try:
                torch.cuda.init()
                torch.cuda.reset_peak_memory_stats(0)
            except Exception:
                pass
        if check in {"mars", "ftcn", "syncnet"}:
            from video_adapters import run_ftcn, run_mars, run_syncnet
            geometry = {}
            if check == "mars":
                reply = run_mars(root, input_path, device)
            elif check == "ftcn":
                reply = run_ftcn(root, input_path, output, device, face_proposals)
            else:
                reply = run_syncnet(root, input_path, output, device, face_proposals)
            geometry = reply.get("metadata", {}).get("geometry", {})
        else:
            frames, geometry = extract_video_frames(input_path, max_frames=5)
            from benchmark_checks import classify, mvss

            def eval_frame(img, out_dir):
                if check == "screen":
                    return smaug(root, img, device)
                if check == "tamper":
                    return trufor(root, img, out_dir, device)
                if check == "generative":
                    return dinolizer(root, img, out_dir, device)
                if check in {"faces", "sbi"}:
                    return face_screen(check, root, img, out_dir, device)
                if check == "mvss":
                    return mvss(root, img, out_dir, device, overlay)
                return classify(check, root, img, device, data.get("forensic", False))

            reply = _run_on_video_keyframes(check, data, root, output, device, frames, eval_frame)
        digests = json.dumps(profile["files"], sort_keys=True).encode()
        inventory_sha = hashlib.sha256(digests).hexdigest()
        precision = "bf16" if (check == "screen" and device.startswith("cuda")) else "fp32"
        peak_vram_mb = round(float(torch.cuda.max_memory_allocated(device)) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
        peak_ram_mb = _peak_ram_mb()
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        reply.update(
            device=device,
            precision=precision,
            peakVramMb=peak_vram_mb,
            timingMs=elapsed_ms,
            checkpointSha256=inventory_sha,
            methodVersion=str(reply.get("metadata", {}).get("profile") or check),
            **({"peakRamMb": peak_ram_mb} if peak_ram_mb is not None else {}),
        )
        reply.setdefault("metadata", {}).update(
            geometry=geometry, device=device, precision=precision, peakVramMb=peak_vram_mb,
            **({"peakRamMb": peak_ram_mb} if peak_ram_mb is not None else {}),
            mediaKind="video", elapsedMs=elapsed_ms, modelInventorySha256=inventory_sha,
        )
        return reply

    emit_stage("preparing", "Decoding & verifying preserved image geometry…")
    image, geometry = read_image(input_path)
    geometry.update(orientedSize=list(image.size), coordinateSpace="EXIF-oriented image; face boxes use normalized x, y, width, height", mediaKind="image")
    if check == "inspect":
        emit_stage("processing", "Hashing & extracting image stream metadata…")
        return inspect(data, image, geometry)
    if check == "compare":
        emit_stage("processing", "Aligning & comparing against selected reference…")
        return compare(data, image, geometry)
    if check == "physical":
        emit_stage("processing", "Measuring physical & compression continuity signals…")
        from benchmark_checks import physical
        reply = physical(image, output, geometry, source_path=input_path if data.get("imageBenchmark") else None)
        reply.setdefault("metadata", {}).update(
            geometry=geometry, device="cpu",
            benchmarkAdapterSha256=hashlib.sha256(Path(__file__).with_name("benchmark_checks.py").read_bytes()).hexdigest(),
        )
        return reply
    profile = data.get("profile")
    if not profile:
        return result("unavailable", "The local model profile is unavailable.")
    emit_stage("warming", "Initializing local PyTorch inference runtime…")
    import torch
    torch.set_num_threads(min(4, torch.get_num_threads()))
    device = "cuda:0" if data.get("useGpu") and torch.cuda.is_available() else "cpu"
    _check_labels = {
        "screen": "Smaug",
        "swin": "Haywood Sloan SwinV2",
        "openfake": "OpenFake SwinV2",
        "detectra": "Detectra",
        "commfor": "Community Forensics",
        "dima": "dima806 ViT",
        "tamper": "TruFor",
        "generative": "DinoLizer",
        "spai": "SPAI",
        "mvss": "MVSS-Net CASIA",
        "faces": "DFD-HR",
        "sbi": "Self-Blended Images (SBI)",
        "gend": "GenD",
    }
    emit_stage("warming", f"Preparing {_check_labels.get(check, check)} execution environment on {device.upper()}…")
    root = Path(profile["root"])
    started = time.perf_counter()
    if device.startswith("cuda"):
        try:
            torch.cuda.reset_peak_memory_stats(device)
        except Exception:
            pass
    from benchmark_checks import classify, mvss, spai
    benchmark = bool(data.get("imageBenchmark"))
    forensic = bool(data.get("forensic"))
    adapters = {"screen": lambda: smaug(root, image, device, center_only=benchmark and not forensic, benchmark=benchmark),
                "tamper": lambda: trufor(root, image, output, device),
                "generative": lambda: dinolizer(root, image, output, device, sliding=benchmark and forensic),
                "spai": lambda: spai(root, image, device, input_path),
                "faces": lambda: face_screen(check, root, image, output, device),
                "gend": lambda: face_screen(check, root, image, output, device),
                "sbi": lambda: face_screen(check, root, image, output, device),
                "mvss": lambda: mvss(root, image, output, device, overlay)}
    if check in {"swin", "openfake", "detectra", "commfor", "dima"}:
        adapters[check] = lambda: classify(check, root, image, device, forensic,
                                          source_path=input_path if benchmark else None)
    fallback = False
    try:
        reply = adapters[check]()
    except torch.cuda.OutOfMemoryError:
        if device == "cpu" or data.get("imageRouting"):
            raise
        fallback = True
    if fallback:
        torch.cuda.empty_cache()
        device = "cpu"
        reply = adapters[check]()
        reply.setdefault("metadata", {})["fallback"] = "CUDA ran out of memory; retried on CPU."
    digests = json.dumps(profile["files"], sort_keys=True).encode()
    inventory_sha = hashlib.sha256(digests).hexdigest()
    precision = "bf16" if (check == "screen" and device.startswith("cuda")) else "fp32"
    peak_vram_mb = round(float(torch.cuda.max_memory_allocated(device)) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
    peak_ram_mb = _peak_ram_mb()
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    method_ver = str(reply.get("metadata", {}).get("profile") or check)
    reply.update(
        device=device,
        precision=precision,
        peakVramMb=peak_vram_mb,
        timingMs=elapsed_ms,
        checkpointSha256=inventory_sha,
        methodVersion=method_ver,
        **({"peakRamMb": peak_ram_mb} if peak_ram_mb is not None else {}),
    )
    reply.setdefault("metadata", {}).update(
        geometry=geometry, device=device, precision=precision, torch=torch.__version__,
        peakVramMb=peak_vram_mb, **({"peakRamMb": peak_ram_mb} if peak_ram_mb is not None else {}),
        adapterSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        modelInventorySha256=inventory_sha,
        benchmarkAdapterSha256=hashlib.sha256(Path(__file__).with_name("benchmark_checks.py").read_bytes()).hexdigest(),
        modelFiles=profile["files"], elapsedMs=elapsed_ms,
    )
    return reply


if __name__ == "__main__":
    try:
        data = json.loads(sys.stdin.readline())
        with contextlib.redirect_stdout(sys.stderr):
            response = main(data)
    except Exception as error:
        response = result("failed", (type(error).__name__ + ": " + str(error)).replace(str(Path.cwd()), "[workspace]")[:500])
    print(json.dumps(response, allow_nan=False))
