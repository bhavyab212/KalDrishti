"""Model discovery, verification, and user-local model registration."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


PACKAGE_DIR = Path(__file__).resolve().parent
APP_ROOT = PACKAGE_DIR.parent
APP_MANIFEST = APP_ROOT / "python" / "model_manifest.json"
LOCAL_DIR = PACKAGE_DIR / ".local"
CUSTOM_REGISTRY = LOCAL_DIR / "custom_models.json"
LOCAL_MODELS_DIR = LOCAL_DIR / "models"
DEFAULT_CACHE = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "KalDrishti" / "models"
MODELS_DIR = Path(os.environ.get("KALDRISHTI_MODELS_DIR", DEFAULT_CACHE)).expanduser()
ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


@dataclass
class ModelSpec:
    model_id: str
    name: str
    adapter: str
    model_dir: Path
    positive_label: str | None = None
    threshold: float = 0.5
    crop_count: int = 3
    source: str = ""
    revision: str = ""
    license: str = "Unknown"
    task: str = "Whole-image AI-generation screening"
    best_for: str = ""
    limitations: list[str] = field(default_factory=list)
    expected_files: list[dict[str, Any]] = field(default_factory=list)
    built_in: bool = False


def _read_json(path: Path, fallback: Any) -> Any:
    if not path.exists():
        return fallback
    with path.open("r", encoding="utf-8") as stream:
        return json.load(stream)


def _app_specs() -> list[ModelSpec]:
    manifest = _read_json(APP_MANIFEST, {})
    models = manifest.get("models", {})
    result: list[ModelSpec] = []
    for model_id, item in models.items():
        task = str(item.get("task", ""))
        if "video" in task.lower() or model_id.startswith("video_"):
            continue
        if model_id == "image_aigi_commfor":
            adapter = "community-forensics-384"
            positive_label = None
        else:
            adapter = "hf-image-classifier"
            positive_label = {
                "image_aigi": "FAKE",
                "image_aigi_swin": "artificial",
            }.get(model_id)
        # The app's image_aigi manifest label describes an ensemble, but this
        # directory contains the dima806 ViT checkpoint alone. Keep that fact
        # clear in the evaluator's selectable model name.
        display_name = item.get("displayName", model_id)
        if model_id == "image_aigi":
            display_name = "ViT AI-vs-real (dima806)"
        result.append(
            ModelSpec(
                model_id=model_id,
                name=display_name,
                adapter=adapter,
                model_dir=MODELS_DIR / model_id,
                positive_label=positive_label,
                threshold=float(item.get("threshold", 0.5)),
                crop_count=int(item.get("crop_count", 3)),
                source=item.get("repoUrl", item.get("upstreamId", "")),
                revision=str(item.get("revision", "")),
                license=str(item.get("license", "Unknown")),
                task=task or "Whole-image AI-generation screening",
                best_for=str(item.get("bestFor", "")),
                limitations=list(item.get("limitations", [])),
                expected_files=list(item.get("files", [])),
                built_in=True,
            )
        )
    return result


def _custom_specs() -> list[ModelSpec]:
    data = _read_json(CUSTOM_REGISTRY, {"version": 1, "models": []})
    result: list[ModelSpec] = []
    for item in data.get("models", []):
        result.append(
            ModelSpec(
                model_id=item["id"],
                name=item["name"],
                adapter=item["adapter"],
                model_dir=Path(item["path"]).expanduser().resolve(),
                positive_label=item.get("positive_label"),
                threshold=float(item.get("threshold", 0.5)),
                crop_count=int(item.get("crop_count", 3)),
                source=item.get("source", "User-supplied local model"),
                revision=item.get("revision", ""),
                license=item.get("license", "Not specified"),
                task=item.get("task", "Whole-image AI-generation screening"),
                best_for=item.get("best_for", "User-supplied image model; scope not independently validated."),
                limitations=list(item.get("limitations", [])),
                built_in=False,
            )
        )
    return result


def list_models() -> list[ModelSpec]:
    specs = _app_specs() + _custom_specs()
    ids = [spec.model_id for spec in specs]
    if len(ids) != len(set(ids)):
        raise ValueError("Duplicate model IDs exist between the app manifest and custom registry.")
    return specs


def model_status(spec: ModelSpec) -> tuple[bool, str]:
    if not spec.model_dir.is_dir():
        return False, f"model folder missing: {spec.model_dir}"
    if spec.built_in:
        missing: list[str] = []
        for item in spec.expected_files:
            filename = str(item.get("filename", ""))
            if not filename:
                continue
            path = spec.model_dir / filename
            expected_size = item.get("sizeBytes")
            if not path.is_file():
                missing.append(filename)
            elif expected_size is not None and path.stat().st_size != int(expected_size):
                missing.append(f"{filename} (size mismatch)")
            else:
                expected_sha = item.get("sha256")
                if expected_sha and sha256_file(path).lower() != str(expected_sha).lower():
                    missing.append(f"{filename} (SHA-256 mismatch)")
        if missing:
            return False, "missing or incomplete files: " + ", ".join(missing)
    else:
        if spec.adapter == "smaug-isolated":
            required = ["model.safetensors", "modules.json", "tokenizer.json", "smaug_image_detect.py"]
            worker_python = PACKAGE_DIR / ".local" / "venvs" / "smaug" / "Scripts" / "python.exe"
            if not worker_python.is_file():
                return False, f"Smaug runtime is missing: {worker_python}"
        elif spec.adapter == "trufor-cmx":
            required = ["trufor.pth.tar"]
        elif spec.adapter == "diffusionprint-cmx":
            required = ["trufor_diffusionprint_tgif.pth"]
        elif spec.adapter == "iidnet-nas":
            required = ["IID_weights.pth"]
        elif spec.adapter == "psccnet-hrnet":
            required = ["HRNet.pth", "NLCDetection.pth", "DetectionHead.pth"]
        elif spec.adapter == "mvssnet-resnet50":
            required = ["mvssnet_casia.pt"]
        elif spec.adapter == "mantranet-convlstm":
            required = ["MantraNetv4.pt"]
        elif spec.adapter in ("mesonet-custom", "efficientnet-ffpp", "xception-ffpp", "sbi-efficientnet"):
            required = ["model.pth"]
        elif spec.adapter in ("clip-multimodal", "blip-itm", "vilt-itm"):
            if not ((spec.model_dir / "model.safetensors").is_file() or (spec.model_dir / "pytorch_model.bin").is_file()):
                return False, "missing weights (model.safetensors or pytorch_model.bin)"
            required = ["config.json"]
        else:
            required = ["config.json", "model.safetensors"]
        if spec.adapter == "hf-image-classifier":
            required.append("preprocessor_config.json")
        missing = [name for name in required if not (spec.model_dir / name).is_file()]
        if missing:
            return False, "missing required files: " + ", ".join(missing)
    return True, "ready"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_artifacts(spec: ModelSpec) -> dict[str, str]:
    """Verify pinned app-model artifacts; hash and record custom artifacts."""
    status, reason = model_status(spec)
    if not status:
        raise FileNotFoundError(f"Model {spec.model_id} is not ready: {reason}")
    digests: dict[str, str] = {}
    expected_by_name = {str(item.get("filename")): item for item in spec.expected_files if item.get("filename")}
    files = sorted(path for path in spec.model_dir.iterdir() if path.is_file())
    for path in files:
        digest = sha256_file(path)
        expected = expected_by_name.get(path.name, {}).get("sha256")
        if expected and digest.lower() != str(expected).lower():
            raise ValueError(f"SHA-256 mismatch for {spec.model_id}/{path.name}: expected {expected}, got {digest}")
        digests[path.name] = digest
    return digests


def register_model(
    *,
    model_id: str,
    name: str,
    path: str,
    adapter: str,
    positive_label: str | None,
    license_name: str,
    source: str,
    revision: str,
    threshold: float,
    crop_count: int = 3,
) -> None:
    if not ID_PATTERN.fullmatch(model_id):
        raise ValueError("Model ID must use 1-64 letters, numbers, dots, underscores, or hyphens, and start with a letter or number.")
    if adapter not in {
        "hf-image-classifier",
        "community-forensics-384",
        "smaug-isolated",
        "trufor-cmx",
        "diffusionprint-cmx",
        "iidnet-nas",
        "psccnet-hrnet",
    }:
        raise ValueError("Supported adapters are hf-image-classifier, community-forensics-384, smaug-isolated, trufor-cmx, diffusionprint-cmx, iidnet-nas, psccnet-hrnet.")
    if not 0.0 <= threshold <= 1.0:
        raise ValueError("Threshold must be between 0 and 1.")
    if adapter == "smaug-isolated" and crop_count not in {1, 3}:
        raise ValueError("The Smaug adapter supports one or three crops.")
    directory = Path(path).expanduser().resolve(strict=True)
    if not directory.is_dir():
        raise ValueError("Model path must be a local directory containing the model files.")
    if adapter == "hf-image-classifier" and not positive_label:
        raise ValueError("Provide --positive-label to identify the class label meaning AI-generated.")
    if adapter == "smaug-isolated":
        required = ["model.safetensors", "modules.json", "tokenizer.json", "smaug_image_detect.py"]
    else:
        required = ["config.json", "model.safetensors"]
    if adapter == "hf-image-classifier":
        required.append("preprocessor_config.json")
    missing = [filename for filename in required if not (directory / filename).is_file()]
    if missing:
        raise ValueError("The selected adapter requires: " + ", ".join(required) + ". Missing: " + ", ".join(missing))
    existing = list_models()
    if any(spec.model_id == model_id for spec in existing):
        raise ValueError(f"Model ID is already registered: {model_id}")

    LOCAL_DIR.mkdir(parents=True, exist_ok=True)
    data = _read_json(CUSTOM_REGISTRY, {"version": 1, "models": []})
    data["models"].append(
        {
            "id": model_id,
            "name": name,
            "path": str(directory),
            "adapter": adapter,
            "positive_label": positive_label,
            "threshold": threshold,
            "crop_count": crop_count,
            "license": license_name or "Not specified",
            "source": source or "User-supplied local model",
            "revision": revision,
            "task": "Whole-image AI-generation screening",
            "best_for": (
                "Smaug whole-image AI-generation screening with three crops."
                if adapter == "smaug-isolated" and crop_count == 3
                else "Faster Smaug whole-image AI-generation screening with one crop; slightly less accurate than three-crop mode."
                if adapter == "smaug-isolated"
                else "User-supplied image model; scope not independently validated."
            ),
            "limitations": (
                ["Runs in a separate local Python environment because the app runtime has older Torch and Transformers versions.", "Scores are screening signals, not calibrated authenticity probabilities.", "Does not localize manipulation or detect face swaps in otherwise-real images."]
                if adapter == "smaug-isolated"
                else ["Evaluation reflects only the supplied test folders and selected preprocessing."]
            )
        }
    )
    temporary = CUSTOM_REGISTRY.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(data, indent=2), encoding="utf-8")
    temporary.replace(CUSTOM_REGISTRY)


def install_model(
    *,
    model_id: str,
    name: str,
    source_path: str,
    adapter: str,
    positive_label: str | None,
    license_name: str,
    source: str,
    revision: str,
    threshold: float,
) -> Path:
    """Copy only safe model artifacts from an existing local folder and register them."""
    if not ID_PATTERN.fullmatch(model_id):
        raise ValueError("Model ID must use 1-64 letters, numbers, dots, underscores, or hyphens, and start with a letter or number.")
    if adapter not in {"hf-image-classifier", "community-forensics-384"}:
        raise ValueError("Supported adapters are hf-image-classifier and community-forensics-384.")
    if not 0.0 <= threshold <= 1.0:
        raise ValueError("Threshold must be between 0 and 1.")
    if adapter == "hf-image-classifier" and not positive_label:
        raise ValueError("Provide --positive-label to identify the class label meaning AI-generated.")
    if any(spec.model_id == model_id for spec in list_models()):
        raise ValueError(f"Model ID is already registered: {model_id}")

    source_dir = Path(source_path).expanduser().resolve(strict=True)
    if not source_dir.is_dir():
        raise ValueError("Source path must be a local model directory.")
    required = ["config.json", "model.safetensors"]
    if adapter == "hf-image-classifier":
        required.append("preprocessor_config.json")
    for filename in required:
        source_file = source_dir / filename
        if not source_file.is_file() or source_file.is_symlink():
            raise ValueError(f"Missing required regular model file: {filename}")

    LOCAL_MODELS_DIR.mkdir(parents=True, exist_ok=True)
    destination = LOCAL_MODELS_DIR / model_id
    staging = LOCAL_MODELS_DIR / f".{model_id}.installing"
    if destination.exists() or staging.exists():
        raise FileExistsError(f"A local model folder already exists for {model_id}; no files were changed.")
    staging.mkdir()
    try:
        for filename in required:
            shutil.copy2(source_dir / filename, staging / filename)
        staging.replace(destination)
        register_model(
            model_id=model_id,
            name=name,
            path=str(destination),
            adapter=adapter,
            positive_label=positive_label,
            license_name=license_name,
            source=source,
            revision=revision,
            threshold=threshold,
        )
    except Exception:
        if staging.exists():
            shutil.rmtree(staging)
        if destination.exists() and not any(spec.model_id == model_id for spec in list_models()):
            shutil.rmtree(destination)
        raise
    return destination
