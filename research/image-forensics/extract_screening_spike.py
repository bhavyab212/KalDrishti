"""Extract local forensic features and rescore the 45 source images and matched derivatives."""
from __future__ import annotations

import argparse
import gc
import hashlib
import json
import os
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"

import cv2
import numpy as np
import pandas as pd
from PIL import Image

from run_all_forensic_approaches import extract_comprehensive_features
from registry import list_models, model_status

ROOT = Path(__file__).resolve().parent
LEGACY = ROOT / "reports" / "custom_dataset_20261123_090753"
MODELS = (
    "haywoodsloan_swinv2", "detectra_v1", "mvss_net", "smaug_ai",
    "image_aigi", "image_aigi_commfor",
)
VIEWS = {
    "native": (None, None),
    "jpeg60": (None, 60),
    "mobile768q70": (768, 70),
    "thumb256q80": (256, 80),
}
cv2.setNumThreads(1)


def patch_features(path: Path) -> dict:
    gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if gray is None:
        raise ValueError(f"Cannot decode {path}")
    gray = gray.astype(np.float32) / 255.0
    side = 64
    h, w = gray.shape
    if min(h, w) < side:
        raise ValueError(f"Image too small for 64px native patches: {path}")
    coords = ((int(y), int(x)) for y in np.linspace(0, h-side, 5)
              for x in np.linspace(0, w-side, 5))
    patches = np.stack([gray[y:y+side, x:x+side] for y, x in coords])
    texture = np.mean(np.abs(np.diff(patches, axis=1)), axis=(1, 2))
    texture += np.mean(np.abs(np.diff(patches, axis=2)), axis=(1, 2))
    order = np.argsort(texture, kind="stable")
    win = np.outer(np.hanning(side), np.hanning(side))
    fy = np.fft.fftfreq(side)[:, None]
    fx = np.fft.rfftfreq(side)[None, :]
    rad = np.sqrt(fy*fy + fx*fx)
    bands = [(rad >= lo) & (rad < hi) for lo, hi in ((.06,.15),(.15,.25),(.25,.37),(.37,.52))]
    metrics = []
    for patch in patches:
        residual = patch - cv2.GaussianBlur(patch, (0, 0), .75)
        spectrum = np.fft.rfft2(residual * win)
        power = np.abs(spectrum)**2
        energy = np.array([np.mean(power[b]) for b in bands]) + 1e-12
        logenergy = np.log(energy)
        # Adjacent Fourier phase differences, pooled by band.
        phase = spectrum / np.maximum(np.abs(spectrum), 1e-9)
        phase_step = phase[:, 1:] * phase[:, :-1].conj()
        match = (rad[:, 1:] >= .12) & (rad[:, 1:] <= .44)
        radius = np.sum(residual*residual) + 1e-9
        block = np.mean(np.abs(residual[8:] - residual[:-8]))
        neighbor = np.mean(np.abs(residual[1:] - residual[:-1]))
        abs_res = np.abs(residual)
        metrics.append([
            np.log(np.median(abs_res) + 1e-6),
            np.log(np.percentile(abs_res, 90) + 1e-6),
            logenergy[1]-logenergy[0], logenergy[2]-logenergy[1],
            logenergy[3]-logenergy[2],
            np.abs(phase_step[match].mean()),
            np.sum(residual[1:] * residual[:-1]) / radius,
            np.sum(residual[2:] * residual[:-2]) / radius,
            np.log((block + 1e-6)/(neighbor + 1e-6)),
        ])
    values = np.asarray(metrics)
    names = ("mad", "tail", "slope_low", "slope_mid", "slope_high", "phase", "lag1", "lag2", "lag8_ratio")
    subsets = {
        "smooth": np.median(values[order[:7]], axis=0),
        "textured": np.median(values[order[-7:]], axis=0),
        "spread": np.percentile(values,75,axis=0) - np.percentile(values,25,axis=0),
    }
    subsets["contrast"] = subsets["textured"] - subsets["smooth"]
    return {f"patch_{group}_{name}": float(value)
            for group, row in subsets.items() for name, value in zip(names, row)}


def feature_stage(out: Path) -> None:
    manifest = pd.read_csv(LEGACY / "dataset_manifest.csv").sort_values("sha256")
    prior = pd.read_csv(LEGACY / "predictions.csv")
    prior = prior[prior.model_id.isin(MODELS)]
    if len(manifest) != 45 or not manifest.sha256.is_unique or not manifest.file_name.is_unique:
        raise ValueError("Expected the 45 unique source images from the original run")
    if len(prior) != len(manifest)*len(MODELS) or prior.error.notna().any():
        raise ValueError("Original predictions incomplete or contain errors")
    saved = prior.pivot(index="file_name", columns="model_id", values="raw_score")
    target = out / "paired_views"
    target.mkdir(exist_ok=True)
    records = []
    for i, row in enumerate(manifest.itertuples(index=False), 1):
        original = Path(row.full_path)
        if hashlib.sha256(original.read_bytes()).hexdigest() != row.sha256:
            raise ValueError(f"Source hash changed: {original}")
        for view, (limit, quality) in VIEWS.items():
            path = original
            if view != "native":
                path = target / f"{row.sha256[:20]}_{view}.jpg"
                with Image.open(original) as opened:
                    image = opened.convert("RGB")
                    if limit is not None:
                        image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
                    image.save(path, quality=quality, subsampling=2, optimize=False)
            with Image.open(path) as image:
                tables = getattr(image, "quantization", None)
                qmean = float(np.mean(tables[0])) if tables and 0 in tables else 0.0
                width, height = image.size
            record = {
                "source": row.sha256, "view": view, "label": int(row.ground_truth_label),
                "path": str(path), "long_side": max(width,height), "short_side": min(width,height),
                "qmean": qmean,
            }
            record.update(extract_comprehensive_features(str(path)))
            record.update(patch_features(path))
            if view == "native":
                record.update({f"score_{m}": float(saved.loc[row.file_name, m]) for m in MODELS})
            records.append(record)
        if i % 10 == 0 or i == len(manifest):
            print(f"Features: {i}/{len(manifest)} sources", flush=True)
    pd.DataFrame(records).to_csv(out / "features.csv", index=False)


def score_stage(out: Path) -> None:
    import torch
    from adapters import create_adapter
    import evaluate_custom_dataset as legacy

    specs = {spec.model_id: spec for spec in list_models()}
    features = pd.read_csv(out / "features.csv")
    score_file = out / "derivative_scores.csv"
    scores = pd.read_csv(score_file) if score_file.is_file() else features[["source","view"]].copy()
    if not scores[["source", "view"]].equals(features[["source", "view"]]):
        raise ValueError("Derivative checkpoint index no longer matches features.csv")
    stress = features.view.ne("native")
    timings = {}
    for name in MODELS:
        column = f"score_{name}"
        if column in scores and scores[column].notna().all():
            print(f"Reuse full saved scores for {name}", flush=True)
            continue
        scores[column] = features[column]
        preferred_device = "cuda" if torch.cuda.is_available() else "cpu"
        for device in dict.fromkeys([preferred_device, "cpu"]):
            model = None
            try:
                if name == "mvss_net":
                    legacy.DEVICE = device
                    legacy.activate_impl_env(legacy.MVSS_IMPL)
                    from mvssnet import get_mvss
                    model = get_mvss(backbone="resnet50", pretrained_base=False, nclass=1,
                                     sobel=True, constrain=True, n_input=3)
                    archive = legacy.MODELS_DIR / "traditional_manipulation" / "mvss_net" / "mvssnet_casia.pt"
                    model.load_state_dict(legacy.clean_state(torch.load(archive, map_location="cpu", weights_only=True)))
                    model = model.to(device).eval()
                    predict = lambda path: legacy.run_localization_inference(name, model, Path(path))
                else:
                    spec = specs[name]
                    ready, status = model_status(spec)
                    if not ready:
                        raise RuntimeError(status)
                    model = create_adapter(spec, device)
                    predict = lambda path: model.predict(path)["ai_score"]
                result = [float(predict(path)) for path in features.loc[stress, "path"]]
                if not np.isfinite(result).all():
                    raise ValueError("Nonfinite model score")
                scores.loc[stress, column] = result
                scores.to_csv(score_file, index=False)
                timings[name] = device
                print(f"{name}: {len(result)} derivatives on {device}", flush=True)
                break
            except Exception as exc:
                print(f"{name} on {device}: {type(exc).__name__}: {exc}", flush=True)
                if device == "cpu":
                    raise
            finally:
                if model is not None and name != "mvss_net":
                    model.close()
                del model
                gc.collect()
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
    (out / "score_devices.json").write_text(json.dumps(timings, indent=2), encoding="utf-8")


def embedding_stage(out: Path) -> None:
    import torch
    from transformers import CLIPImageProcessor, CLIPVisionModelWithProjection

    local = ROOT / ".local" / "models" / "context_verification" / "clip_vit_l14"
    features = pd.read_csv(out / "features.csv")
    processor = CLIPImageProcessor.from_pretrained(str(local), local_files_only=True)
    preferred_device = "cuda" if torch.cuda.is_available() else "cpu"
    for device in dict.fromkeys([preferred_device, "cpu"]):
        model = None
        try:
            dtype = torch.float16 if device == "cuda" else torch.float32
            model = CLIPVisionModelWithProjection.from_pretrained(
                str(local), local_files_only=True, use_safetensors=True, torch_dtype=dtype,
            ).to(device).eval()
            embeddings = []
            with torch.inference_mode():
                for first in range(0, len(features), 4):
                    images = []
                    for path in features.path.iloc[first:first+4]:
                        with Image.open(path) as image:
                            images.append(image.convert("RGB"))
                    pixels = processor(images=images, return_tensors="pt").pixel_values.to(device, dtype=dtype)
                    vectors = model(pixel_values=pixels).image_embeds.float()
                    embeddings.append(torch.nn.functional.normalize(vectors).cpu().numpy())
            np.savez(out / "clip_embeddings.npz", vectors=np.concatenate(embeddings),
                     source=features.source.to_numpy(dtype=str), view=features.view.to_numpy(dtype=str))
            print(f"CLIP vision embeddings: {len(features)} images on {device}", flush=True)
            return
        except Exception as exc:
            print(f"CLIP on {device}: {type(exc).__name__}: {exc}", flush=True)
            if device == "cpu":
                raise
        finally:
            del model
            if torch.cuda.is_available():
                torch.cuda.empty_cache()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=("features", "score", "embed"))
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    {"features": feature_stage, "score": score_stage, "embed": embedding_stage}[args.stage](args.output)
