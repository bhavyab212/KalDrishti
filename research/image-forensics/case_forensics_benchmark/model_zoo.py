"""Unified cached inference wrapper, VRAM/latency profiler, and fixed model adapters."""

from __future__ import annotations

import base64
import contextlib
import gc
import io
import json
import math
import os
import sqlite3
import sys
import time
import types
import urllib.request
from pathlib import Path
from typing import Any

import albumentations as A
import cv2
import numpy as np
import onnxruntime as ort
import psutil
import torch
import torch.nn.functional as F
from PIL import Image, ImageOps
from torchvision import transforms

from .classical_signals import load_oriented_rgb
from .config import (
    BENCHMARK_ROOT,
    CACHE_DIR,
    LOCAL_DIR,
    MODELS_DIR,
    MODEL_SOURCES_DIR,
    REBUILD_ROOT,
    STAGING_DIR,
)
from .model_inventory import build_model_inventory

MASK_CACHE_DIR = CACHE_DIR / "masks"
MASK_CACHE_DIR.mkdir(parents=True, exist_ok=True)
SQLITE_PATH = CACHE_DIR / "inference_cache.sqlite"
YUNET_PATH = MODELS_DIR / "face_manipulation" / "yunet" / "face_detection_yunet_2023mar.onnx"
_RELAYFORMER_CLS: Any = None


def _ensure_benchmark_on_syspath() -> None:
    for p in [str(BENCHMARK_ROOT)]:
        if p not in sys.path:
            sys.path.insert(0, p)


class PredictionCache:
    """Deterministic disk cache keyed by (model_id, ckpt_sha16, transform_tag, item_key)."""

    def __init__(self, db_path: Path = SQLITE_PATH) -> None:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(db_path), timeout=30.0)
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS predictions (
                model_id TEXT NOT NULL,
                ckpt_sha TEXT NOT NULL,
                transform_tag TEXT NOT NULL,
                item_key TEXT NOT NULL,
                score REAL,
                raw_logit REAL,
                mask_path TEXT,
                elapsed_ms REAL,
                peak_vram_mb REAL,
                ram_mb REAL,
                meta_json TEXT,
                PRIMARY KEY (model_id, ckpt_sha, transform_tag, item_key)
            )
            """
        )
        self.conn.commit()

    def get(self, model_id: str, ckpt_sha: str, transform_tag: str, item_key: str) -> dict[str, Any] | None:
        cur = self.conn.execute(
            "SELECT score, raw_logit, mask_path, elapsed_ms, peak_vram_mb, ram_mb, meta_json "
            "FROM predictions WHERE model_id=? AND ckpt_sha=? AND transform_tag=? AND item_key=?",
            (model_id, ckpt_sha, transform_tag, item_key),
        )
        row = cur.fetchone()
        if row is None:
            return None
        return {
            "score": row[0],
            "raw_logit": row[1],
            "mask_path": row[2] or "",
            "elapsed_ms": row[3],
            "peak_vram_mb": row[4],
            "ram_mb": row[5],
            "meta": json.loads(row[6]) if row[6] else {},
        }

    def put(
        self,
        model_id: str,
        ckpt_sha: str,
        transform_tag: str,
        item_key: str,
        score: float,
        raw_logit: float | None,
        mask_path: str,
        elapsed_ms: float,
        peak_vram_mb: float,
        ram_mb: float,
        meta: dict[str, Any] | None = None,
    ) -> None:
        self.conn.execute(
            """
            INSERT OR REPLACE INTO predictions
            (model_id, ckpt_sha, transform_tag, item_key, score, raw_logit, mask_path,
             elapsed_ms, peak_vram_mb, ram_mb, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                model_id,
                ckpt_sha,
                transform_tag,
                item_key,
                float(score),
                float(raw_logit) if raw_logit is not None else None,
                str(mask_path),
                float(elapsed_ms),
                float(peak_vram_mb),
                float(ram_mb),
                json.dumps(meta or {}),
            ),
        )

    def commit(self) -> None:
        self.conn.commit()

    def close(self) -> None:
        self.conn.commit()
        self.conn.close()


def _proc_ram_mb() -> float:
    return float(psutil.Process().memory_info().rss / (1024.0 * 1024.0))


def _save_mask_png(model_id: str, item_key: str, mask_prob: np.ndarray) -> str:
    d = MASK_CACHE_DIR / model_id
    d.mkdir(parents=True, exist_ok=True)
    safe_key = "".join(c if c.isalnum() or c in "-_." else "_" for c in item_key)[:120]
    out_p = d / f"{safe_key}.png"
    u8 = np.clip(np.nan_to_num(mask_prob, nan=0.0, posinf=1.0, neginf=0.0) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(u8, mode="L").save(out_p, format="PNG")
    return str(out_p)


# ---------------------------------------------------------------------------
# Face Proposal Engines (Case F full-scene & multi-face evaluation)
# ---------------------------------------------------------------------------

def detect_faces(rgb: np.ndarray, backend: str = "yunet") -> list[dict[str, Any]]:
    """Return list of face boxes [{'x': int, 'y': int, 'w': int, 'h': int, 'conf': float}]."""
    h, w = rgb.shape[:2]
    if backend == "yunet" and YUNET_PATH.exists():
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        det = cv2.FaceDetectorYN.create(str(YUNET_PATH), "", (w, h), score_threshold=0.5, nms_threshold=0.3, top_k=50)
        det.setInputSize((w, h))
        _, faces = det.detect(bgr)
        out = []
        if faces is not None:
            for f in faces:
                bx, by, bw, bh = int(round(f[0])), int(round(f[1])), int(round(f[2])), int(round(f[3]))
                bx = max(0, bx)
                by = max(0, by)
                bw = min(w - bx, max(1, bw))
                bh = min(h - by, max(1, bh))
                out.append({"x": bx, "y": by, "w": bw, "h": bh, "conf": float(f[-1])})
        return sorted(out, key=lambda d: d["w"] * d["h"], reverse=True)

    # Haar fallback
    cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    boxes = cascade.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=5, minSize=(40, 40))
    out = [{"x": int(x), "y": int(y), "w": int(fw), "h": int(fh), "conf": 1.0} for (x, y, fw, fh) in boxes] if len(boxes) else []
    return sorted(out, key=lambda d: d["w"] * d["h"], reverse=True)


def crop_face_margin(rgb: np.ndarray, box: dict[str, Any], margin: float = 0.25) -> Image.Image:
    h, w = rgb.shape[:2]
    x, y, bw, bh = box["x"], box["y"], box["w"], box["h"]
    mx, my = int(bw * margin), int(bh * margin)
    x0, y0 = max(0, x - mx), max(0, y - my)
    x1, y1 = min(w, x + bw + mx), min(h, y + bh + my)
    return Image.fromarray(rgb[y0:y1, x0:x1])


# ---------------------------------------------------------------------------
# Helpers & Custom Loaders
# ---------------------------------------------------------------------------

def _clean_state(ckpt: Any) -> dict[str, torch.Tensor]:
    if isinstance(ckpt, dict):
        for k in ("state_dict", "model", "model_state_dict", "net"):
            if k in ckpt and isinstance(ckpt[k], dict):
                ckpt = ckpt[k]
                break
    return {k.replace("module.", "", 1) if k.startswith("module.") else k: v for k, v in ckpt.items()}


def _hf_snapshot_dir(repo_id: str) -> Path:
    slug = "models--" + repo_id.replace("/", "--")
    snaps = sorted((Path.home() / ".cache" / "huggingface" / "hub" / slug / "snapshots").iterdir())
    return snaps[-1]


@contextlib.contextmanager
def _sys_path(path: Path, clear_modules: tuple[str, ...] = ("models", "config", "utils", "networks")):
    for mod in list(sys.modules.keys()):
        if any(mod == c or mod.startswith(c + ".") for c in clear_modules):
            sys.modules.pop(mod, None)
    s = str(path)
    added = s not in sys.path
    if added:
        sys.path.insert(0, s)
    try:
        yield
    finally:
        if added and s in sys.path:
            sys.path.remove(s)


def _resize_pil_max(im: Image.Image, max_side: int) -> Image.Image:
    if max(im.size) <= max_side:
        return im
    s = max_side / float(max(im.size))
    return im.resize((max(1, int(round(im.width * s))), max(1, int(round(im.height * s)))), Image.Resampling.BILINEAR)


def _ollama_qwen_vision(
    img_path: Path,
    prompt_text: str,
    model_name: str = "qwen3-vl:4b-instruct-q4_K_M",
    timeout_sec: int = 45,
) -> tuple[dict[str, Any], float]:
    im = _resize_pil_max(ImageOps.exif_transpose(Image.open(img_path)).convert("RGB"), 768)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=88)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    payload = {
        "model": model_name,
        "stream": False,
        "format": "json",
        "options": {"temperature": 0.0, "num_predict": 220},
        "messages": [
            {
                "role": "user",
                "content": prompt_text,
                "images": [b64],
            }
        ],
    }
    req = urllib.request.Request(
        "http://127.0.0.1:11434/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout_sec) as r:
        resp = json.loads(r.read().decode("utf-8"))
    ms = (time.perf_counter() - t0) * 1000.0
    txt = resp.get("message", {}).get("content", "{}")
    try:
        parsed = json.loads(txt)
    except Exception:
        parsed = {"raw": txt}
    return parsed, ms


# ---------------------------------------------------------------------------
# Unified Model Runner Class
# ---------------------------------------------------------------------------

class BenchmarkModelRunner:
    """Loads one model on demand, executes batched/single inference with CUDA VRAM metering."""

    def __init__(self, model_id: str, device: str = "cuda") -> None:
        self.model_id = model_id
        self.device = device if torch.cuda.is_available() else "cpu"
        inv = {e.model_id: e for e in build_model_inventory()}
        self.entry = inv[model_id]
        self.model_obj: Any = None
        self.extra: dict[str, Any] = {}
        self.load_time_ms: float = 0.0
        self.load_peak_vram_mb: float = 0.0

    def load(self) -> None:
        if self.model_obj is not None:
            return
        os.environ["HF_HUB_OFFLINE"] = "1"
        _ensure_benchmark_on_syspath()
        if self.device == "cuda":
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()

        t0 = time.perf_counter()
        mid = self.model_id

        # 1. Existing registry adapters (create_adapter already loads the weights)
        if mid in (
            "detectra_v1", "commfor_384", "haywoodsloan_swinv2", "dima806_ai_vs_real",
            "sbi_detector", "efficientnet_ffpp", "xception_ffpp", "mesonet4",
            "clip_vit_l14", "clip_vit_b32", "blip_itm_base", "vilt_b32_itm",
        ):
            import registry
            import adapters
            reg_id = {
                "commfor_384": "image_aigi_commfor",
                "dima806_ai_vs_real": "image_aigi",
            }.get(mid, mid)
            spec = {m.model_id: m for m in registry.list_models()}[reg_id]
            if mid == "dima806_ai_vs_real":
                spec.weights_path = Path(self.entry.weights_path).parent
            ad = adapters.create_adapter(spec, device=self.device)
            self.model_obj = ad

        # 1b. FSFM (timm ViT-B/16 MAE with fc_norm; probs[0] = fake)
        elif mid == "fsfm":
            import timm
            mdl = timm.create_model("vit_base_patch16_224", pretrained=False, num_classes=2, global_pool="avg")
            ckpt = torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)
            mdl.load_state_dict(ckpt.get("model", ckpt), strict=True)
            self.model_obj = mdl.to(self.device).eval()

        # 2. Smaug via isolated .local\venvs\smaug Python interpreter
        elif mid in ("smaug_3crop", "smaug_1crop"):
            sm_py = LOCAL_DIR / "venvs" / "smaug" / "Scripts" / "python.exe"
            if not sm_py.exists():
                raise FileNotFoundError(f"Smaug venv python missing: {sm_py}")
            self.model_obj = str(sm_py)

        # 3. Standalone HuggingFace AutoModelForImageClassification
        elif mid in (
            "openfake_swinv2", "image_aigi_swin", "umm_maybe_ai", "organika_sdxl",
            "yaya_ai_source", "dima806_deepfake", "prithiv_deepfake_v2", "prithiv_siglip2",
        ):
            from transformers import AutoImageProcessor, AutoModelForImageClassification, SwinConfig, SwinForImageClassification, ViTImageProcessor
            wp = Path(self.entry.weights_path).parent
            try:
                proc = AutoImageProcessor.from_pretrained(str(wp), local_files_only=True)
            except Exception:
                proc = ViTImageProcessor(
                    size={"height": 224, "width": 224},
                    image_mean=[0.485, 0.456, 0.406],
                    image_std=[0.229, 0.224, 0.225],
                )
            if mid == "umm_maybe_ai":
                cfg_cand = wp / "config.json"
                if not cfg_cand.exists():
                    cands = list(wp.parent.glob("*/config.json"))
                    cfg_cand = cands[0] if cands else cfg_cand
                if cfg_cand.exists():
                    swin_cfg = SwinConfig.from_dict(json.loads(cfg_cand.read_text(encoding="utf-8")))
                else:
                    swin_cfg = SwinConfig(image_size=224, patch_size=4, embed_dim=128, depths=[2, 2, 18, 2], num_heads=[4, 8, 16, 32], window_size=7, num_labels=2)
                mdl = SwinForImageClassification.from_pretrained(str(wp), config=swin_cfg, local_files_only=True).to(self.device).eval()
            else:
                mdl = AutoModelForImageClassification.from_pretrained(str(wp), local_files_only=True).to(self.device).eval()
            self.model_obj = (mdl, proc)

        # 4. GenD (CLIP-L/14 LinearNorm) loaded directly from modeling_gend.py
        elif mid == "gend":
            from safetensors.torch import load_file
            gend_dir = Path(self.entry.weights_path).parent
            cfg_dict = json.loads((gend_dir / "config.json").read_text(encoding="utf-8"))
            with _sys_path(gend_dir):
                from modeling_gend import GenD, GenDConfig
                g_cfg = GenDConfig(backbone=cfg_dict.get("backbone", "openai/clip-vit-large-patch14"), head=cfg_dict.get("head", "LinearNorm"))
                mdl = GenD(g_cfg)
                mdl.load_state_dict(load_file(self.entry.weights_path), strict=False)
                self.model_obj = mdl.to(self.device).eval()

        # 5. DFD-HR / MARS
        elif mid in ("dfd_hr", "mars_face"):
            from safetensors.torch import load_file
            import yaml
            lib_dir = REBUILD_ROOT / "model-library" / ("dfd-hr" if mid == "dfd_hr" else "mars")
            with _sys_path(lib_dir / "upstream"):
                from mars.models.factory import build_detector
                raw_cfg = yaml.safe_load((lib_dir / "config.yaml").read_text(encoding="utf-8"))
                if mid == "dfd_hr":
                    vit_p = lib_dir / "ViT-L-14.pt"
                    if vit_p.exists():
                        raw_cfg.setdefault("model", {})["encoder_path"] = str(vit_p)
                raw_cfg.setdefault("data", {})["n_frames"] = 1
                det = build_detector(mid if mid == "dfd_hr" else "mars", raw_cfg)
                net = det.build_network()
                sd = load_file(self.entry.weights_path)
                net.load_state_dict(sd, strict=False)
                self.model_obj = net.to(self.device).eval()

        # 6. Ramadhan Xception
        elif mid == "ramadhan_xception":
            with _sys_path(BENCHMARK_ROOT / "models_impl"):
                from xception_scratch import Xception
                mdl = Xception(num_classes=2)
                sd = torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)
                mdl.load_state_dict(sd, strict=True)
                self.model_obj = mdl.to(self.device).eval()

        # 7. SPAI (CVPR 2025)
        elif mid == "spai":
            sys.modules.setdefault("seaborn", types.ModuleType("seaborn"))
            spai_src = MODEL_SOURCES_DIR / "phase_b_spai"
            with _sys_path(spai_src):
                from spai.config import get_config
                from spai.models import build_cls_model
                cfg = get_config({
                    "cfg": str(spai_src / "configs" / "spai.yaml"),
                    "pretrained": self.entry.weights_path,
                })
                mdl = build_cls_model(cfg)
                ckpt = torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)
                mdl.load_state_dict(ckpt.get("model", ckpt), strict=False)
                self.model_obj = mdl.to(self.device).eval()

        # 8. GAPL
        elif mid == "gapl":
            gapl_src = MODEL_SOURCES_DIR / "phase_b_GAPL"
            with _sys_path(gapl_src):
                import models as gapl_models
                mdl = gapl_models.GAPLModel(fe_path=None, proto_path=None, freeze_backbone=False)
                ckpt = torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)
                mdl.load_state_dict(ckpt["model"], strict=False)
                if "prototype" in ckpt:
                    mdl.load_prototype(ckpt["prototype"])
                self.model_obj = mdl.to(self.device).eval()

        # 9. FSD v1.2.0
        elif mid == "fsd_v1_2_0":
            fsd_src = MODEL_SOURCES_DIR / "Forensic-Self-Descriptions-CVPR25"
            with _sys_path(fsd_src):
                from fsd.detector import FSDDetector
                det = FSDDetector.load(weights_dir=str(Path(self.entry.weights_path).parent), device=self.device)
                det.fre = det.fre.float()
                self.model_obj = det

        # 10. MetaProof ONNX
        elif mid == "metaproof_onnx":
            self.model_obj = ort.InferenceSession(self.entry.weights_path, providers=["CPUExecutionProvider"])

        # 11. Localization models (TruFor, DiffusionPrint, IID-Net, PSCC-Net, MVSS-Net, ManTra-Net)
        elif mid in ("trufor_ph3", "trufor_ph2", "diffusionprint_trufor"):
            tru_impl = BENCHMARK_ROOT / "models_impl" / "trufor"
            with _sys_path(tru_impl):
                from config import _C as config
                from models.cmx.builder_np_conf import myEncoderDecoder as confcmx
                config.defrost()
                config.merge_from_file(str(tru_impl / "trufor.yaml"))
                config.MODEL.EXTRA.NP_OUT_CHANNELS = 64 if mid == "diffusionprint_trufor" else 1
                config.freeze()
                mdl = confcmx(cfg=config)
                ckpt = torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)
                mdl.load_state_dict(_clean_state(ckpt), strict=(mid != "trufor_ph2"))
                self.model_obj = mdl.to(self.device).eval()

        elif mid == "iid_net":
            with _sys_path(BENCHMARK_ROOT / "models_impl" / "iid_net"):
                from iid_net import IID_Net
                mdl = IID_Net()
                mdl.load_state_dict(_clean_state(torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)), strict=True)
                self.model_obj = mdl.to(self.device).eval()

        elif mid == "pscc_net":
            p_impl = BENCHMARK_ROOT / "models_impl" / "pscc_net"
            with _sys_path(p_impl):
                from models.detection_head import DetectionHead
                from models.NLCDetection import NLCDetection
                from models.seg_hrnet import get_seg_model
                from models.seg_hrnet_config import get_hrnet_cfg
                from utils.config import get_pscc_args
                args = get_pscc_args()
                wdir = Path(self.entry.weights_path).parent
                fe = get_seg_model(get_hrnet_cfg()).eval().to(self.device)
                fe.load_state_dict(_clean_state(torch.load(wdir / "HRNet.pth", map_location="cpu", weights_only=False)))
                seg = NLCDetection(args).eval().to(self.device)
                seg.load_state_dict(_clean_state(torch.load(wdir / "NLCDetection.pth", map_location="cpu", weights_only=False)))
                cls_n = DetectionHead(args).eval().to(self.device)
                cls_n.load_state_dict(_clean_state(torch.load(wdir / "DetectionHead.pth", map_location="cpu", weights_only=False)))
                self.model_obj = (fe, seg, cls_n)

        elif mid == "mvss_net":
            with _sys_path(BENCHMARK_ROOT / "models_impl" / "mvss_net"):
                from mvssnet import get_mvss
                mdl = get_mvss(backbone="resnet50", pretrained_base=False, nclass=1, sobel=True, constrain=True, n_input=3)
                mdl.load_state_dict(_clean_state(torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)), strict=True)
                self.model_obj = mdl.to(self.device).eval()

        elif mid == "mantra_net":
            with _sys_path(BENCHMARK_ROOT / "models_impl" / "mantra_net"):
                from mantranet import MantraNet
                mdl = MantraNet(device=self.device)
                mdl.load_state_dict(_clean_state(torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)), strict=True)
                self.model_obj = mdl.to(self.device).eval()

        # 12. DinoLizer (sliding vs single) matching official metric_localization.py
        elif mid in ("dinolizer_sliding", "dinolizer_single"):
            import timm
            d_src = MODEL_SOURCES_DIR / "phase_b_dinolizer"
            with _sys_path(d_src):
                from networks.wrapper5crops import Wrapper5crops
                from networks.LORA import LoRA_ViT_timm
                base = timm.create_model("vit_base_patch14_reg4_dinov2.lvd142m", pretrained=False, num_classes=1)
                mdl = Wrapper5crops(base, 504, return_features=True)
                mdl.model = LoRA_ViT_timm(vit_model=mdl.model, r=64, alpha=64, num_classes=0)
                ckpt = torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)
                sd = ckpt.get("state_dict", ckpt.get("model", ckpt))
                sd = {k.replace("net.", "").replace("model.", ""): v for k, v in sd.items() if "pos_weight" not in k}
                mdl.load_state_dict(sd)
                self.model_obj = mdl.to(self.device).eval()

        # 13. RelayFormer (dynamic A.PadIfNeeded vs 1024 resize)
        elif mid in ("relayformer_dynamic", "relayformer_1024"):
            global _RELAYFORMER_CLS
            import timm
            rf_src = MODEL_SOURCES_DIR / "phase_b_RelayFormer"
            with _sys_path(rf_src):
                if _RELAYFORMER_CLS is None:
                    try:
                        from IMDLBenCo.registry import MODELS as _IMDL_MODELS
                        if "RelayFormer" in _IMDL_MODELS.module_dict:
                            _RELAYFORMER_CLS = _IMDL_MODELS.module_dict["RelayFormer"]
                        else:
                            from models.RelayFormer import RelayFormer as _RF
                            _RELAYFORMER_CLS = _RF
                    except Exception:
                        from models.RelayFormer import RelayFormer as _RF
                        _RELAYFORMER_CLS = _RF
                _orig_tc = timm.create_model
                def _create_np(*a, **kw):
                    kw["pretrained"] = False
                    return _orig_tc(*a, **kw)
                timm.create_model = _create_np
                try:
                    mdl = _RELAYFORMER_CLS()
                finally:
                    timm.create_model = _orig_tc
                ckpt = torch.load(self.entry.weights_path, map_location="cpu", weights_only=False)
                sd = ckpt.get("model", ckpt.get("state_dict", ckpt))
                mdl.load_state_dict(_clean_state(sd), strict=False)
                self.model_obj = mdl.to(self.device).eval()

        # 14. Qwen3-VL 4B
        elif mid == "qwen3_vl_4b":
            self.model_obj = "ollama://qwen3-vl:4b-instruct-q4_K_M"

        else:
            raise NotImplementedError(f"Loader not implemented for model_id={mid}")

        self.load_time_ms = (time.perf_counter() - t0) * 1000.0
        self.load_peak_vram_mb = (
            float(torch.cuda.max_memory_allocated() / (1024.0 * 1024.0)) if self.device == "cuda" else 0.0
        )

    def unload(self) -> None:
        if hasattr(self.model_obj, "close"):
            try:
                self.model_obj.close()
            except Exception:
                pass
        self.model_obj = None
        gc.collect()
        if torch.cuda.is_available():
            try:
                torch.cuda.empty_cache()
            except Exception:
                pass

    def predict_item(
        self,
        img_path_or_pil: Path | Image.Image,
        caption: str = "",
        save_mask: bool = False,
        item_key: str = "",
        task_prompt: str = "",
    ) -> dict[str, Any]:
        """Run inference on a single image (or PIL face crop) and return standardized dict."""
        self.load()
        mid = self.model_id
        if self.device == "cuda":
            torch.cuda.reset_peak_memory_stats()
        t0 = time.perf_counter()

        raw_logit: float | None = None
        mask_path = ""
        meta: dict[str, Any] = {}
        score = 0.5

        if isinstance(img_path_or_pil, Image.Image):
            im_pil = img_path_or_pil.convert("RGB")
            tmp_path = None
        else:
            tmp_path = Path(img_path_or_pil)
            im_pil = ImageOps.exif_transpose(Image.open(tmp_path)).convert("RGB")

        # --- Route by model_id ---
        if mid in ("detectra_v1", "commfor_384", "haywoodsloan_swinv2", "dima806_ai_vs_real",
                   "sbi_detector", "efficientnet_ffpp", "xception_ffpp", "mesonet4"):
            if tmp_path is not None and not caption:
                out = self.model_obj.predict(tmp_path)
            else:
                # Temporary in-memory crop support via temp buffer or adapter preprocess
                out = self.model_obj.predict_pil(im_pil) if hasattr(self.model_obj, "predict_pil") else self._predict_adapter_pil(im_pil)
            score = float(out.get("ai_score", out.get("score", 0.5)))
            raw_val = out.get("raw_output", out.get("raw_logit"))
            raw_logit = float(raw_val) if isinstance(raw_val, (int, float)) else None

        elif mid == "fsfm":
            # Critical Phase B fix: FSFM checkpoint idx 0 is FAKE, idx 1 is REAL!
            tf = transforms.Compose([
                transforms.Resize((224, 224), interpolation=transforms.InterpolationMode.BICUBIC),
                transforms.ToTensor(),
                transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
            ])
            x = tf(im_pil).unsqueeze(0).to(self.device)
            with torch.no_grad():
                logits = self.model_obj(x)[0].float().cpu()
            probs = torch.softmax(logits, dim=-1)
            score = float(probs[0])
            raw_logit = float(logits[0] - logits[1])

        elif mid in ("clip_vit_l14", "clip_vit_b32", "blip_itm_base", "vilt_b32_itm"):
            out = self.model_obj.predict(tmp_path, text=caption)
            score = float(out.get("ai_score", out.get("score", 0.5)))
            meta["raw_output"] = out.get("raw_output")

        elif mid in ("smaug_3crop", "smaug_1crop"):
            crops = 3 if mid == "smaug_3crop" else 1
            if tmp_path is None:
                tmp_path = CACHE_DIR / "_tmp_smaug.png"
                im_pil.save(tmp_path, format="PNG")
            res = _run_smaug_isolated_batch([str(tmp_path)], crops=crops, device=self.device)[0]
            score = float(res["score"])
            meta["vram_mb_subprocess"] = res.get("peak_vram_mb", 0.0)

        elif mid in ("openfake_swinv2", "image_aigi_swin", "umm_maybe_ai", "organika_sdxl",
                     "yaya_ai_source", "dima806_deepfake", "prithiv_deepfake_v2", "prithiv_siglip2"):
            mdl, proc = self.model_obj
            inp = proc(images=im_pil, return_tensors="pt")
            inp = {k: v.to(self.device) for k, v in inp.items()}
            with torch.no_grad():
                logits = mdl(**inp).logits[0].float().cpu()
            probs = torch.softmax(logits, dim=-1).numpy()
            if mid in ("image_aigi_swin", "umm_maybe_ai", "organika_sdxl", "prithiv_siglip2"):
                score = float(probs[0])  # idx 0 = artificial / Fake
            elif mid == "yaya_ai_source":
                score = float(1.0 - probs[3])  # idx 3 = real
                meta["src_probs"] = [round(float(x), 4) for x in probs]
            else:
                score = float(probs[1])  # idx 1 = Fake / Deepfake / fake
            raw_logit = float(logits[0] - logits[1]) if logits.numel() >= 2 else float(logits[0])

        elif mid == "gend":
            t = torch.from_numpy(np.asarray(im_pil.resize((224, 224), Image.Resampling.BICUBIC), dtype=np.float32) / 255.0)
            mean = torch.tensor([0.48145466, 0.4578275, 0.40821073]).view(1, 3, 1, 1)
            std = torch.tensor([0.26862954, 0.26130258, 0.27577711]).view(1, 3, 1, 1)
            x = (t.permute(2, 0, 1).unsqueeze(0) - mean) / std
            with torch.no_grad():
                out = self.model_obj(x.to(self.device))
                logits = (out.logits if hasattr(out, "logits") else out)[0].float().cpu()
            probs = torch.softmax(logits, dim=-1)
            score = float(probs[1])

        elif mid in ("dfd_hr", "mars_face"):
            sz = 448 if mid == "dfd_hr" else 336
            rs = im_pil.resize((sz, sz), Image.Resampling.BILINEAR)
            arr = (np.asarray(rs, dtype=np.float32) / 255.0) * 2.0 - 1.0
            clip = torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0).unsqueeze(0).to(self.device)  # (1, 1, 3, H, W)
            valid = torch.ones((1, 1), dtype=torch.bool, device=self.device)
            with torch.no_grad():
                out = self.model_obj(clip, valid=valid)
                logits = out.logits[0].float().cpu()
            score = float(torch.softmax(logits, dim=-1)[1])

        elif mid == "ramadhan_xception":
            rs = im_pil.resize((299, 299), Image.Resampling.BILINEAR)
            arr = (np.asarray(rs, dtype=np.float32) / 255.0 - 0.5) / 0.5
            x = torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0).to(self.device)
            with torch.no_grad():
                logits = self.model_obj(x)[0].float().cpu()
            score = float(torch.softmax(logits, dim=-1)[1])

        elif mid == "spai":
            im_rs = _resize_pil_max(im_pil, 1536)
            arr = np.asarray(im_rs, dtype=np.float32) / 255.0
            t = torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0).to(self.device)
            with torch.no_grad():
                logit = self.model_obj([t], feature_extraction_batch_size=32)
            raw_logit = float(logit.item())
            score = float(torch.sigmoid(logit).item())

        elif mid == "gapl":
            tf = transforms.Compose([
                transforms.Resize(256, interpolation=transforms.InterpolationMode.BILINEAR),
                transforms.CenterCrop(224),
                transforms.ToTensor(),
                transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
            ])
            x = tf(im_pil).unsqueeze(0).to(self.device)
            with torch.no_grad():
                logit = self.model_obj(x)
            raw_logit = float(logit.item())
            score = float(torch.sigmoid(logit).item())

        elif mid == "fsd_v1_2_0":
            fsd_src = MODEL_SOURCES_DIR / "Forensic-Self-Descriptions-CVPR25"
            with _sys_path(fsd_src):
                from fsd.projection import apply_projections
            fre = self.model_obj.fre
            cfg = self.model_obj.config["fsd"]
            B, K = cfg["kernel_size"], fre.conv.out_channels
            border = fre.conv.kernel_size // 2
            gray = np.array(_resize_pil_max(im_pil, 1536).convert("L"), copy=True)
            img_t = torch.from_numpy(gray).float().unsqueeze(0).to(self.device)
            center = B // 2
            mask_b = torch.ones(B, B, dtype=torch.bool, device=self.device)
            mask_b[center, center] = False
            n_feat = int(mask_b.sum().item())
            tot_feat = K * n_feat
            with torch.no_grad():
                res = fre(img_t)[:, border:-border, border:-border]
                rh, rw = res.shape[-2:]
                sf = min(cfg["max_size"] / max(1, min(rh, rw)), 1536.0 / max(1, max(rh, rw)))
                res = F.interpolate(res[None, ...], size=(max(B, round(rh * sf)), max(B, round(rw * sf))), mode="bilinear", antialias=False, align_corners=False)[0]
                XTX = torch.zeros(tot_feat, tot_feat, dtype=torch.float32, device=self.device)
                XTy = torch.zeros(tot_feat, dtype=torch.float32, device=self.device)
                for l in range(cfg["num_scales"]):
                    sc = F.interpolate(res[None, ...], scale_factor=1 / (2**l), mode="bilinear", antialias=False, align_corners=False)
                    sc = F.pad(sc, (B // 2, B // 2, B // 2, B // 2), mode="reflect")
                    cur_h = sc.shape[2] - B + 1
                    for r in range(0, cur_h, 64):
                        sl = sc[0, :, r : min(r + 64, cur_h) + B - 1, :]
                        unf = sl.unfold(1, B, 1).unfold(2, B, 1).reshape(K, -1, B, B).permute(1, 0, 2, 3)
                        xv = unf[:, :, mask_b].reshape(-1, tot_feat)
                        yv = unf[:, :, center, center].sum(dim=1)
                        XTX += xv.T @ xv
                        XTy += xv.T @ yv
                XTX_d = XTX.double() + 1e-5 * torch.eye(tot_feat, device=self.device, dtype=torch.float64)
                XTy_d = XTy.double()
                A_mat = torch.zeros(K, tot_feat, device=self.device, dtype=torch.float64)
                for k in range(K):
                    A_mat[k, k * n_feat : (k + 1) * n_feat] = 1
                LHS = torch.cat([torch.cat([XTX_d, A_mat.T], dim=1), torch.cat([A_mat, torch.zeros(K, K, device=self.device, dtype=torch.float64)], dim=1)], dim=0)
                RHS = torch.cat([XTy_d, torch.ones(K, device=self.device, dtype=torch.float64)], dim=0)
                sol = torch.linalg.solve(LHS, RHS)[:tot_feat].unsqueeze(0)
                vec = apply_projections(sol, self.model_obj.projections)
                raw_s = self.model_obj.gmm.score_samples(vec).item()
                z = float((raw_s - self.model_obj.train_mean) / self.model_obj.train_std)
            thr = float(self.model_obj.threshold)
            raw_logit = z
            score = float(1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, 2.0 * (thr - z))))))

        elif mid == "metaproof_onnx":
            rs = im_pil.resize((224, 224), Image.Resampling.BILINEAR)
            arr = np.asarray(rs, dtype=np.float32) / 255.0
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
            arr = ((arr - mean) / std).transpose(2, 0, 1)[None, ...]
            p_ai, _ = self.model_obj.run(None, {"pixels": arr})
            score = float(p_ai[0])

        elif mid in ("trufor_ph3", "trufor_ph2", "diffusionprint_trufor"):
            im_rs = _resize_pil_max(im_pil, 1024)
            arr = np.asarray(im_rs, dtype=np.float32) / 255.0
            t = torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0).to(self.device)
            with torch.no_grad():
                outputs = self.model_obj(t)
            loc_map = torch.softmax(outputs[0], dim=1)[0, 1].cpu().numpy()
            det = outputs[2]
            if mid == "trufor_ph2" or det is None:
                raw_logit = None
                score = float(np.percentile(loc_map, 99.0))
            else:
                raw_logit = float(det.item())
                score = float(torch.sigmoid(det).item())
            if save_mask:
                mask_path = _save_mask_png(mid, item_key or "item", loc_map)

        elif mid == "iid_net":
            im_rs = _resize_pil_max(im_pil, 1024)
            norm = (np.asarray(im_rs, dtype=np.float32) / 255.0 - 0.5) / 0.5
            t = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).to(self.device)
            with torch.no_grad():
                pred = self.model_obj(t)
            if isinstance(pred, (tuple, list)):
                pred = pred[0]
            loc_map = np.nan_to_num(pred[0, 0].cpu().numpy(), nan=0.0, posinf=1.0, neginf=0.0)
            score = float(np.percentile(loc_map, 95))
            if save_mask:
                mask_path = _save_mask_png(mid, item_key or "item", loc_map)

        elif mid == "pscc_net":
            fe, seg, cls_n = self.model_obj
            im_rs = _resize_pil_max(im_pil, 1024)
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
            norm = (np.asarray(im_rs, dtype=np.float32) / 255.0 - mean) / std
            t = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).to(self.device)
            with torch.no_grad():
                feat = fe(t)
                logit = cls_n(feat)
                score = float(F.softmax(logit, dim=1)[0, 1].item())
                if save_mask:
                    masks = seg(feat)
                    m = masks[0] if isinstance(masks, (list, tuple)) else masks
                    loc_map = torch.sigmoid(m).squeeze().cpu().numpy()
                    mask_path = _save_mask_png(mid, item_key or "item", loc_map)

        elif mid == "mvss_net":
            im_rs = _resize_pil_max(im_pil, 1024)
            nw = max(32, (im_rs.width // 32) * 32)
            nh = max(32, (im_rs.height // 32) * 32)
            im_rs = im_rs.resize((nw, nh), Image.Resampling.BILINEAR)
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
            norm = (np.asarray(im_rs, dtype=np.float32) / 255.0 - mean) / std
            t = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).to(self.device)
            with torch.no_grad():
                _, out = self.model_obj(t)
                loc_map = torch.sigmoid(out).squeeze().cpu().numpy()
            score = float(np.percentile(loc_map, 99.5))
            if save_mask:
                mask_path = _save_mask_png(mid, item_key or "item", loc_map)

        elif mid == "mantra_net":
            im_rs = _resize_pil_max(im_pil, 512)
            arr = np.asarray(im_rs, dtype=np.float32)
            t = torch.from_numpy(arr).unsqueeze(0).permute(0, 3, 1, 2).to(self.device)
            with torch.no_grad():
                loc_map = self.model_obj(t).squeeze().cpu().numpy()
            loc_map = np.nan_to_num(loc_map, nan=0.0, posinf=1.0, neginf=0.0)
            score = float(np.percentile(loc_map, 99.5))
            if save_mask:
                mask_path = _save_mask_png(mid, item_key or "item", loc_map)

        elif mid in ("dinolizer_sliding", "dinolizer_single"):
            norm_tf = transforms.Compose([
                transforms.ToTensor(),
                transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
            ])
            if mid == "dinolizer_single":
                rs = im_pil.resize((504, 504), Image.Resampling.BILINEAR)
                x = norm_tf(rs).unsqueeze(0).to(self.device)
                with torch.no_grad():
                    y, feats = self.model_obj(x)
                    plog = self.model_obj.cls_head(feats[:, 5:, :]).view(-1, 36, 36, 3).permute(0, 3, 1, 2)
                    pmap = torch.softmax(F.interpolate(plog, size=(504, 504), mode="bicubic", align_corners=False), dim=1)[0, 2].cpu().numpy()
                score = float(np.percentile(pmap, 99.0))
            else:
                # Official 504x504 stride-128/252 sliding windows with 36x36 spatial patch map
                arr_im = _resize_pil_max(im_pil, 1280)
                w, h = arr_im.size
                if w < 504 or h < 504:
                    s = max(504.0 / w, 504.0 / h)
                    arr_im = arr_im.resize((max(504, int(round(w * s))), max(504, int(round(h * s)))), Image.Resampling.BICUBIC)
                    w, h = arr_im.size
                stride = 252 if max(w, h) > 900 else 128
                xs = list(range(0, max(1, w - 504 + 1), stride))
                if xs[-1] != w - 504:
                    xs.append(w - 504)
                ys = list(range(0, max(1, h - 504 + 1), stride))
                if ys[-1] != h - 504:
                    ys.append(h - 504)
                heat_logits = np.zeros((h, w, 3), dtype=np.float32)
                cnt = np.zeros((h, w, 1), dtype=np.float32)
                crops_meta = [(xx, yy, norm_tf(arr_im.crop((xx, yy, xx + 504, yy + 504)))) for yy in ys for xx in xs]
                for b0 in range(0, len(crops_meta), 4):
                    chunk = crops_meta[b0 : b0 + 4]
                    wt = torch.stack([t for _, _, t in chunk], dim=0).to(self.device)
                    with torch.no_grad():
                        y, feats = self.model_obj(wt)
                        plog = self.model_obj.cls_head(feats[:, 5:, :]).view(-1, 36, 36, 3).permute(0, 3, 1, 2)
                        ups = F.interpolate(plog, size=(504, 504), mode="bicubic", align_corners=False).permute(0, 2, 3, 1).cpu().numpy()
                    for (xx, yy, _), up in zip(chunk, ups):
                        heat_logits[yy : yy + 504, xx : xx + 504, :] += up
                        cnt[yy : yy + 504, xx : xx + 504, :] += 1.0
                heat_logits /= np.maximum(cnt, 1.0)
                e_x = np.exp(heat_logits - heat_logits.max(axis=2, keepdims=True))
                probs_2d = (e_x / e_x.sum(axis=2, keepdims=True))[:, :, 2]
                score = float(np.percentile(probs_2d, 99.0))
                meta["mean_map"] = float(probs_2d.mean())
                if save_mask:
                    mask_path = _save_mask_png(mid, item_key or "item", probs_2d)

        elif mid in ("relayformer_dynamic", "relayformer_1024"):
            np_img = np.asarray(im_pil)
            h, w = np_img.shape[:2]
            if mid == "relayformer_1024":
                aug = A.Compose([A.Resize(1024, 1024), A.Normalize(mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225))])
                tens = torch.from_numpy(aug(image=np_img)["image"]).permute(2, 0, 1).unsqueeze(0).to(self.device).float()
                crop_h, crop_w = 1024, 1024
            else:
                if max(h, w) > 1024:
                    s = 1024.0 / max(h, w)
                    np_img = cv2.resize(np_img, (int(round(w * s)), int(round(h * s))), interpolation=cv2.INTER_AREA)
                    h, w = np_img.shape[:2]
                aug = A.Compose([
                    A.PadIfNeeded(min_height=1024, min_width=1024, border_mode=cv2.BORDER_CONSTANT, value=0, position="top_left"),
                    A.Crop(0, 0, 1024, 1024),
                    A.Normalize(mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225)),
                ])
                tens = torch.from_numpy(aug(image=np_img)["image"]).permute(2, 0, 1).unsqueeze(0).to(self.device).float().float()
                crop_h, crop_w = h, w
            orig_sh = torch.tensor([[crop_h, crop_w]], dtype=torch.float32, device=self.device)
            clip_len_t = torch.tensor([1], dtype=torch.long, device=self.device)
            with torch.no_grad():
                pred = self.model_obj(image=tens, origin_shape=orig_sh, clip_len=clip_len_t)
                if isinstance(pred, dict):
                    pmap = pred.get("pred_mask", pred.get("pred_masks", next(iter(pred.values()))))
                elif isinstance(pred, (list, tuple)):
                    pmap = pred[0]
                else:
                    pmap = pred
                if pmap.ndim == 3:
                    pmap = pmap.unsqueeze(1)
                # RelayFormer.forward already applies torch.sigmoid(pred_logits) when mask is None
                loc = pmap[0, 0].clamp(0.0, 1.0).cpu().numpy()[:crop_h, :crop_w]
            score = float(np.percentile(loc, 99.0))
            meta["mean_mask"] = float(np.mean(loc))
            if save_mask:
                mask_path = _save_mask_png(mid, item_key or "item", loc)

        elif mid == "qwen3_vl_4b":
            parsed, ms = _ollama_qwen_vision(tmp_path, task_prompt or "Inspect this image for AI synthesis or manipulation. Return JSON with key 'ai_probability' (float 0..1), 'verdict' (authentic/manipulated/ai_generated), and 'evidence' (short string).")
            raw_p = parsed.get("ai_probability", parsed.get("mismatch_probability", parsed.get("confidence", 0.5)))
            try:
                score = float(np.clip(float(raw_p), 0.0, 1.0))
            except Exception:
                score = 0.5
            meta = parsed

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        peak_vram = (
            float(torch.cuda.max_memory_allocated() / (1024.0 * 1024.0)) if self.device == "cuda" else 0.0
        )
        return {
            "score": score,
            "raw_logit": raw_logit,
            "mask_path": mask_path,
            "elapsed_ms": round(elapsed_ms, 3),
            "peak_vram_mb": round(peak_vram, 2),
            "ram_mb": round(_proc_ram_mb(), 1),
            "meta": meta,
        }

    def _predict_adapter_pil(self, im_pil: Image.Image) -> dict[str, Any]:
        tmp = CACHE_DIR / "_tmp_crop.png"
        im_pil.save(tmp, format="PNG")
        return self.model_obj.predict(tmp)


def run_cached_model_on_rows(
    model_id: str,
    rows: list[dict[str, Any]],
    transform_tag: str = "native",
    save_mask: bool = False,
    limit: int | None = None,
) -> dict[str, dict[str, Any]]:
    """Run model_id sequentially on rows with SQLite cache + clean VRAM unload."""
    cache = PredictionCache()
    inv = {e.model_id: e for e in build_model_inventory()}
    ckpt_sha = inv[model_id].checkpoint_sha16 if model_id in inv else "unknown"
    target_rows = rows[:limit] if limit else rows

    results: dict[str, dict[str, Any]] = {}
    todo: list[dict[str, Any]] = []
    for r in target_rows:
        uid = r["uid"]
        ik = r.get("sha256") or uid
        if transform_tag == "context" or r["case_id"] in ("C", "R"):
            ik = uid
        hit = cache.get(model_id, ckpt_sha, transform_tag, ik)
        if hit is not None:
            results[uid] = hit
        else:
            todo.append((uid, ik, r))

    if todo:
        if model_id in ("smaug_3crop", "smaug_1crop"):
            crops = 3 if model_id == "smaug_3crop" else 1
            # Chunk batch into isolated Smaug venv calls so all images run on single GPU load
            batch_res = _run_smaug_isolated_batch([str(r["image_path"]) for _, _, r in todo], crops=crops)
            for (uid, ik, r), res in zip(todo, batch_res):
                if "error" in res:
                    results[uid] = {"score": float("nan"), "error": res["error"]}
                else:
                    cache.put(
                        model_id,
                        ckpt_sha,
                        transform_tag,
                        ik,
                        res["score"],
                        None,
                        "",
                        res["elapsed_ms"],
                        res["peak_vram_mb"],
                        res["ram_mb"],
                        {},
                    )
                    results[uid] = res
            cache.commit()
        else:
            runner = BenchmarkModelRunner(model_id)
            try:
                runner.load()
                for idx, (uid, ik, r) in enumerate(todo):
                    try:
                        out = runner.predict_item(
                            Path(r["image_path"]),
                            caption=r.get("caption", ""),
                            save_mask=save_mask,
                            item_key=ik,
                        )
                        cache.put(
                            model_id,
                            ckpt_sha,
                            transform_tag,
                            ik,
                            out["score"],
                            out["raw_logit"],
                            out["mask_path"],
                            out["elapsed_ms"],
                            out["peak_vram_mb"],
                            out["ram_mb"],
                            out["meta"],
                        )
                        results[uid] = out
                    except Exception as exc:
                        print(f"[{model_id}] WARN item={uid}: {exc}")
                        results[uid] = {"score": float("nan"), "error": str(exc)}
                        if "out of memory" in str(exc).lower() and torch.cuda.is_available():
                            try:
                                torch.cuda.empty_cache()
                            except Exception:
                                raise RuntimeError(f"Unrecoverable CUDA OOM in {model_id} on {uid}") from exc
                    if (idx + 1) % 50 == 0:
                        cache.commit()
                        print(f"[{model_id}] {idx + 1}/{len(todo)} processed...")
            finally:
                runner.unload()
                cache.commit()
    cache.close()
    return results


def _run_smaug_isolated_batch(paths: list[str], crops: int = 3, device: str = "cuda") -> list[dict[str, Any]]:
    """Run Smaug in isolated .local\\venvs\\smaug environment in one GPU load across a path list."""
    import subprocess
    sm_py = LOCAL_DIR / "venvs" / "smaug" / "Scripts" / "python.exe"
    sm_dir = MODELS_DIR / "smaug_ai_image_detector"
    script = r"""
import json, sys, time, psutil, torch
from pathlib import Path
sm_dir = Path(sys.argv[1])
crops = int(sys.argv[2])
device = sys.argv[3]
sys.path.insert(0, str(sm_dir))
from smaug_image_detect import SmaugImageDetect
paths = json.loads(sys.stdin.read())
det = SmaugImageDetect.from_pretrained(str(sm_dir), device=device)
out = []
for idx, p in enumerate(paths):
    if torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()
    t0 = time.perf_counter()
    try:
        sc = float(det(p, crops=crops, batch_size=crops))
        ms = (time.perf_counter() - t0) * 1000.0
        vram = float(torch.cuda.max_memory_allocated() / (1024.0 * 1024.0)) if torch.cuda.is_available() else 0.0
        ram = float(psutil.Process().memory_info().rss / (1024.0 * 1024.0))
        out.append({"score": sc, "elapsed_ms": round(ms, 3), "peak_vram_mb": round(vram, 2), "ram_mb": round(ram, 1)})
    except Exception as exc:
        out.append({"score": float("nan"), "error": str(exc), "elapsed_ms": 0.0, "peak_vram_mb": 0.0, "ram_mb": 0.0})
sys.stdout.write(json.dumps(out))
"""
    proc = subprocess.run(
        [str(sm_py), "-c", script, str(sm_dir), str(crops), device],
        input=json.dumps(paths),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Smaug isolated batch failed (rc={proc.returncode}): {proc.stderr[-600:]}")
    return json.loads(proc.stdout)
