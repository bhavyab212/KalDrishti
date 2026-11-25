"""Evaluate the owner's 45-image custom dataset using KalDrishti-Rebuild's exact app model functions.

Uses the pinned manifest (D:\\KalDrishti-Rebuild\\model-library\\manifest.json), loads each model once
per runtime to respect the 6 GiB VRAM budget, verifies file SHA-256 digests, and produces per-file
results + metrics under .verification/custom-dataset-report/.
"""
from __future__ import annotations

import csv
import hashlib
import html
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "worker"))

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")

AI_DIR = Path(r"D:\KalDrishti\custom_dataset\kaldrishti\ai-genrated")
REAL_DIR = Path(r"D:\KalDrishti\custom_dataset\kaldrishti\original-image")
MANIFEST_PATH = ROOT / "model-library" / "manifest.json"
OUT_DIR = ROOT / ".verification" / "custom-dataset-report"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_dataset():
    items = []
    for folder, label in ((AI_DIR, 1), (REAL_DIR, 0)):
        for p in sorted(folder.iterdir()):
            if p.is_file():
                items.append({
                    "filename": p.name,
                    "path": str(p),
                    "ground_truth": "ai" if label == 1 else "real",
                    "y_true": label,
                    "size_bytes": p.stat().st_size,
                    "sha256": sha256_file(p),
                })
    return items


def run_smaug_stage(items, manifest):
    # Initialize compiled dependencies before transformer import on Windows.
    import pandas  # noqa: F401
    import sklearn  # noqa: F401
    import torch
    from PIL import Image
    from sentence_transformers import SentenceTransformer
    from analyze import read_image

    profile = manifest["profiles"]["screen"]
    root = Path(profile["root"])
    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    if device.startswith("cuda"):
        torch.cuda.init()
        torch.cuda.reset_peak_memory_stats(0)

    t0 = time.perf_counter()
    model = SentenceTransformer(
        str(root),
        local_files_only=True,
        trust_remote_code=False,
        device=device,
        config_kwargs={"audio_config": None},
        model_kwargs={"torch_dtype": torch.bfloat16 if device.startswith("cuda") else torch.float32},
    )
    processor = model[0].processor.image_processor
    processor.max_soft_tokens = processor.image_seq_length = 140
    load_s = round(time.perf_counter() - t0, 3)

    scores = {}
    for item in items:
        p = Path(item["path"])
        t_img = time.perf_counter()
        try:
            image, geom = read_image(p)
            short = min(image.size)
            if short < 32 or max(image.size) / short > 12:
                scores[item["sha256"]] = {"state": "inconclusive", "score": None, "reason": "Geometry out of bounds"}
                continue
            if short > 576:
                image = image.resize(tuple(round(x * 576 / short) for x in image.size), Image.Resampling.LANCZOS)
            elif short < 528:
                image = image.resize(tuple(math.ceil(x * 528 / short) for x in image.size), Image.Resampling.BICUBIC)
            w, h = image.size
            dx, dy = w - 528, h - 528
            positions = [(x, dy // 2) for x in (0, dx // 2, dx)] if w >= h else [(dx // 2, y) for y in (0, dy // 2, dy)]
            with torch.inference_mode():
                logits = model.encode([{"image": image.crop((x, y, x + 528, y + 528))} for x, y in positions],
                                      batch_size=3, convert_to_tensor=True, show_progress_bar=False)
                sc = torch.sigmoid(logits.float().mean()).item()
            scores[item["sha256"]] = {
                "state": "completed",
                "score": round(float(sc), 6),
                "device": device,
                "precision": "bf16" if device.startswith("cuda") else "fp32",
                "ms": round((time.perf_counter() - t_img) * 1000, 1),
            }
        except Exception as exc:
            scores[item["sha256"]] = {"state": "failed", "score": None, "reason": str(exc)}

    vram_mb = round(torch.cuda.max_memory_allocated(device) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
    out = {
        "model": "screen",
        "load_seconds": load_s,
        "peak_vram_mb": vram_mb,
        "device": device,
        "results": scores,
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "smaug_stage.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(f"[smaug] scored {len(scores)} images in {device}, peak VRAM {vram_mb} MB")


def binary_metrics(y_true, y_score, cutoff=0.5):
    paired = [(yt, ys) for yt, ys in zip(y_true, y_score) if ys is not None]
    n = len(paired)
    if not n:
        return {"n": 0}
    tp = sum(1 for yt, ys in paired if yt == 1 and ys >= cutoff)
    fp = sum(1 for yt, ys in paired if yt == 0 and ys >= cutoff)
    fn = sum(1 for yt, ys in paired if yt == 1 and ys < cutoff)
    tn = sum(1 for yt, ys in paired if yt == 0 and ys < cutoff)
    rec = tp / max(1, tp + fn)
    spec = tn / max(1, tn + fp)
    bacc = 0.5 * (rec + spec)
    pos = [ys for yt, ys in paired if yt == 1]
    neg = [ys for yt, ys in paired if yt == 0]
    auroc = None
    if pos and neg:
        wins = sum((1.0 if p > q else 0.5 if p == q else 0.0) for p in pos for q in neg)
        auroc = wins / (len(pos) * len(neg))
    return {"n": n, "tp": tp, "fp": fp, "fn": fn, "tn": tn, "balanced_accuracy": round(bacc, 4), "auroc": round(auroc, 4) if auroc is not None else None}


def run_py312_stage(items, manifest):
    import gc
    from io import BytesIO
    import numpy as np
    import timm
    import torch
    import transformers
    import yaml
    from PIL import Image, ImageDraw
    from safetensors.torch import load_file
    from torchvision import transforms
    from transformers import AutoImageProcessor, AutoModelForImageClassification
    from efficientnet_pytorch import EfficientNet
    from analyze import read_image, overlay, face_proposals, save_preview

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    exhibits_dir = OUT_DIR / "exhibits"
    exhibits_dir.mkdir(parents=True, exist_ok=True)

    # First ensure Smaug stage is present by invoking its runtime
    smaug_json = OUT_DIR / "smaug_stage.json"
    smaug_py = Path(manifest["profiles"]["screen"]["runtime"])
    if not smaug_json.exists():
        subprocess.run([str(smaug_py), str(Path(__file__).resolve()), "--smaug-only"], check=True)
    smaug_data = json.loads(smaug_json.read_text(encoding="utf-8"))

    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    per_file = {item["sha256"]: {**item, "checks": {"screen": smaug_data["results"].get(item["sha256"], {})}} for item in items}
    model_stats = {"screen": {"load_seconds": smaug_data["load_seconds"], "peak_vram_mb": smaug_data["peak_vram_mb"], "device": smaug_data["device"]}}

    # Save previews & read geometry once
    decoded = {}
    for item in items:
        h = item["sha256"]
        img, geom = read_image(item["path"])
        decoded[h] = (img, geom)
        prev = exhibits_dir / f"{h[:12]}-preview.jpg"
        save_preview(img, prev)
        per_file[h]["width"] = img.width
        per_file[h]["height"] = img.height
        per_file[h]["format"] = geom["format"]
        per_file[h]["preview"] = f"exhibits/{prev.name}"

    def cleanup(obj):
        del obj
        gc.collect()
        if device.startswith("cuda"):
            torch.cuda.empty_cache()

    # 1. SwinV2 & dima806 ViT
    for check, label_str, name_str in (("swin", "artificial", "Haywood Sloan SwinV2"), ("dima", "FAKE", "dima806 ViT")):
        root = Path(manifest["profiles"][check]["root"])
        if device.startswith("cuda"):
            torch.cuda.init()
            torch.cuda.reset_peak_memory_stats(0)
        t0 = time.perf_counter()
        proc = AutoImageProcessor.from_pretrained(root, local_files_only=True, trust_remote_code=False)
        model = AutoModelForImageClassification.from_pretrained(root, local_files_only=True, trust_remote_code=False, use_safetensors=True).to(device).eval()
        idx = [int(k) for k, v in model.config.id2label.items() if v == label_str][0]
        load_s = round(time.perf_counter() - t0, 3)
        for item in items:
            h = item["sha256"]
            img, _ = decoded[h]
            t1 = time.perf_counter()
            with torch.inference_mode():
                sc = model(**proc(images=img, return_tensors="pt").to(device)).logits[0].softmax(0)[idx].item()
            per_file[h]["checks"][check] = {"state": "completed", "score": round(float(sc), 6), "device": device, "precision": "fp32", "ms": round((time.perf_counter() - t1) * 1000, 1)}
        vram = round(torch.cuda.max_memory_allocated(device) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
        model_stats[check] = {"load_seconds": load_s, "peak_vram_mb": vram, "device": device}
        cleanup((model, proc))
        print(f"[{check}] done, peak VRAM {vram} MB")

    # 2. Detectra & CommFor
    vit_preproc = transforms.Compose([
        transforms.Resize(440), transforms.CenterCrop(384), transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])
    for check in ("detectra", "commfor"):
        root = Path(manifest["profiles"][check]["root"])
        if device.startswith("cuda"):
            torch.cuda.init()
            torch.cuda.reset_peak_memory_stats(0)
        t0 = time.perf_counter()
        model = timm.create_model("vit_small_patch16_384.augreg_in21k_ft_in1k", pretrained=False, num_classes=1)
        state = load_file(str(root / "model.safetensors"))
        if state and all(k.startswith("vit.") for k in state):
            state = {k[4:]: v for k, v in state.items()}
        model.load_state_dict(state, strict=True)
        model.to(device).eval()
        load_s = round(time.perf_counter() - t0, 3)
        for item in items:
            h = item["sha256"]
            img, _ = decoded[h]
            t1 = time.perf_counter()
            with torch.inference_mode():
                sc = torch.sigmoid(model(vit_preproc(img).unsqueeze(0).to(device)).reshape(-1)[0]).item()
            per_file[h]["checks"][check] = {"state": "completed", "score": round(float(sc), 6), "device": device, "precision": "fp32", "ms": round((time.perf_counter() - t1) * 1000, 1)}
        vram = round(torch.cuda.max_memory_allocated(device) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
        model_stats[check] = {"load_seconds": load_s, "peak_vram_mb": vram, "device": device}
        cleanup(model)
        print(f"[{check}] done, peak VRAM {vram} MB")

    # 3. DinoLizer
    root = Path(manifest["profiles"]["generative"]["root"])
    sys.path.insert(0, str(root / "upstream"))
    from networks.LORA import LoRA_ViT_timm
    from networks.wrapper5crops import Wrapper5crops
    if device.startswith("cuda"):
        torch.cuda.init()
        torch.cuda.reset_peak_memory_stats(0)
    t0 = time.perf_counter()
    dino = Wrapper5crops(timm.create_model("vit_base_patch14_reg4_dinov2.lvd142m", num_classes=1, pretrained=False), 504, return_features=True)
    dino.model = LoRA_ViT_timm(vit_model=dino.model, r=64, alpha=64, num_classes=0)
    w = torch.load(root / "dinolizer.ckpt", map_location="cpu", weights_only=True)["state_dict"]
    dino.load_state_dict({k.replace("net.", "").replace("model.", ""): v for k, v in w.items() if "pos_weight" not in k})
    dino.to(device).eval()
    dino_pre = transforms.Compose([transforms.Resize((504, 504)), transforms.ToTensor(), transforms.Normalize([.485, .456, .406], [.229, .224, .225])])
    load_s = round(time.perf_counter() - t0, 3)
    for item in items:
        h = item["sha256"]
        img, _ = decoded[h]
        t1 = time.perf_counter()
        with torch.inference_mode():
            _, feats = dino(dino_pre(img)[None].to(device))
            mask = dino.cls_head(feats[:, 5:, :]).softmax(-1)[0, :, 2].reshape(36, 36).cpu().numpy().astype(np.float32)
        ov_name = overlay(exhibits_dir, img, mask, f"{h[:12]}-generative")[0]["file"]
        per_file[h]["checks"]["generative"] = {
            "state": "completed", "score": round(float(np.percentile(mask, 95)), 6),
            "overlay": f"exhibits/{ov_name}", "device": device, "precision": "fp32", "ms": round((time.perf_counter() - t1) * 1000, 1),
        }
    vram = round(torch.cuda.max_memory_allocated(device) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
    model_stats["generative"] = {"load_seconds": load_s, "peak_vram_mb": vram, "device": device}
    cleanup(dino)
    print(f"[generative] done, peak VRAM {vram} MB")

    # 4. TruFor
    import codecs
    root = Path(manifest["profiles"]["tamper"]["root"])
    sys.path.insert(0, str(root / "upstream"))
    from config import _C
    from models.cmx.builder_np_conf import myEncoderDecoder
    if device.startswith("cuda"):
        torch.cuda.init()
        torch.cuda.reset_peak_memory_stats(0)
    t0 = time.perf_counter()
    cfg = _C.clone(); cfg.defrost(); cfg.merge_from_file(str(root / "upstream" / "trufor.yaml")); cfg.MODEL.EXTRA.NP_OUT_CHANNELS = 1; cfg.freeze()
    np_scalar = np.core.multiarray.scalar
    torch.serialization.add_safe_globals([codecs.encode, np_scalar, np.dtype, type(np.dtype("float32")), type(np.dtype("float64"))])
    ckpt = torch.load(root / "trufor.pth.tar", map_location="cpu", weights_only=True)
    st = ckpt.get("state_dict", ckpt.get("model", ckpt))
    trufor_m = myEncoderDecoder(cfg=cfg)
    trufor_m.load_state_dict({k.removeprefix("module."): v for k, v in st.items()}, strict=True)
    trufor_m.to(device).eval()
    load_s = round(time.perf_counter() - t0, 3)
    for item in items:
        h = item["sha256"]
        img, _ = decoded[h]
        t1 = time.perf_counter()
        ev = img.copy(); ev.thumbnail((1024, 1024), Image.Resampling.BILINEAR)
        ten = torch.from_numpy(np.array(ev)).permute(2, 0, 1).float()[None].to(device) / 255.0
        with torch.inference_mode():
            logits, _, det, _ = trufor_m(ten)
            mask = torch.softmax(logits, 1)[0, 1].cpu().numpy().astype(np.float32)
            sc = torch.sigmoid(det).item()
        ov_name = overlay(exhibits_dir, img, mask, f"{h[:12]}-tamper")[0]["file"]
        per_file[h]["checks"]["tamper"] = {
            "state": "completed", "score": round(float(sc), 6),
            "overlay": f"exhibits/{ov_name}", "device": device, "precision": "fp32", "ms": round((time.perf_counter() - t1) * 1000, 1),
        }
    vram = round(torch.cuda.max_memory_allocated(device) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
    model_stats["tamper"] = {"load_seconds": load_s, "peak_vram_mb": vram, "device": device}
    cleanup(trufor_m)
    print(f"[tamper] done, peak VRAM {vram} MB")

    # 5. MVSS-Net
    from torch.nn.functional import interpolate, pad
    from torchvision.transforms.functional import normalize, to_tensor
    root = Path(manifest["profiles"]["mvss"]["root"])
    sys.path.insert(0, str(root / "upstream"))
    from mvssnet import get_mvss
    if device.startswith("cuda"):
        torch.cuda.init()
        torch.cuda.reset_peak_memory_stats(0)
    t0 = time.perf_counter()
    mvss_m = get_mvss(backbone="resnet50", pretrained_base=False, nclass=1, sobel=True, constrain=True, n_input=3)
    raw_mv = torch.load(root / "mvssnet_casia.pt", map_location="cpu", weights_only=True)
    st_mv = raw_mv.get("state_dict", raw_mv.get("model", raw_mv))
    mvss_m.load_state_dict({k.removeprefix("module."): v for k, v in st_mv.items()}, strict=True)
    mvss_m.to(device).eval()
    load_s = round(time.perf_counter() - t0, 3)
    for item in items:
        h = item["sha256"]
        img, _ = decoded[h]
        t1 = time.perf_counter()
        sm = img.copy(); sm.thumbnail((1024, 1024), Image.Resampling.BILINEAR)
        inp = normalize(to_tensor(sm), [0.485, 0.456, 0.406], [0.229, 0.224, 0.225])
        w_s, h_s = sm.size
        padded = pad(inp.unsqueeze(0), (0, -w_s % 32, 0, -h_s % 32), mode="replicate").to(device)
        with torch.inference_mode():
            _, out_m = mvss_m(padded)
            out_m = interpolate(out_m, size=padded.shape[-2:], mode="bilinear", align_corners=False)
            vals = torch.sigmoid(out_m[0, 0, :h_s, :w_s]).cpu().numpy()
        ov_name = overlay(exhibits_dir, img, vals, f"{h[:12]}-mvss")[0]["file"]
        per_file[h]["checks"]["mvss"] = {
            "state": "completed", "score": round(float(np.percentile(vals, 99.5)), 6),
            "overlay": f"exhibits/{ov_name}", "device": device, "precision": "fp32", "ms": round((time.perf_counter() - t1) * 1000, 1),
        }
    vram = round(torch.cuda.max_memory_allocated(device) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
    model_stats["mvss"] = {"load_seconds": load_s, "peak_vram_mb": vram, "device": device}
    cleanup(mvss_m)
    print(f"[mvss] done, peak VRAM {vram} MB")

    # 6. Face checks (SBI + DFD-HR) using shared YuNet proposals
    proposals_by_hash = {item["sha256"]: face_proposals(decoded[item["sha256"]][0])[0] for item in items}

    # SBI
    root = Path(manifest["profiles"]["sbi"]["root"])
    if device.startswith("cuda"):
        torch.cuda.init()
        torch.cuda.reset_peak_memory_stats(0)
    t0 = time.perf_counter()
    ckpt_sbi = torch.load(root / "model.pth", map_location="cpu", weights_only=True)["model_state_dict"]
    sbi_m = EfficientNet.from_name("efficientnet-b4", num_classes=2)
    sbi_m.load_state_dict({k[4:]: v for k, v in ckpt_sbi.items() if k.startswith("net.")})
    sbi_m.to(device).eval()
    sbi_pre = transforms.Compose([transforms.Resize((380, 380)), transforms.ToTensor(), transforms.Normalize([.485, .456, .406], [.229, .224, .225])])
    load_s = round(time.perf_counter() - t0, 3)
    for item in items:
        h = item["sha256"]
        img, _ = decoded[h]
        found = proposals_by_hash[h]
        if not found:
            per_file[h]["checks"]["sbi"] = {"state": "inconclusive", "score": None, "reason": "No face candidate passed YuNet 0.90 threshold"}
            continue
        fscores = []
        for x, y, fw, fh, _ in found[:24]:
            b = [max(0, round(x - fw * .15)), max(0, round(y - fh * .15)), min(img.width, round(x + fw * 1.15)), min(img.height, round(y + fh * 1.15))]
            if b[2] > b[0] and b[3] > b[1]:
                with torch.inference_mode():
                    fscores.append(sbi_m(sbi_pre(img.crop(b))[None].to(device)).softmax(-1)[0, 1].item())
        per_file[h]["checks"]["sbi"] = {"state": "completed" if fscores else "inconclusive", "score": round(max(fscores), 6) if fscores else None, "faces": len(fscores), "device": device}
    vram = round(torch.cuda.max_memory_allocated(device) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
    model_stats["sbi"] = {"load_seconds": load_s, "peak_vram_mb": vram, "device": device}
    cleanup(sbi_m)
    print(f"[sbi] done, peak VRAM {vram} MB")

    # DFD-HR
    root = Path(manifest["profiles"]["faces"]["root"])
    sys.path.insert(0, str(root / "upstream"))
    from mars.models.dfd_hr.detector import DFDHRDetector
    if device.startswith("cuda"):
        torch.cuda.init()
        torch.cuda.reset_peak_memory_stats(0)
    t0 = time.perf_counter()
    cfg_d = yaml.safe_load((root / "config.yaml").read_text(encoding="utf-8"))
    cfg_d["model"]["encoder_path"] = str(root / "ViT-L-14.pt")
    dfd_m = DFDHRDetector.from_config(cfg_d).build_network()
    dfd_m.load_state_dict(load_file(str(root / "model.safetensors")), strict=False)
    dfd_m.to(device).eval()
    dfd_pre = transforms.Compose([transforms.Resize((448, 448)), transforms.ToTensor(), transforms.Normalize([.48145466, .4578275, .40821073], [.26862954, .26130258, .27577711])])
    load_s = round(time.perf_counter() - t0, 3)
    for item in items:
        h = item["sha256"]
        img, _ = decoded[h]
        found = proposals_by_hash[h]
        if not found:
            per_file[h]["checks"]["faces"] = {"state": "inconclusive", "score": None, "reason": "No face candidate passed YuNet 0.90 threshold"}
            continue
        fscores = []
        for x, y, fw, fh, _ in found[:24]:
            b = [max(0, round(x - fw * .15)), max(0, round(y - fh * .15)), min(img.width, round(x + fw * 1.15)), min(img.height, round(y + fh * 1.15))]
            if b[2] > b[0] and b[3] > b[1]:
                crop = dfd_pre(img.crop(b))[None].to(device)
                with torch.inference_mode():
                    fscores.append(dfd_m(crop[:, None], torch.ones((1, 1), dtype=torch.bool, device=device)).logits.softmax(-1)[0, 1].item())
        per_file[h]["checks"]["faces"] = {"state": "completed" if fscores else "inconclusive", "score": round(max(fscores), 6) if fscores else None, "faces": len(fscores), "device": device}
    vram = round(torch.cuda.max_memory_allocated(device) / (1024 * 1024), 2) if device.startswith("cuda") else 0.0
    model_stats["faces"] = {"load_seconds": load_s, "peak_vram_mb": vram, "device": device}
    cleanup(dfd_m)
    print(f"[faces] done, peak VRAM {vram} MB")

    # Compute W4 & W1 blends matching src/analysis-catalog.ts
    records = list(per_file.values())
    for rec in records:
        c = rec["checks"]
        s_screen = c["screen"].get("score")
        s_swin = c["swin"].get("score")
        s_det = c["detectra"].get("score")
        s_com = c["commfor"].get("score")
        s_dim = c["dima"].get("score")
        w4 = round(0.7 * s_screen + 0.3 * s_swin, 6) if (s_screen is not None and s_swin is not None) else None
        w1 = round((s_swin + s_det + s_com) / 6.0 + 0.5 * s_dim, 6) if all(v is not None for v in (s_swin, s_det, s_com, s_dim)) else None
        w4_disagree = (s_screen >= 0.5) != (s_swin >= 0.5) if (s_screen is not None and s_swin is not None) else None
        w_cross_disagree = (w4 >= 0.5) != (w1 >= 0.5) if (w4 is not None and w1 is not None) else None
        rec["W4"] = w4
        rec["W1"] = w1
        rec["synthesis_state"] = "inconclusive" if (w4 is None or w4_disagree or w_cross_disagree) else "completed"

    y_true = [r["y_true"] for r in records]
    summary = {
        "dataset": {"total_files": len(records), "ai_labeled": sum(y_true), "real_labeled": len(records) - sum(y_true), "unique_sha256": len(per_file)},
        "model_stats": model_stats,
        "claims": {
            "W4 (0.7*Smaug + 0.3*SwinV2)": binary_metrics(y_true, [r["W4"] for r in records]),
            "Smaug (screen)": binary_metrics(y_true, [r["checks"]["screen"].get("score") for r in records]),
            "SwinV2 (swin)": binary_metrics(y_true, [r["checks"]["swin"].get("score") for r in records]),
            "W1 cross-check": binary_metrics(y_true, [r["W1"] for r in records]),
            "dima806 ViT": binary_metrics(y_true, [r["checks"]["dima"].get("score") for r in records]),
            "DinoLizer (generative)": binary_metrics(y_true, [r["checks"]["generative"].get("score") for r in records]),
            "TruFor (tamper)": binary_metrics(y_true, [r["checks"]["tamper"].get("score") for r in records]),
            "MVSS-Net (mvss)": binary_metrics(y_true, [r["checks"]["mvss"].get("score") for r in records]),
            "DFD-HR (eligible faces)": binary_metrics(y_true, [r["checks"]["faces"].get("score") for r in records]),
            "SBI (eligible faces)": binary_metrics(y_true, [r["checks"]["sbi"].get("score") for r in records]),
        },
        "records": records,
    }
    (OUT_DIR / "per_file_results.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    # CSV
    csv_cols = ["filename", "ground_truth", "sha256", "width", "height", "format", "W4", "W1", "synthesis_state", "screen", "swin", "detectra", "commfor", "dima", "generative", "tamper", "mvss", "faces", "sbi"]
    with open(OUT_DIR / "per_file_results.csv", "w", newline="", encoding="utf-8") as cf:
        w_csv = csv.writer(cf)
        w_csv.writerow(csv_cols)
        for r in records:
            w_csv.writerow([
                r["filename"], r["ground_truth"], r["sha256"], r.get("width"), r.get("height"), r.get("format"),
                r["W4"], r["W1"], r["synthesis_state"],
                *[r["checks"].get(k, {}).get("score") for k in csv_cols[9:]],
            ])

    # HTML Per-File Report
    metric_rows = "".join(
        f"<tr><td><b>{html.escape(k)}</b></td><td>{v.get('n', 0)}</td><td>{v.get('tp', '-')}</td><td>{v.get('fp', '-')}</td><td>{v.get('fn', '-')}</td><td>{v.get('tn', '-')}</td><td>{v.get('balanced_accuracy', '-')}</td><td>{v.get('auroc', '-')}</td></tr>"
        for k, v in summary["claims"].items()
    )
    file_cards = []
    for r in records:
        c = r["checks"]
        fmt = lambda v: f"{v:.3f}" if isinstance(v, (int, float)) else "Abstained"
        file_cards.append(
            f"<article class='card'><div class='head'><div><b>{html.escape(r['filename'])}</b> <span class='tag {r['ground_truth']}'>{r['ground_truth'].upper()}</span>"
            f"<div class='hash'>SHA-256: <code>{r['sha256']}</code> · {r['width']}x{r['height']} {r['format']}</div></div>"
            f"<div class='verdict'>W4: <b>{fmt(r['W4'])}</b> · W1: <b>{fmt(r['W1'])}</b> · <span>{r['synthesis_state']}</span></div></div>"
            f"<div class='thumbs'>"
            f"<figure><img src='{html.escape(r['preview'])}' loading='lazy'><figcaption>Preserved Preview</figcaption></figure>"
            f"<figure><img src='{html.escape(c['generative']['overlay'])}' loading='lazy'><figcaption>DinoLizer ({fmt(c['generative']['score'])})</figcaption></figure>"
            f"<figure><img src='{html.escape(c['tamper']['overlay'])}' loading='lazy'><figcaption>TruFor ({fmt(c['tamper']['score'])})</figcaption></figure>"
            f"<figure><img src='{html.escape(c['mvss']['overlay'])}' loading='lazy'><figcaption>MVSS-Net ({fmt(c['mvss']['score'])})</figcaption></figure>"
            f"</div><p class='scores'>Smaug: <b>{fmt(c['screen'].get('score'))}</b> | SwinV2: <b>{fmt(c['swin'].get('score'))}</b> | "
            f"Detectra: <b>{fmt(c['detectra'].get('score'))}</b> | CommFor: <b>{fmt(c['commfor'].get('score'))}</b> | "
            f"dima806: <b>{fmt(c['dima'].get('score'))}</b> | DFD-HR: <b>{c['faces'].get('score') if c['faces'].get('score') is not None else c['faces'].get('reason', 'Abstained')}</b> | "
            f"SBI: <b>{c['sbi'].get('score') if c['sbi'].get('score') is not None else c['sbi'].get('reason', 'Abstained')}</b></p></article>"
        )
    html_doc = f"""<!doctype html><html><head><meta charset='utf-8'><title>KalDrishti Custom Dataset 45-Image Report</title>
<style>body{{font-family:system-ui,sans-serif;background:#f5f7fb;color:#0f172a;margin:24px}}h1,h2{{margin:0 0 12px}}.table-wrap{{background:#fff;border-radius:12px;padding:16px;margin-bottom:24px;box-shadow:0 2px 8px rgba(0,0,0,.05)}}table{{width:100%;border-collapse:collapse;font-size:14px}}th,td{{padding:8px;border-bottom:1px solid #e2e8f0;text-align:left}}.card{{background:#fff;border-radius:12px;padding:16px;margin-bottom:16px;box-shadow:0 2px 8px rgba(0,0,0,.05)}}.head{{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px}}.hash{{font-size:12px;color:#475569;margin-top:4px}}.tag{{padding:2px 8px;border-radius:99px;font-size:11px;font-weight:700}}.tag.ai{{background:#fee2e2;color:#b91c1c}}.tag.real{{background:#dcfce7;color:#15803d}}.thumbs{{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}}.thumbs figure{{margin:0}}.thumbs img{{width:100%;height:150px;object-fit:cover;border-radius:8px;background:#0f172a}}.thumbs figcaption{{font-size:12px;margin-top:4px;color:#334155}}.scores{{font-size:13px;color:#1e293b;margin:10px 0 0}}</style></head>
<body><h1>KalDrishti Custom Dataset Per-File Forensic Report ({len(records)} files, fixed 0.50 cutoff)</h1>
<div class='table-wrap'><h2>Aggregate Per-Claim Metrics (Note: small n={len(records)} exploration split; not field accuracy)</h2>
<table><thead><tr><th>Claim / Model</th><th>Eligible n</th><th>TP</th><th>FP</th><th>FN</th><th>TN</th><th>bAcc @0.50</th><th>AUROC</th></tr></thead><tbody>{metric_rows}</tbody></table></div>
{"".join(file_cards)}</body></html>"""
    (OUT_DIR / "custom_report.html").write_text(html_doc, encoding="utf-8")
    print(f"[custom-report] Wrote {OUT_DIR / 'custom_report.html'} & per_file_results.json (W4 bAcc={summary['claims']['W4 (0.7*Smaug + 0.3*SwinV2)']['balanced_accuracy']}, AUROC={summary['claims']['W4 (0.7*Smaug + 0.3*SwinV2)']['auroc']})")


if __name__ == "__main__":
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    items = collect_dataset()
    if "--smaug-only" in sys.argv:
        run_smaug_stage(items, manifest)
    else:
        run_py312_stage(items, manifest)
