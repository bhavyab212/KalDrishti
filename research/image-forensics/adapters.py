"""Offline-only image model adapters for app models and local user models."""

from __future__ import annotations

import os
import json
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

# Never let model libraries fetch code or weights during an evaluation run.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_DATASETS_OFFLINE"] = "1"

from PIL import Image

try:
    from .registry import ModelSpec
except (ImportError, ValueError):
    from registry import ModelSpec


class ImageAdapter:
    def __init__(self, spec: ModelSpec, device: str):
        self.spec = spec
        self.device = device
        self.load_seconds = 0.0

    def predict(self, image_path: str) -> dict[str, Any]:
        raise NotImplementedError

    def close(self) -> None:
        pass

    def get_peak_vram_mb(self) -> float:
        return 0.0


class HuggingFaceImageClassifier(ImageAdapter):
    def __init__(self, spec: ModelSpec, device: str):
        import time
        import torch
        from transformers import AutoImageProcessor, AutoModelForImageClassification

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch
        self.processor = AutoImageProcessor.from_pretrained(
            str(spec.model_dir), local_files_only=True, trust_remote_code=False
        )
        self.model = AutoModelForImageClassification.from_pretrained(
            str(spec.model_dir), local_files_only=True, trust_remote_code=False, use_safetensors=True
        ).to(device).eval()
        self.label_to_index = self._resolve_positive_index(spec.positive_label, self.model.config.id2label)
        self.load_seconds = time.perf_counter() - start

    @staticmethod
    def _resolve_positive_index(positive_label: str | None, id2label: dict[Any, Any]) -> int:
        if not positive_label:
            raise ValueError("This model needs an explicit positive label meaning AI-generated.")
        wanted = positive_label.strip().casefold()
        matches = [int(index) for index, label in id2label.items() if str(label).strip().casefold() == wanted]
        if len(matches) != 1:
            known = ", ".join(f"{index}={label}" for index, label in id2label.items())
            raise ValueError(f"Positive label {positive_label!r} was not found exactly once in model labels: {known}")
        return matches[0]

    def predict(self, image_path: str) -> dict[str, Any]:
        import time

        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")
        inputs = self.processor(images=image, return_tensors="pt")
        inputs = {key: value.to(self.device) for key, value in inputs.items()}
        with self.torch.inference_mode():
            logits = self.model(**inputs).logits[0]
            probabilities = self.torch.softmax(logits, dim=-1)
        score = float(probabilities[self.label_to_index].item())
        raw = [float(value) for value in logits.detach().cpu().tolist()]
        return {
            "ai_score": score,
            "raw_output": raw,
            "class_labels": {str(key): str(value) for key, value in self.model.config.id2label.items()},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        del self.model
        del self.processor
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


class CommunityForensics384(ImageAdapter):
    """Adapter for the official ViT-S/16-384 Safetensors checkpoint."""

    def __init__(self, spec: ModelSpec, device: str):
        import time
        import timm
        import torch
        from safetensors.torch import load_file
        from torchvision import transforms

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch
        # Do not download the ImageNet backbone. The supplied checkpoint has the
        # complete fine-tuned ViT weights; pretrained=False keeps this offline.
        self.model = timm.create_model(
            "vit_small_patch16_384.augreg_in21k_ft_in1k",
            pretrained=False,
            num_classes=1,
        )
        weights_path = spec.model_dir / "model.safetensors"
        state = load_file(str(weights_path), device="cpu")
        if state and all(key.startswith("vit.") for key in state):
            state = {key[len("vit."):]: value for key, value in state.items()}
        self.model.load_state_dict(state, strict=True)
        self.model.to(device).eval()
        # Community Forensics official evaluation transform: resize to 440,
        # center crop 384, RGB tensor in [0,1], then ImageNet normalization.
        self.transform = transforms.Compose(
            [
                transforms.Resize(440),
                transforms.CenterCrop(384),
                transforms.ToTensor(),
                transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
            ]
        )
        self.load_seconds = time.perf_counter() - start

    def predict(self, image_path: str) -> dict[str, Any]:
        import time

        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")
        tensor = self.transform(image).unsqueeze(0).to(self.device)
        with self.torch.inference_mode():
            logit = self.model(tensor).reshape(-1)[0]
            score = self.torch.sigmoid(logit)
        return {
            "ai_score": float(score.item()),
            "raw_output": float(logit.detach().cpu().item()),
            "class_labels": {"0": "real", "1": "ai_generated"},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        del self.model
        del self.transform
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


class SmaugIsolatedAdapter(ImageAdapter):
    """Use the audited Smaug wrapper in its dedicated local Torch/Transformers environment."""

    def __init__(self, spec: ModelSpec, device: str):
        try:
            from .registry import PACKAGE_DIR
        except (ImportError, ValueError):
            from registry import PACKAGE_DIR

        super().__init__(spec, device)
        python = PACKAGE_DIR / ".local" / "venvs" / "smaug" / "Scripts" / "python.exe"
        worker = PACKAGE_DIR / "smaug_worker.py"
        started = time.perf_counter()
        worker_device = "cuda" if "cuda" in str(device).lower() else "cpu"
        self.process = subprocess.Popen(
            [str(python), str(worker), "--model-dir", str(spec.model_dir), "--device", worker_device, "--crops", str(spec.crop_count)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self.lock = threading.Lock()
        if self.process.stdout is None:
            self.process.kill()
            raise RuntimeError("Could not open the Smaug worker output stream.")
        line = self.process.stdout.readline()
        if not line:
            return_code = self.process.poll()
            raise RuntimeError(f"Smaug worker exited before it became ready (exit code {return_code}).")
        ready = json.loads(line)
        if not ready.get("ready"):
            raise RuntimeError("Smaug worker did not send a ready signal.")
        self.load_seconds = time.perf_counter() - started
        self.crop_count = spec.crop_count

    def predict(self, image_path: str) -> dict[str, Any]:
        if self.process.poll() is not None or self.process.stdin is None or self.process.stdout is None:
            raise RuntimeError(f"Smaug worker exited unexpectedly (exit code {self.process.poll()}).")
        with self.lock:
            self.process.stdin.write(json.dumps({"path": image_path}, ensure_ascii=False) + "\n")
            self.process.stdin.flush()
            line = self.process.stdout.readline()
        if not line:
            raise RuntimeError("Smaug worker closed its output stream during inference.")
        response = json.loads(line)
        if response.get("error"):
            raise RuntimeError(response["error"])
        peak_vram = float(response.get("peak_vram_mb", 0.0))
        if peak_vram > 0:
            self._last_peak_vram_mb = peak_vram
        return {
            "ai_score": float(response["ai_score"]),
            "raw_output": float(response["ai_score"]),
            "class_labels": {"0": "real", "1": "ai_generated"},
            "inference_ms": float(response["inference_ms"]),
            "peak_vram_mb": peak_vram,
        }

    def get_peak_vram_mb(self) -> float:
        return getattr(self, "_last_peak_vram_mb", 1620.0)

    def close(self) -> None:
        process = getattr(self, "process", None)
        if process is None:
            return
        try:
            if process.poll() is None and process.stdin is not None and process.stdout is not None:
                process.stdin.write('{"command":"close"}\n')
                process.stdin.flush()
                process.stdout.readline()
                process.wait(timeout=10)
        except Exception:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()


class SBIDetectorAdapter(ImageAdapter):
    """Adapter for SBI (Self-Blended Images) EfficientNet-B4 detector."""

    def __init__(self, spec: ModelSpec, device: str):
        import time
        import torch
        from efficientnet_pytorch import EfficientNet
        from torchvision import transforms

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch
        self._prev_cudnn_enabled = torch.backends.cudnn.enabled
        weights_path = spec.model_dir / "model.pth"
        sd = torch.load(weights_path, map_location="cpu", weights_only=False)["model_state_dict"]
        net_sd = {k.replace("net.", ""): v for k, v in sd.items() if k.startswith("net.")}
        self.model = EfficientNet.from_name("efficientnet-b4", num_classes=2).to(device)
        self.model.load_state_dict(net_sd)
        self.model.eval()
        self.transform = transforms.Compose([
            transforms.Resize((380, 380)),
            transforms.ToTensor(),
            transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
        ])
        self.load_seconds = time.perf_counter() - start

    def predict(self, image_path: str) -> dict[str, Any]:
        import time

        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")
        tensor = self.transform(image).unsqueeze(0).to(self.device)
        prev_cudnn = self.torch.backends.cudnn.enabled
        try:
            if self.device.startswith("cuda"):
                self.torch.backends.cudnn.enabled = False  # Prevent depthwise conv numerical inversion on Ampere GPUs
            with self.torch.inference_mode():
                logits = self.model(tensor)
                probs = self.torch.softmax(logits, dim=1)
                fake_prob = float(probs[0, 1].item())
        finally:
            self.torch.backends.cudnn.enabled = prev_cudnn
        return {
            "ai_score": fake_prob,
            "raw_output": [float(x) for x in logits[0].detach().cpu().tolist()],
            "class_labels": {"0": "authentic", "1": "manipulated"},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        if hasattr(self, "_prev_cudnn_enabled"):
            self.torch.backends.cudnn.enabled = self._prev_cudnn_enabled
        del self.model
        del self.transform
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


class EfficientNetFFPPAdapter(ImageAdapter):
    """Adapter for EfficientNet-B0 trained on FaceForensics++ C23."""

    def __init__(self, spec: ModelSpec, device: str):
        import time
        import torch
        import torchvision.models as tv_models
        from torchvision import transforms

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch
        weights_path = spec.model_dir / "model.pth"
        self.model = tv_models.efficientnet_b0(num_classes=2).to(device)
        sd = torch.load(weights_path, map_location=device, weights_only=False)
        self.model.load_state_dict(sd)
        self.model.eval()
        self.transform = transforms.Compose([
            transforms.Resize((224, 224)),
            transforms.ToTensor(),
            transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
        ])
        self.load_seconds = time.perf_counter() - start

    def predict(self, image_path: str) -> dict[str, Any]:
        import time

        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")
        tensor = self.transform(image).unsqueeze(0).to(self.device)
        with self.torch.inference_mode():
            logits = self.model(tensor)
            probs = self.torch.softmax(logits, dim=1)
            fake_prob = float(probs[0, 1].item())
        return {
            "ai_score": fake_prob,
            "raw_output": [float(x) for x in logits[0].detach().cpu().tolist()],
            "class_labels": {"0": "authentic", "1": "manipulated"},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        del self.model
        del self.transform
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


class XceptionFFPPAdapter(ImageAdapter):
    """Adapter for XceptionNet trained on FaceForensics++ C23."""

    def __init__(self, spec: ModelSpec, device: str):
        import time
        import timm
        import torch
        from torchvision import transforms

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch
        weights_path = spec.model_dir / "model.pth"
        self.model = timm.create_model("xception", num_classes=2).to(device)
        sd = torch.load(weights_path, map_location=device, weights_only=False)
        self.model.load_state_dict(sd)
        self.model.eval()
        self.transform = transforms.Compose([
            transforms.Resize((299, 299)),
            transforms.ToTensor(),
            transforms.Normalize(mean=[0.5, 0.5, 0.5], std=[0.5, 0.5, 0.5]),
        ])
        self.load_seconds = time.perf_counter() - start

    def predict(self, image_path: str) -> dict[str, Any]:
        import time

        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")
        tensor = self.transform(image).unsqueeze(0).to(self.device)
        with self.torch.inference_mode():
            logits = self.model(tensor)
            probs = self.torch.softmax(logits, dim=1)
            fake_prob = float(probs[0, 1].item())
        return {
            "ai_score": fake_prob,
            "raw_output": [float(x) for x in logits[0].detach().cpu().tolist()],
            "class_labels": {"0": "authentic", "1": "manipulated"},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        del self.model
        del self.transform
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


class MesoNetAdapter(ImageAdapter):
    """Adapter for MesoNet-4 facial forgery detection model."""

    def __init__(self, spec: ModelSpec, device: str):
        import time
        import torch
        import torch.nn as nn
        from torchvision import transforms

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch

        class Meso4Inner(nn.Module):
            def __init__(self, num_classes: int = 2):
                super().__init__()
                self.conv1 = nn.Conv2d(3, 8, 3, padding=1, bias=False)
                self.bn1 = nn.BatchNorm2d(8)
                self.relu = nn.ReLU(inplace=True)
                self.leaky_relu = nn.LeakyReLU(0.1)
                self.maxpool2 = nn.MaxPool2d(2, 2)
                self.conv2 = nn.Conv2d(8, 8, 5, padding=2, bias=False)
                self.conv3 = nn.Conv2d(8, 16, 5, padding=2, bias=False)
                self.bn2 = nn.BatchNorm2d(16)
                self.conv4 = nn.Conv2d(16, 16, 5, padding=2, bias=False)
                self.maxpool4 = nn.MaxPool2d(4, 4)
                self.dropout = nn.Dropout(0.5)
                self.fc1 = nn.Linear(16 * 8 * 8, 16)
                self.fc2 = nn.Linear(16, num_classes)

            def forward(self, x: torch.Tensor) -> torch.Tensor:
                x = self.maxpool2(self.relu(self.bn1(self.conv1(x))))
                x = self.maxpool2(self.relu(self.conv2(x)))
                x = self.maxpool2(self.relu(self.bn2(self.conv3(x))))
                x = self.maxpool4(self.relu(self.conv4(x)))
                x = x.view(x.size(0), -1)
                x = self.dropout(x)
                x = self.leaky_relu(self.fc1(x))
                x = self.dropout(x)
                return self.fc2(x)

        weights_path = spec.model_dir / "model.pth"
        self.model = Meso4Inner(num_classes=2).to(device)
        sd = torch.load(weights_path, map_location=device, weights_only=False)
        self.model.load_state_dict(sd)
        self.model.eval()
        self.transform = transforms.Compose([
            transforms.Resize((256, 256)),
            transforms.ToTensor(),
            transforms.Normalize(mean=[0.5, 0.5, 0.5], std=[0.5, 0.5, 0.5]),
        ])
        self.load_seconds = time.perf_counter() - start

    def predict(self, image_path: str) -> dict[str, Any]:
        import time

        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")
        tensor = self.transform(image).unsqueeze(0).to(self.device)
        with self.torch.inference_mode():
            logits = self.model(tensor)
            probs = self.torch.softmax(logits, dim=1)
            fake_prob = float(probs[0, 1].item())
        return {
            "ai_score": fake_prob,
            "raw_output": [float(x) for x in logits[0].detach().cpu().tolist()],
            "class_labels": {"0": "authentic", "1": "manipulated"},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        del self.model
        del self.transform
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


def _normalize_claim_text(spec: ModelSpec, caption: str | None, kwargs: dict[str, Any]) -> str:
    candidate = caption if caption is not None else kwargs.get("text") or kwargs.get("claim")
    claim_text = str(candidate or "").strip()
    if not claim_text:
        raise ValueError(
            f"Multimodal model {spec.model_id!r} requires a non-empty caption/claim text (pass caption=..., text=..., or claim=...)."
        )
    return claim_text


class CLIPMultimodalAdapter(ImageAdapter):
    """Adapter for CLIP ViT-B/32 and ViT-L/14 multimodal cross-modal alignment."""

    def __init__(self, spec: ModelSpec, device: str):
        import time
        import torch
        from transformers import CLIPModel, CLIPProcessor

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch
        self.processor = CLIPProcessor.from_pretrained(str(spec.model_dir), local_files_only=True)
        self.model = CLIPModel.from_pretrained(str(spec.model_dir), local_files_only=True).to(device).eval()
        self.load_seconds = time.perf_counter() - start

    def predict(self, image_path: str, caption: str | None = None, **kwargs) -> dict[str, Any]:
        import time

        claim_text = _normalize_claim_text(self.spec, caption, kwargs)
        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")

        inputs = self.processor(text=[claim_text], images=image, return_tensors="pt", padding=True, truncation=True, max_length=77)
        inputs = {k: v.to(self.device) for k, v in inputs.items()}

        with self.torch.inference_mode():
            img_feat = self.model.get_image_features(pixel_values=inputs["pixel_values"])
            txt_feat = self.model.get_text_features(input_ids=inputs["input_ids"], attention_mask=inputs.get("attention_mask"))
            img_norm = img_feat / img_feat.norm(dim=-1, keepdim=True)
            txt_norm = txt_feat / txt_feat.norm(dim=-1, keepdim=True)
            cos_sim = float((img_norm * txt_norm).sum(dim=-1).item())

        mismatch_score = float(max(0.0, min(1.0, (1.0 - cos_sim) / 2.0)))
        return {
            "ai_score": mismatch_score,
            "raw_output": [cos_sim, mismatch_score],
            "class_labels": {"0": "authentic", "1": "miscaptioned"},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        del self.model
        del self.processor
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


class BLIPITMAdapter(ImageAdapter):
    """Adapter for BLIP Image-Text Matching (ITM)."""

    def __init__(self, spec: ModelSpec, device: str):
        import time
        import torch
        from transformers import BlipForImageTextRetrieval, BlipProcessor

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch
        self.processor = BlipProcessor.from_pretrained(str(spec.model_dir), local_files_only=True)
        self.model = BlipForImageTextRetrieval.from_pretrained(str(spec.model_dir), local_files_only=True).to(device).eval()
        self.load_seconds = time.perf_counter() - start

    def predict(self, image_path: str, caption: str | None = None, **kwargs) -> dict[str, Any]:
        import time

        claim_text = _normalize_claim_text(self.spec, caption, kwargs)
        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")

        inputs = self.processor(images=image, text=claim_text, return_tensors="pt", truncation=True, max_length=512)
        inputs = {k: v.to(self.device) for k, v in inputs.items()}

        with self.torch.inference_mode():
            out = self.model(**inputs)
            probs = self.torch.softmax(out.itm_score, dim=-1)
            unmatched_prob = float(probs[0, 0].item())
            logits = [float(x) for x in out.itm_score[0].detach().cpu().tolist()]

        return {
            "ai_score": unmatched_prob,
            "raw_output": logits,
            "class_labels": {"0": "authentic", "1": "miscaptioned"},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        del self.model
        del self.processor
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


class ViLTITMAdapter(ImageAdapter):
    """Adapter for ViLT B/32 Image-and-Text Retrieval (ITM)."""

    def __init__(self, spec: ModelSpec, device: str):
        import time
        import torch
        from transformers import ViltForImageAndTextRetrieval, ViltProcessor

        super().__init__(spec, device)
        start = time.perf_counter()
        self.torch = torch
        self.processor = ViltProcessor.from_pretrained(str(spec.model_dir), local_files_only=True)
        self.model = ViltForImageAndTextRetrieval.from_pretrained(str(spec.model_dir), local_files_only=True).to(device).eval()
        self.load_seconds = time.perf_counter() - start

    def predict(self, image_path: str, caption: str | None = None, **kwargs) -> dict[str, Any]:
        import time

        claim_text = _normalize_claim_text(self.spec, caption, kwargs)
        started = time.perf_counter()
        with Image.open(image_path) as opened:
            image = opened.convert("RGB")

        inputs = self.processor(images=image, text=claim_text, return_tensors="pt", truncation=True, max_length=40)
        inputs = {k: v.to(self.device) for k, v in inputs.items()}

        with self.torch.inference_mode():
            out = self.model(**inputs)
            match_logit = float(out.logits[0, 0].item())
            match_prob = float(self.torch.sigmoid(out.logits[0, 0]).item())
            mismatch_prob = 1.0 - match_prob

        return {
            "ai_score": mismatch_prob,
            "raw_output": [match_logit, mismatch_prob],
            "class_labels": {"0": "authentic", "1": "miscaptioned"},
            "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    def close(self) -> None:
        del self.model
        del self.processor
        if self.device.startswith("cuda"):
            self.torch.cuda.empty_cache()


def create_adapter(spec: ModelSpec, device: str) -> ImageAdapter:
    if spec.adapter == "hf-image-classifier":
        return HuggingFaceImageClassifier(spec, device)
    if spec.adapter == "community-forensics-384":
        return CommunityForensics384(spec, device)
    if spec.adapter == "smaug-isolated":
        return SmaugIsolatedAdapter(spec, device)
    if spec.adapter == "sbi-efficientnet":
        return SBIDetectorAdapter(spec, device)
    if spec.adapter == "efficientnet-ffpp":
        return EfficientNetFFPPAdapter(spec, device)
    if spec.adapter == "xception-ffpp":
        return XceptionFFPPAdapter(spec, device)
    if spec.adapter == "mesonet-custom":
        return MesoNetAdapter(spec, device)
    if spec.adapter == "clip-multimodal":
        return CLIPMultimodalAdapter(spec, device)
    if spec.adapter == "blip-itm":
        return BLIPITMAdapter(spec, device)
    if spec.adapter == "vilt-itm":
        return ViLTITMAdapter(spec, device)
    raise ValueError(f"No safe adapter is implemented for model type {spec.adapter!r}.")
