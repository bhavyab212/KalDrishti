"""Additional offline image checks imported from the benchmark adapters."""
from io import BytesIO
from pathlib import Path
import sys


def classify(check, root, image, device, forensic=False):
    import torch
    from PIL import Image

    if check in {"detectra", "commfor"}:
        import timm
        from safetensors.torch import load_file
        from torchvision import transforms

        model = timm.create_model("vit_small_patch16_384.augreg_in21k_ft_in1k", pretrained=False, num_classes=1)
        state = load_file(str(root / "model.safetensors"))
        if state and all(key.startswith("vit.") for key in state):
            state = {key[4:]: value for key, value in state.items()}
        model.load_state_dict(state, strict=True)
        model.to(device).eval()
        processor = transforms.Compose([
            transforms.Resize(440), transforms.CenterCrop(384), transforms.ToTensor(),
            transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ])
        name = "Detectra" if check == "detectra" else "Community Forensics"
        coverage = "384 × 384 center crop after resizing the short side to 440 px."
        with torch.inference_mode():
            score = torch.sigmoid(model(processor(image).unsqueeze(0).to(device)).reshape(-1)[0]).item()
        return dict(state="completed", summary=f"{name} screened the center crop for synthesis traces.",
                    score=score, semantics="Synthetic-class sigmoid score (uncalibrated)", coverage=coverage,
                    detail="Changes near the outer edges can fall outside the crop.",
                    metadata={"profile": name, "syntheticClass": "ai_generated", "timm": timm.__version__})

    # Initialize compiled scientific libraries before Transformers on Windows.
    import pandas  # noqa: F401
    import sklearn  # noqa: F401
    import transformers
    from transformers import AutoImageProcessor, AutoModelForImageClassification

    name, label = ("Haywood Sloan SwinV2", "artificial") if check == "swin" else ("dima806 ViT", "FAKE")
    processor = AutoImageProcessor.from_pretrained(root, local_files_only=True, trust_remote_code=False)
    model = AutoModelForImageClassification.from_pretrained(
        root, local_files_only=True, trust_remote_code=False, use_safetensors=True,
    ).to(device).eval()
    indices = [int(key) for key, value in model.config.id2label.items() if value == label]
    if len(indices) != 1:
        raise ValueError("The positive class is missing or ambiguous.")
    index = indices[0]
    with torch.inference_mode():
        score = model(**processor(images=image, return_tensors="pt").to(device)).logits[0].softmax(0)[index].item()
        stability = {}
        if check == "swin" and forensic:
            sample = image.copy()
            sample.thumbnail((1920, 1920), Image.Resampling.LANCZOS)
            buffer = BytesIO()
            sample.save(buffer, format="JPEG", quality=75)
            with Image.open(buffer) as jpeg:
                transformed = model(**processor(images=jpeg, return_tensors="pt").to(device)).logits[0].softmax(0)[index].item()
            stability = {"transformedSize": list(sample.size), "jpegQuality": 75,
                         "jpegScore": transformed, "absoluteScoreChange": abs(score - transformed)}
    size = model.config.image_size
    detail = "Resizing can reduce small details. The score applies to the detector’s input view."
    if stability:
        detail += f" JPEG-75 comparison score {transformed:.3f}, change {abs(score - transformed):.3f}."
    return dict(state="completed", summary=f"{name} screened for whole-image synthesis.", score=score,
                semantics="Synthetic-class softmax score (uncalibrated)", detail=detail,
                coverage=f"Model input {size} × {size} px using the associated image processor.",
                metadata={"profile": name, "syntheticClass": label, "positiveIndex": index,
                          "transformers": transformers.__version__, **stability})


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


def physical_measurements(sample):
    """Bounded version of the custom benchmark's physical feature extractor."""
    import cv2
    import numpy as np
    from scipy.ndimage import uniform_filter

    rgb = np.asarray(sample.convert("RGB"), dtype=np.uint8)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float64)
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
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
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


def physical(image, output, geometry):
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
        measurements = {"physicalMeasurements": physical_measurements(sample),
                        "measurementVersion": "custom-image-features-v1-bounded"}
    except (ImportError, ValueError):
        measurements = {"physicalMeasurementStatus": "Numeric image measurements unavailable in this runtime."}
    return dict(state="completed", summary="Physical diagnostics generated for visual review.",
                detail="The residual highlights fine detail and texture. Bright spectrum points show periodic structure. JPEG differences show response to a new encoding. Ordinary image content and prior processing can produce all three.",
                coverage="Full oriented view, capped at 1280 px. Recompression map applies to JPEG inputs.",
                metadata={"profile": "Local residual, 2D FFT and JPEG diagnostics", "evaluatedSize": list(sample.size),
                          "residualWindowPx": 5, "fftWindow": "2D Hann",
                          "displayClipPercentile": 99, "jpegQuality": 90 if "jpeg-recompression" in maps else None,
                          **measurements},
                files=files)
