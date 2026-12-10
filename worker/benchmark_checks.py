"""Additional offline image checks imported from the benchmark adapters."""
from importlib.util import find_spec
from io import BytesIO
import json
from pathlib import Path
import sys


def _emit_stage(stage, detail):
    """Emit structured live stage progress to stderr for Electron worker streaming."""
    try:
        print(f"KD_STAGE:{json.dumps({'stage': stage, 'detail': detail})}", file=sys.stderr, flush=True)
    except Exception:
        pass


def classify(check, root, image, device, forensic=False, source_path=None):
    import torch
    from PIL import Image

    if check in {"detectra", "commfor"}:
        import timm
        from safetensors.torch import load_file
        from torchvision import transforms

        name = "Detectra" if check == "detectra" else "Community Forensics"
        _emit_stage("warming", f"Loading & warming {name} ViT weights on {device.upper()}…")
        model = timm.create_model("vit_small_patch16_384.augreg_in21k_ft_in1k", pretrained=False, num_classes=1)
        state = load_file(str(root / "model.safetensors"))
        if state and all(key.startswith("vit.") for key in state):
            state = {key[4:]: value for key, value in state.items()}
        model.load_state_dict(state, strict=True)
        model.to(device).eval()
        _emit_stage("processing", f"Preparing 384 × 384 center crop for {name}…")
        processor = transforms.Compose([
            transforms.Resize(440), transforms.CenterCrop(384), transforms.ToTensor(),
            transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ])
        coverage = "384 × 384 center crop after resizing the short side to 440 px."
        if source_path:
            # These two archived adapters decode native RGB without EXIF transposition.
            with Image.open(source_path) as original:
                image = original.convert("RGB")
        _emit_stage("inference", f"Running {name} synthesis inference on {device.upper()}…")
        with torch.inference_mode():
            score = torch.sigmoid(model(processor(image).unsqueeze(0).to(device)).reshape(-1)[0]).item()
        _emit_stage("postprocess", f"Computing calibrated {name} score…")
        key = "detectra_v1" if check == "detectra" else "commfor_384"
        return dict(state="completed", summary=f"{name} screened the center crop for synthesis traces.",
                    score=score, semantics="Synthetic-class sigmoid score (uncalibrated)", coverage=coverage,
                    detail="Changes near the outer edges can fall outside the crop.",
                    metadata={"profile": name, "syntheticClass": "ai_generated", "timm": timm.__version__,
                              **({"benchmarkScores": {key: score}, "coordinateSpace": "Native RGB before EXIF rotation"} if source_path else {})})

    # Initialize compiled scientific libraries before Transformers on Windows.
    import pandas  # noqa: F401
    import sklearn  # noqa: F401
    import transformers
    from transformers import AutoImageProcessor, AutoModelForImageClassification

    name, label = {
        "swin": ("Haywood Sloan SwinV2", "artificial"),
        "openfake": ("OpenFake SwinV2", "fake"),
        "dima": ("dima806 ViT", "FAKE"),
    }[check]
    if check == "openfake" and source_path:
        from PIL import ImageOps
        with Image.open(source_path) as original:
            image = ImageOps.exif_transpose(original).convert("RGB")
    _emit_stage("warming", f"Loading & warming {name} weights on {device.upper()}…")
    processor = AutoImageProcessor.from_pretrained(root, local_files_only=True, trust_remote_code=False)
    model = AutoModelForImageClassification.from_pretrained(
        root, local_files_only=True, trust_remote_code=False, use_safetensors=True,
    ).to(device).eval()
    indices = [int(key) for key, value in model.config.id2label.items() if value == label]
    if len(indices) != 1:
        raise ValueError("The positive class is missing or ambiguous.")
    index = indices[0]
    _emit_stage("inference", f"Running {name} patch inference on {device.upper()}…")
    with torch.inference_mode():
        score = model(**processor(images=image, return_tensors="pt").to(device)).logits[0].softmax(0)[index].item()
        stability = {}
        if check == "swin" and forensic:
            _emit_stage("processing", "Running JPEG-75 stability cross-check…")
            sample = image.copy()
            sample.thumbnail((1920, 1920), Image.Resampling.LANCZOS)
            buffer = BytesIO()
            sample.save(buffer, format="JPEG", quality=75)
            with Image.open(buffer) as jpeg:
                transformed = model(**processor(images=jpeg, return_tensors="pt").to(device)).logits[0].softmax(0)[index].item()
            stability = {"transformedSize": list(sample.size), "jpegQuality": 75,
                         "jpegScore": transformed, "absoluteScoreChange": abs(score - transformed)}
    _emit_stage("postprocess", f"Finalizing {name} probability score…")
    size = model.config.image_size
    detail = "Resizing can reduce small details. The score applies to the detector’s input view."
    if stability:
        detail += f" JPEG-75 comparison score {transformed:.3f}, change {abs(score - transformed):.3f}."
    return dict(state="completed", summary=f"{name} screened for whole-image synthesis.", score=score,
                semantics="Synthetic-class softmax score (uncalibrated)", detail=detail,
                coverage=f"Model input {size} × {size} px using the associated image processor.",
                metadata={"profile": name, "syntheticClass": label, "positiveIndex": index,
                          "transformers": transformers.__version__, **stability,
                          **({"benchmarkScores": {"openfake_swinv2": score}} if check == "openfake" else {})})


def mvss(root, image, output, device, save_overlay):
    import numpy as np
    import torch
    from PIL import Image
    from torch.nn.functional import interpolate, pad
    from torchvision.transforms.functional import normalize, to_tensor

    sys.path.insert(0, str(root / "upstream"))
    from mvssnet import get_mvss

    sample = image.copy()
    sample.thumbnail((1024, 1024), Image.Resampling.BILINEAR)
    if min(sample.size) < 32:
        return dict(state="inconclusive", summary="The resized image is too narrow for MVSS-Net.")
    model = get_mvss(backbone="resnet50", pretrained_base=False, nclass=1, sobel=True, constrain=True, n_input=3)
    raw = torch.load(root / "mvssnet_casia.pt", map_location="cpu", weights_only=True)
    state = raw.get("state_dict", raw.get("model", raw))
    model.load_state_dict({k.removeprefix("module."): v for k, v in state.items()}, strict=True)
    model.to(device).eval()
    with torch.inference_mode():
        inputs = normalize(to_tensor(sample), [0.485, 0.456, 0.406], [0.229, 0.224, 0.225])
        width, height = sample.size
        padded = pad(inputs.unsqueeze(0), (0, -width % 32, 0, -height % 32), mode="replicate").to(device)
        _, outputs = model(padded)
        outputs = interpolate(outputs, size=padded.shape[-2:], mode="bilinear", align_corners=False)
        values = torch.sigmoid(outputs[0, 0, :height, :width]).cpu().numpy()
    if not np.isfinite(values).all():
        return dict(state="inconclusive", summary="MVSS-Net returned a non-finite response map.")
    np.save(output / "mvss.npy", values.astype(np.float32), allow_pickle=False)
    files = save_overlay(output, image, values, "mvss") + [{"file": "mvss.npy", "kind": "map"}]
    return dict(state="completed", summary="MVSS-Net mapped local manipulation responses.",
                detail="High responses identify areas to inspect. Text, contrast edges and prior recompression can also respond strongly.",
                score=float(np.percentile(values, 99.5)), semantics="99.5th percentile of the model response map",
                coverage="CASIA checkpoint. Full oriented frame scaled to a maximum side of 1024 px.",
                files=files, metadata={"profile": "MVSS-Net CASIA", "evaluatedSize": list(sample.size), "padToStride": 32})


def physical_measurements(sample, native_bgr=None):
    """Bounded version of the custom benchmark's physical feature extractor."""
    import cv2
    import numpy as np
    from scipy.ndimage import uniform_filter

    bgr = native_bgr if native_bgr is not None else cv2.cvtColor(np.asarray(sample), cv2.COLOR_RGB2BGR)
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float64)
    height, width = gray.shape

    # Adaptive Wiener residual and variability across full 16 px blocks.
    mean = uniform_filter(gray, size=3)
    variance = np.maximum(0.0, uniform_filter(gray ** 2, size=3) - mean ** 2)
    noise_variance = float(np.percentile(variance, 10))
    estimate = mean + np.maximum(0, variance - noise_variance) / (variance + 1e-6) * (gray - mean)
    residual = gray - estimate
    residual_variance = float(np.var(residual) + 1e-8)
    rows, columns = height // 16, width // 16
    blocks = residual[:rows * 16, :columns * 16].reshape(rows, 16, columns, 16)
    block_variances = np.var(blocks, axis=(1, 3))

    # Spectral energy and color-plane periodicity.
    spectrum_power = np.abs(np.fft.fftshift(np.fft.fft2(gray))) ** 2
    ys, xs = np.ogrid[:height, :width]
    cy, cx = height // 2, width // 2
    radial = (xs - cx) ** 2 + (ys - cy) ** 2
    high = radial > (0.75 * min(cy, cx)) ** 2
    rgb_float = rgb.astype(np.float64)
    color_difference = rgb_float[:, :, 0] - 2 * rgb_float[:, :, 1] + rgb_float[:, :, 2]
    color_spectrum = np.abs(np.fft.fftshift(np.fft.fft2(color_difference)))

    # Re-encode every input format using the custom benchmark's Q90 settings.
    encoded, payload = cv2.imencode(".jpg", bgr, [cv2.IMWRITE_JPEG_QUALITY, 90])
    decoded = cv2.imdecode(payload, cv2.IMREAD_COLOR) if encoded else None
    if decoded is None:
        raise ValueError("The Q90 working copy could not be decoded.")
    jpeg_difference = np.abs(bgr.astype(np.float32) - decoded.astype(np.float32))
    transitions = np.abs(np.diff(gray, axis=0))
    boundaries = transitions[7::8]
    interior_mean = (transitions.sum() - boundaries.sum()) / (transitions.size - boundaries.size + 1e-6)

    # Symmetric horizontal gray-level co-occurrence distribution at distance 1.
    stride = 2 if max(height, width) > 400 else 1
    texture = gray[::stride, ::stride].astype(np.int32)
    pair_indices = 256 * texture[:, :-1] + texture[:, 1:]
    counts = np.bincount(pair_indices.ravel(), minlength=65536).reshape(256, 256)
    counts = counts + counts.T
    distribution = counts / counts.sum()
    distance = np.arange(256)
    squared_distance = (distance[:, None] - distance[None, :]) ** 2

    return {
        "noise_var_est": noise_variance,
        "kurtosis": float(np.mean(residual ** 4) / residual_variance ** 2),
        "noise_cv": float(block_variances.std() / (block_variances.mean() + 1e-6)),
        "hf_energy_ratio": float(spectrum_power[high].sum() / (spectrum_power.sum() + 1e-8)),
        "ela_mean": float(jpeg_difference.mean()),
        "ela_max": float(jpeg_difference.max()),
        "bac_h": float(boundaries.mean() / (interior_mean + 1e-6)),
        "glcm_homo": float(np.sum(distribution / (1 + squared_distance))),
        "glcm_energy": float(np.linalg.norm(distribution)),
        "cfa_energy": float(color_spectrum.std() / (color_spectrum.mean() + 1e-6)),
    }


def physical(image, output, geometry, source_path=None):
    import numpy as np
    import cv2
    from PIL import Image, ImageChops

    sample = image.copy()
    sample.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
    if min(sample.size) < 16:
        return dict(state="inconclusive", summary="Image is too small for comparable physical diagnostics.")
    gray = np.array(sample.convert("L"), dtype=np.float32)
    residual = gray - cv2.blur(gray, (5, 5))
    window = np.outer(np.hanning(gray.shape[0]), np.hanning(gray.shape[1]))
    spectrum = np.log1p(np.abs(np.fft.fftshift(np.fft.fft2((gray - gray.mean()) * window))))
    maps = {"local-residual": np.abs(residual), "frequency-spectrum": spectrum}
    if geometry["format"] == "JPEG":
        buffer = BytesIO()
        sample.save(buffer, format="JPEG", quality=90)
        with Image.open(buffer) as decoded:
            maps["jpeg-recompression"] = np.array(ImageChops.difference(sample, decoded.convert("RGB"))).mean(axis=2)
    files = []
    for name, values in maps.items():
        ceiling = max(float(np.percentile(values, 99)), 1e-6)
        scaled = np.uint8(np.clip(values / ceiling, 0, 1) * 255)
        Image.fromarray(scaled).save(output / (name + ".png"))
        files.append({"file": name + ".png", "kind": "map"})
    try:
        native = None
        if source_path and image.width * image.height <= 12_000_000:
            native = cv2.imdecode(np.fromfile(source_path, dtype=np.uint8), cv2.IMREAD_COLOR)
            if native is None:
                native = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)
        numeric = physical_measurements(sample, native)
        if not np.isfinite(list(numeric.values())).all():
            raise ValueError("Non-finite physical measurements.")
        measurements = {"physicalMeasurements": numeric,
                        "measurementVersion": "benchmark-native-v1" if native is not None else "custom-image-features-v1-bounded",
                        "measurementSize": list(image.size if native is not None else sample.size)}
        if source_path and native is None:
            measurements["physicalMeasurementStatus"] = "Native-grid recipe unavailable above 12 megapixels. The displayed diagnostics use a resized copy."
    except (ImportError, ValueError, cv2.error):
        measurements = {"physicalMeasurementStatus": "Numeric image measurements unavailable in this runtime or image."}
    diagnostics = {}
    if source_path:
        try:
            diagnostics, diagnostic_files = structural_image_checks(image, output, geometry)
            files.extend(diagnostic_files)
        except (ValueError, cv2.error):
            diagnostics["structuralMeasurementStatus"] = "The optional structural exhibit could not be produced."
    return dict(state="completed", summary="Physical diagnostics generated for visual review.",
                detail="The residual highlights fine detail and texture. Bright spectrum points show periodic structure. JPEG differences show response to a new encoding. Ordinary image content and prior processing can produce all three.",
                coverage="Full oriented view, capped at 1280 px. Recompression map applies to JPEG inputs.",
                metadata={"profile": "Local residual, 2D FFT and JPEG diagnostics", "evaluatedSize": list(sample.size),
                          "residualWindowPx": 5, "fftWindow": "2D Hann",
                          "displayClipPercentile": 99, "jpegQuality": 90 if "jpeg-recompression" in maps else None,
                          **measurements, **diagnostics},
                files=files)


def spai(root, image, device, source_path=None):
    import types
    import numpy as np
    import torch
    from PIL import Image, ImageOps

    # Upstream imports seaborn for optional plots. The inference path never calls it.
    if find_spec("seaborn") is None:
        sys.modules.setdefault("seaborn", types.ModuleType("seaborn"))
    upstream = root / "upstream"
    sys.path.insert(0, str(upstream))
    from spai.config import get_config
    from spai.models import build_cls_model

    if source_path:
        with Image.open(source_path) as original:
            image = ImageOps.exif_transpose(original).convert("RGB")
    if min(image.size) < 32 or max(image.size) / min(image.size) > 12:
        return dict(state="inconclusive", summary="Image geometry is outside the SPAI screening profile.")
    size = image.size
    if max(size) > 1536:
        scale = 1536 / max(size)
        image = image.resize(tuple(max(1, round(n * scale)) for n in size), Image.Resampling.BILINEAR)
    checkpoint = root / "spai.pth"
    cfg = get_config({"cfg": str(upstream / "configs" / "spai.yaml"), "pretrained": str(checkpoint)})
    if cfg.MODEL_WEIGHTS != "mfm":
        raise ValueError("The SPAI profile must use the checkpoint's offline backbone.")
    model = build_cls_model(cfg)
    from yacs.config import CfgNode

    torch.serialization.add_safe_globals([CfgNode, set])
    state = torch.load(checkpoint, map_location="cpu", weights_only=True, mmap=True)
    missing, _ = model.load_state_dict(state.get("model", state), strict=False)
    if missing:
        raise ValueError("The SPAI checkpoint is missing inference tensors.")
    model.to(device).eval()
    pixels = torch.from_numpy(np.asarray(image, dtype=np.float32) / 255.0)
    pixels = pixels.permute(2, 0, 1).unsqueeze(0).to(device)
    with torch.inference_mode():
        logit = model([pixels], feature_extraction_batch_size=32)
        score = torch.sigmoid(logit).item()
    return dict(state="completed", summary="SPAI screened image patches for synthesis signals.",
                score=score, semantics="Synthetic-class sigmoid score (uncalibrated)",
                coverage=f"Oriented working image {image.width} × {image.height} px.",
                metadata={"profile": "SPAI spectral patch attention", "benchmarkScores": {"spai": score},
                          "evaluatedSize": list(image.size), "patchBatchSize": 32})


def dinolizer_sliding(model, image, output, device, save_overlay):
    import numpy as np
    import torch
    from PIL import Image
    from torch.nn.functional import interpolate
    from torchvision import transforms

    side = 504
    scale = min(1.0, 1280 / max(image.size))
    view = image.resize(tuple(max(1, round(n * scale)) for n in image.size), Image.Resampling.BILINEAR) if scale < 1 else image
    if min(view.size) < side:
        scale = side / min(view.size)
        size = tuple(max(side, round(n * scale)) for n in view.size)
        if max(size) > 4096:
            return dict(state="inconclusive", summary="Image aspect ratio exceeds the sliding-window coverage limit.")
        view = view.resize(size, Image.Resampling.BICUBIC)
    width, height = view.size
    stride = 252 if max(view.size) > 900 else 128

    def origins(length):
        starts = list(range(0, length - side + 1, stride))
        if starts[-1] != length - side:
            starts.append(length - side)
        return starts

    positions = [(x, y) for y in origins(height) for x in origins(width)]
    preprocess = transforms.Compose([transforms.ToTensor(),
        transforms.Normalize([.485, .456, .406], [.229, .224, .225])])
    accum = np.zeros((height, width, 3), dtype=np.float32)
    count = np.zeros((height, width, 1), dtype=np.float32)
    batch_size = 4 if device.startswith("cuda") else 1
    with torch.inference_mode():
        for offset in range(0, len(positions), batch_size):
            batch = positions[offset:offset + batch_size]
            crops = [preprocess(view.crop((x, y, x + side, y + side))) for x, y in batch]
            _, features = model(torch.stack(crops).to(device))
            logits = model.cls_head(features[:, 5:, :]).reshape(-1, 36, 36, 3).permute(0, 3, 1, 2)
            planes = interpolate(logits, size=(side, side), mode="bicubic", align_corners=False)
            for (x, y), plane in zip(batch, planes.permute(0, 2, 3, 1).cpu().numpy()):
                accum[y:y + side, x:x + side] += plane
                count[y:y + side, x:x + side] += 1
    accum /= count
    probabilities = np.exp(accum - accum.max(axis=2, keepdims=True))
    mask = probabilities[:, :, 2] / probabilities.sum(axis=2)
    if not np.isfinite(mask).all():
        return dict(state="inconclusive", summary="DinoLizer returned non-finite patch responses.")
    np.save(output / "diffusion.npy", mask, allow_pickle=False)
    files = save_overlay(output, image, mask, "generative") + [{"file": "diffusion.npy", "kind": "map"}]
    return dict(state="completed", summary="DinoLizer mapped diffusion-like responses across overlapping windows.",
                detail="The exhibit shows model responses in the image’s oriented coordinate space. Benign edges and processing can also produce responses.",
                score=float(np.percentile(mask, 99)), semantics="99th percentile of the diffusion-channel response",
                coverage=f"{len(positions)} overlapping 504 px windows on a {width} × {height} px grid.",
                files=files, metadata={"profile": "DinoLizer sliding-window", "evaluatedSize": [width, height],
                    "windowSize": side, "windowStride": stride, "windowOrigins": positions,
                    "coordinateSpace": "EXIF-oriented image; model response mapped to the full frame"})


def load_gend(root):
    import json
    import pandas  # noqa: F401
    import sklearn  # noqa: F401
    from safetensors.torch import load_file
    from torch import nn
    from torch.nn.functional import normalize
    from transformers import CLIPVisionConfig, CLIPVisionModel

    config = CLIPVisionConfig.from_dict(json.loads((root / "vision.json").read_text(encoding="utf-8")))
    vision = CLIPVisionModel(config)
    weights = load_file(str(root / "model.safetensors"))
    vision.load_state_dict({key.removeprefix("feature_extractor."): value for key, value in weights.items()
                            if key.startswith("feature_extractor.vision_model.")}, strict=True)
    head = nn.Linear(config.hidden_size, 2)
    head.load_state_dict({key.removeprefix("model.linear."): value for key, value in weights.items()
                          if key.startswith("model.linear.")}, strict=True)

    class FaceClassifier(nn.Module):
        def __init__(self):
            super().__init__()
            self.vision = vision
            self.head = head

        def forward(self, pixels):
            return self.head(normalize(self.vision(pixels).pooler_output, p=2, dim=1))

    return FaceClassifier()


def structural_image_checks(image, output, geometry):
    import cv2
    import numpy as np
    from PIL import Image, ImageDraw

    view = image.copy()
    view.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
    gray = cv2.cvtColor(np.asarray(view), cv2.COLOR_RGB2GRAY)
    keypoints, descriptors = cv2.SIFT_create(nfeatures=3000, contrastThreshold=.02, edgeThreshold=12).detectAndCompute(gray, None)
    matches = []
    if descriptors is not None and len(keypoints) >= 10:
        points = np.float32([point.pt for point in keypoints])
        for query, neighbors in enumerate(cv2.BFMatcher(cv2.NORM_L2).knnMatch(descriptors, descriptors, k=4)):
            distant = [n for n in neighbors if np.linalg.norm(points[n.trainIdx] - points[query]) >= 24]
            if len(distant) >= 2 and distant[0].distance < .72 * distant[1].distance:
                matches.append((points[query], points[distant[0].trainIdx]))

    files = []
    copy_move = {"keypoints": len(keypoints), "candidateMatches": len(matches), "inliers": 0,
                 "workingSize": list(view.size), "status": "no coherent match"}
    if len(keypoints) < 10:
        copy_move["status"] = "too few keypoints"
    if len(matches) >= 8:
        pairs = np.asarray(matches, dtype=np.float32)
        source = np.ascontiguousarray(pairs[:, 0])
        target = np.ascontiguousarray(pairs[:, 1])
        affine, mask = cv2.estimateAffine2D(source, target, method=cv2.RANSAC,
                                         ransacReprojThreshold=4, maxIters=2000)
        if affine is not None and mask is not None:
            inliers = mask.ravel() == 1
            src, dst = source[inliers], target[inliers]
            if (len(src) >= 8 and .2 <= abs(np.linalg.det(affine[:, :2])) <= 5
                    and min(src.std(axis=0).sum(), dst.std(axis=0).sum()) >= 6):
                pen = ImageDraw.Draw(view)
                # Draw actual correspondences instead of a synthetic response halo.
                for first, second in zip(src[:50], dst[:50]):
                    pen.line([tuple(first), tuple(second)], fill="#ffcd48", width=2)
                    for x, y in (first, second):
                        pen.ellipse([x - 3, y - 3, x + 3, y + 3], fill="#ffffff", outline="#182236")
                name = "repeated-patch-correspondences.png"
                view.save(output / name)
                files.append({"file": name, "kind": "map"})
                copy_move.update(inliers=len(src), status="coherent match", transform=affine.tolist(), artifact=name)

    jpeg = {"status": "requires an original JPEG"}
    if geometry["format"] == "JPEG":
        jpeg["status"] = "native grid exceeds the 4 megapixel diagnostic limit"
        if image.width * image.height <= 4_000_000 and min(image.size) >= 32 and geometry["exifOrientation"] == 1:
            pixels = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2GRAY).astype(np.float32)
            dv = np.abs(np.diff(pixels, axis=0, prepend=pixels[:1, :]))
            dh = np.abs(np.diff(pixels, axis=1, prepend=pixels[:, :1]))
            boundary = np.zeros_like(pixels)
            boundary[8::8, :] = dv[8::8, :]
            boundary[:, 8::8] += dh[:, 8::8]
            ratio = cv2.boxFilter(boundary, -1, (32, 32)) / (cv2.boxFilter(dv + dh, -1, (32, 32)) + 1e-4)
            deviation = np.abs(ratio - np.median(ratio))
            normalized = np.clip(deviation / (np.percentile(deviation, 99) + 1e-4), 0, 1)
            name = "jpeg-grid-deviation.png"
            Image.fromarray(np.uint8(normalized * 255)).save(output / name)
            files.append({"file": name, "kind": "map"})
            jpeg = {"status": "measured", "artifact": name, "workingSize": list(image.size),
                    "score": float(np.clip(np.std(ratio) * 4, 0, 1)), "windowSize": 32}
        elif geometry["exifOrientation"] != 1:
            jpeg["status"] = "EXIF rotation changes the displayed JPEG grid"
        elif min(image.size) < 32:
            jpeg["status"] = "image is too small for the 32 pixel measurement window"
    return {"copyMoveDiagnostics": copy_move, "jpegGridDiagnostics": jpeg}, files
