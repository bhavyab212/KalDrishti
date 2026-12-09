"""Authoritative model inventory, alias audit, and provenance/status registry."""

from __future__ import annotations

import csv
import hashlib
import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .config import CACHE_DIR, LOCAL_DIR, MODELS_DIR, MODEL_SOURCES_DIR, REBUILD_ROOT, STAGING_DIR

_INVENTORY_CACHE: list[ModelEntry] | None = None
_CKPT_HASH_DISK_CACHE: dict[str, list[Any]] | None = None

HF_HUB = Path.home() / ".cache" / "huggingface" / "hub"
APPDATA_MODELS = Path.home() / "AppData" / "Local" / "KalDrishti" / "models"


def _hf_snapshot_file(repo_id: str, filename: str) -> str:
    slug = "models--" + repo_id.replace("/", "--")
    root = HF_HUB / slug / "snapshots"
    if root.exists():
        for snap in sorted(root.iterdir()):
            cand = snap / filename
            if cand.exists():
                return str(cand)
    return ""


def file_sha256_short(path_str: str) -> str:
    global _CKPT_HASH_DISK_CACHE
    if not path_str:
        return ""
    p = Path(path_str)
    if not p.exists() or not p.is_file():
        return ""
    if _CKPT_HASH_DISK_CACHE is None:
        cp = CACHE_DIR / "ckpt_hashes.json"
        if cp.exists():
            try:
                _CKPT_HASH_DISK_CACHE = json.loads(cp.read_text(encoding="utf-8"))
            except Exception:
                _CKPT_HASH_DISK_CACHE = {}
        else:
            _CKPT_HASH_DISK_CACHE = {}
    st = p.stat()
    ck = str(p)
    hit = _CKPT_HASH_DISK_CACHE.get(ck)
    if hit and hit[0] == st.st_size and hit[1] == st.st_mtime_ns and hit[2]:
        return str(hit[2])
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    sha16 = h.hexdigest()[:16]
    _CKPT_HASH_DISK_CACHE[ck] = [st.st_size, st.st_mtime_ns, sha16]
    return sha16


@dataclass
class ModelEntry:
    model_id: str
    display_name: str
    family: str
    target_cases: str
    architecture: str
    input_res: str
    weights_path: str
    checkpoint_sha16: str
    source_repo: str
    license_name: str
    status: str  # ready | alias | gated_unavailable | pending_download | source_missing
    alias_of: str
    score_polarity: str
    produces_mask: bool
    notes: str


def build_model_inventory() -> list[ModelEntry]:
    global _INVENTORY_CACHE
    if _INVENTORY_CACHE is not None:
        return _INVENTORY_CACHE
    raw_specs: list[dict[str, Any]] = [
        # --- Whole-image AI detectors ---
        dict(
            model_id="smaug_3crop",
            display_name="Smaug AI Image Detector (3-crop)",
            family="whole_image",
            target_cases="W,E,B,P,T",
            architecture="ViT-Large Multi-Crop (Qwen2-VL/SigLIP SentenceTransformer, 438.8M)",
            input_res="3x 528x528 native crops",
            weights_path=str(MODELS_DIR / "smaug_ai_image_detector" / "model.safetensors"),
            source_repo="abacusai/Smaug-AI-Image-Detector",
            license_name="Apache-2.0",
            score_polarity="P(AI) via sigmoid(mean logit)",
            produces_mask=False,
            notes="Primary production W detector.",
        ),
        dict(
            model_id="smaug_1crop",
            display_name="Smaug AI Image Detector (1-crop fast)",
            family="whole_image",
            target_cases="W,E",
            architecture="ViT-Large Center-Crop (438.8M)",
            input_res="1x 528x528 center crop",
            weights_path=str(MODELS_DIR / "smaug_ai_image_detector" / "model.safetensors"),
            source_repo="abacusai/Smaug-AI-Image-Detector",
            license_name="Apache-2.0",
            alias_of="smaug_3crop (same ckpt, crops=1)",
            score_polarity="P(AI) via sigmoid(center logit)",
            produces_mask=False,
            notes="Quick Analysis latency/accuracy ablation of Smaug.",
        ),
        dict(
            model_id="detectra_v1",
            display_name="Detectra v1 (ViT-S/16 384)",
            family="whole_image",
            target_cases="W,E,P",
            architecture="DINOv2/DeViT-Small 384 (21.8M)",
            input_res="384x384 center crop",
            weights_path=str(MODELS_DIR / "detectra_v1" / "model.safetensors"),
            source_repo="TensorFold/detectra-v1",
            license_name="MIT",
            score_polarity="P(AI) via sigmoid(logit)",
            produces_mask=False,
            notes="Distinct weights from commfor_384.",
        ),
        dict(
            model_id="commfor_384",
            display_name="CommunityForensics-384",
            family="whole_image",
            target_cases="W,E,P",
            architecture="ViT-Small 384 (21.8M)",
            input_res="384x384 center crop",
            weights_path=str(APPDATA_MODELS / "image_aigi_commfor" / "model.safetensors"),
            source_repo="OwensLab/commfor-model-384",
            license_name="Apache-2.0",
            score_polarity="P(AI) via sigmoid(logit)",
            produces_mask=False,
            notes="Same byte size as detectra_v1 but verified distinct SHA256 b89f36275f3bf5e2.",
        ),
        dict(
            model_id="haywoodsloan_swinv2",
            display_name="HaywoodSloan SwinV2-Base",
            family="whole_image",
            target_cases="W,E",
            architecture="SwinV2-Base 256 (195.2M)",
            input_res="256x256 RGB",
            weights_path=str(MODELS_DIR / "haywoodsloan_swinv2" / "model.safetensors"),
            source_repo="haywoodsloan/ai-image-detector-deploy",
            license_name="Apache-2.0",
            score_polarity="P(artificial)=probs[1]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="openfake_swinv2",
            display_name="OpenFake SwinV2-Base 256",
            family="whole_image",
            target_cases="W,E,B",
            architecture="SwinV2 256 (87M)",
            input_res="256x256 RGB",
            weights_path=str(MODELS_DIR / "research_spike" / "openfake" / "90837e19c45b9a49af435d35071114ba1448c239" / "model.safetensors"),
            source_repo="OpenFake research checkpoint",
            license_name="Apache-2.0",
            score_polarity="P(fake)=probs[1]",
            produces_mask=False,
            notes="Distinct SHA256 69e90d17644cfd25.",
        ),
        dict(
            model_id="image_aigi_swin",
            display_name="KalDrishti Production Swin-Base",
            family="whole_image",
            target_cases="W,E",
            architecture="Swin-Base 224 (87M)",
            input_res="224x224 RGB",
            weights_path=str(APPDATA_MODELS / "image_aigi_swin" / "model.safetensors"),
            source_repo="Production Swin checkpoint",
            license_name="Apache-2.0",
            score_polarity="P(artificial)=probs[0]",
            produces_mask=False,
            notes="Verified distinct SHA256 b25261b52954f721 vs umm-maybe/organika.",
        ),
        dict(
            model_id="dima806_ai_vs_real",
            display_name="dima806 AI-vs-Real ViT-Base",
            family="whole_image",
            target_cases="W,E",
            architecture="ViT-Base/16 224 (85.8M)",
            input_res="224x224 RGB",
            weights_path=str(APPDATA_MODELS / "image_aigi" / "model.safetensors"),
            source_repo="dima806/ai_vs_real_image_detection",
            license_name="MIT",
            score_polarity="P(FAKE)=probs[1]",
            produces_mask=False,
            notes="Alias audit: image_aigi & image_aigi_vitbase share exact SHA256 4f5d0d4e8e6475fa.",
        ),
        dict(
            model_id="image_aigi_vitbase_alias",
            display_name="image_aigi_vitbase (ALIAS)",
            family="whole_image",
            target_cases="W",
            architecture="ViT-Base/16 224",
            input_res="224x224 RGB",
            weights_path=str(APPDATA_MODELS / "image_aigi_vitbase" / "model.safetensors"),
            source_repo="dima806/ai_vs_real_image_detection",
            license_name="MIT",
            status="alias",
            alias_of="dima806_ai_vs_real",
            score_polarity="alias",
            produces_mask=False,
            notes="Identical SHA256 4f5d0d4e8e6475fa to dima806_ai_vs_real; excluded from duplicate inference.",
        ),
        dict(
            model_id="umm_maybe_ai",
            display_name="umm-maybe AI Image Detector",
            family="whole_image",
            target_cases="W",
            architecture="Swin-Base 224",
            input_res="224x224 RGB",
            weights_path=_hf_snapshot_file("umm-maybe/AI-image-detector", "model.safetensors"),
            source_repo="umm-maybe/AI-image-detector",
            license_name="Apache-2.0",
            score_polarity="P(artificial)=probs[0]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="organika_sdxl",
            display_name="Organika SDXL Detector",
            family="whole_image",
            target_cases="W",
            architecture="Swin-Base 224",
            input_res="224x224 RGB",
            weights_path=_hf_snapshot_file("Organika/sdxl-detector", "model.safetensors"),
            source_repo="Organika/sdxl-detector",
            license_name="MIT",
            score_polarity="P(artificial)=probs[0]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="yaya_ai_source",
            display_name="yaya36095 5-Class AI Source Detector",
            family="whole_image",
            target_cases="W",
            architecture="ViT-Large/Base 5-class",
            input_res="224x224 RGB",
            weights_path=_hf_snapshot_file("yaya36095/ai-source-detector", "model.safetensors"),
            source_repo="yaya36095/ai-source-detector",
            license_name="Apache-2.0",
            status="broken_upstream_weights",
            score_polarity="P(AI)=1-probs[3] (real=idx 3)",
            produces_mask=False,
            notes="Upstream HF weight mismatch: checkpoint contains roberta.* weights instead of ViTForImageClassification, leaving classifier head uninitialized.",
        ),
        dict(
            model_id="spai",
            display_name="SPAI (Spectral Patch Attention, CVPR 2025)",
            family="whole_image",
            target_cases="W,E,B,P",
            architecture="MFViT arbitrary-resolution spectral restoration + patch cross-attn",
            input_res="arbitrary RGB [0,1]",
            weights_path=str(MODELS_DIR / "phase_b_preparation" / "spai" / "spai.pth"),
            source_repo="mever-team/spai",
            license_name="Apache-2.0",
            score_polarity="P(AI)=sigmoid(logit)",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="gapl",
            display_name="GAPL (Prototype Alignment)",
            family="whole_image",
            target_cases="W,E",
            architecture="GAPL prototype-aligned ViT",
            input_res="224x224 center crop",
            weights_path=str(MODELS_DIR / "phase_b_preparation" / "gapl" / "checkpoint.pt"),
            source_repo="AbyssLumine/GAPL",
            license_name="MIT",
            score_polarity="P(fake)=sigmoid(logit)",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="fsd_v1_2_0",
            display_name="Forensic Self-Descriptions v1.2.0 (CVPR 2025)",
            family="whole_image",
            target_cases="W",
            architecture="FRE multi-scale residual + GMM Mahalanobis z-score (row-striped)",
            input_res="native grayscale rescaled",
            weights_path=str(MODELS_DIR / "whole_image_screening" / "fsd_v1.2.0" / "gmm.pt"),
            source_repo="Forensic-Self-Descriptions-CVPR25",
            license_name="MIT",
            score_polarity="P(AI)=sigmoid(2*(-2.0 - z_score))",
            produces_mask=False,
            notes="Uses row-striped CUDA solver <=2.2 GiB VRAM ceiling.",
        ),
        dict(
            model_id="metaproof_onnx",
            display_name="MetaProof ONNX Detector",
            family="whole_image",
            target_cases="W",
            architecture="ONNX Vision Classifier (224x224 + 512d embedding)",
            input_res="224x224 RGB",
            weights_path=str(MODELS_DIR / "research_spike" / "metaproof" / "a37a3e7f3169089fa42ccb2d8a1a660b4cdceee6" / "detector.onnx"),
            source_repo="MetaProof research checkpoint",
            license_name="Research",
            score_polarity="p_ai output tensor",
            produces_mask=False,
            notes="",
        ),
        # --- Face manipulation models ---
        dict(
            model_id="fsfm",
            display_name="FSFM (Face Security Foundation Model, fixed polarity)",
            family="face",
            target_cases="F,E",
            architecture="ViT-Base MAE Pretrained Face Security (3-class/binary)",
            input_res="224x224 RGB",
            weights_path=str(MODELS_DIR / "phase_b_preparation" / "fsfm" / "finetuned_models" / "FF++_c23_32frames" / "checkpoint-min_val_loss.pth"),
            source_repo="Wolowolo/fsfm-3c",
            license_name="Research",
            score_polarity="FIXED: probs[0] = P(fake) (was inverted probs[1] in Phase B)",
            produces_mask=False,
            notes="Critical fix verified against Phase B AUC=0.272 bug.",
        ),
        dict(
            model_id="gend",
            display_name="GenD (CLIP-L/14 LinearNorm)",
            family="face",
            target_cases="F",
            architecture="CLIP-ViT-L/14 + hypersphere LinearNorm",
            input_res="224x224 CLIP norm",
            weights_path=str(APPDATA_MODELS / "video_face_manipulation" / "model.safetensors"),
            source_repo="Production GenD checkpoint",
            license_name="Apache-2.0",
            score_polarity="P(fake) via softmax",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="dfd_hr",
            display_name="DFD-HR (MARS MoE Hierarchical Routing)",
            family="face",
            target_cases="F",
            architecture="CLIP-ViT-L/14 + MoE Token/Layer Routing",
            input_res="448x448 (global + 2x2 tiles)",
            weights_path=str(REBUILD_ROOT / "model-library" / "dfd-hr" / "model.safetensors"),
            source_repo="vector-institute/mars-dfd-hr",
            license_name="Apache-2.0",
            score_polarity="P(fake)=softmax(logits)[1]",
            produces_mask=False,
            notes="Uses local ViT-L-14.pt from Rebuild model-library.",
        ),
        dict(
            model_id="mars_face",
            display_name="MARS (Residual + Semantic PE-L/14)",
            family="face",
            target_cases="F",
            architecture="PerceptionEncoder-L/14 336 dual-path",
            input_res="336x336",
            weights_path=str(REBUILD_ROOT / "model-library" / "mars" / "model.safetensors"),
            source_repo="vector-institute/mars",
            license_name="Apache-2.0",
            score_polarity="P(fake)=softmax(logits)[1]",
            produces_mask=False,
            notes="Evaluated in T=1 still-frame mode.",
        ),
        dict(
            model_id="sbi_detector",
            display_name="SBI (Self-Blended Images, CVPR 2022)",
            family="face",
            target_cases="F,E",
            architecture="EfficientNet-B4 blending boundary detector",
            input_res="380x380 RGB",
            weights_path=str(MODELS_DIR / "face_manipulation" / "sbi_detector" / "model.pth"),
            source_repo="ahasirly/deepfake-sbi-weights",
            license_name="Apache-2.0",
            score_polarity="P(fake)=softmax[1]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="efficientnet_ffpp",
            display_name="EfficientNet-B0 (FF++ C23)",
            family="face",
            target_cases="F",
            architecture="EfficientNet-B0",
            input_res="224x224 RGB",
            weights_path=str(MODELS_DIR / "face_manipulation" / "efficientnet_ffpp" / "model.pth"),
            source_repo="Xicor9/efficientnet-b0-ffpp-c23",
            license_name="MIT",
            score_polarity="P(fake)=softmax[1]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="xception_ffpp",
            display_name="XceptionNet (FF++ C23)",
            family="face",
            target_cases="F",
            architecture="Xception (20.9M)",
            input_res="299x299 [-1,1]",
            weights_path=str(MODELS_DIR / "face_manipulation" / "xception_ffpp" / "model.pth"),
            source_repo="Yashexe/Deep_fake_detection-Xception",
            license_name="MIT",
            score_polarity="P(fake)=softmax[1]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="ramadhan_xception",
            display_name="RamadhanZome Deepfake Xception",
            family="face",
            target_cases="F",
            architecture="Xception (custom SeparableConv2d)",
            input_res="299x299 [-1,1]",
            weights_path=_hf_snapshot_file("RamadhanZome/deepfake-xception", "best_xception.pth"),
            source_repo="RamadhanZome/deepfake-xception",
            license_name="MIT",
            score_polarity="P(fake)=softmax[1]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="mesonet4",
            display_name="MesoNet-4",
            family="face",
            target_cases="F",
            architecture="Meso-4 CNN (28k params)",
            input_res="256x256 RGB",
            weights_path=str(MODELS_DIR / "face_manipulation" / "mesonet4" / "model.pth"),
            source_repo="isabelle2000/mesonet-pytorch",
            license_name="MIT",
            score_polarity="P(fake)=softmax[1]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="dima806_deepfake",
            display_name="dima806 Deepfake vs Real ViT",
            family="face",
            target_cases="F",
            architecture="ViT-Base/16 224",
            input_res="224x224 RGB",
            weights_path=_hf_snapshot_file("dima806/deepfake_vs_real_image_detection", "model.safetensors"),
            source_repo="dima806/deepfake_vs_real_image_detection",
            license_name="MIT",
            score_polarity="P(Fake)=probs[1]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="prithiv_deepfake_v2",
            display_name="prithivMLmods Deep-Fake-Detector-v2",
            family="face",
            target_cases="F",
            architecture="ViT-Base/16 224",
            input_res="224x224 RGB",
            weights_path=_hf_snapshot_file("prithivMLmods/Deep-Fake-Detector-v2-Model", "model.safetensors"),
            source_repo="prithivMLmods/Deep-Fake-Detector-v2-Model",
            license_name="Apache-2.0",
            score_polarity="P(Deepfake)=probs[1]",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="prithiv_siglip2",
            display_name="prithivMLmods Deepfake-Detect-SigLIP2",
            family="face",
            target_cases="F",
            architecture="SigLIP2 ViT-Base",
            input_res="224x224 SigLIP",
            weights_path=_hf_snapshot_file("prithivMLmods/Deepfake-Detect-Siglip2", "model.safetensors"),
            source_repo="prithivMLmods/Deepfake-Detect-Siglip2",
            license_name="Apache-2.0",
            score_polarity="P(Fake)=probs[0] (0=Fake, 1=Real)",
            produces_mask=False,
            notes="",
        ),
        # --- Localization & Manipulation Models ---
        dict(
            model_id="trufor_ph3",
            display_name="TruFor Phase 3 (CVPR 2023)",
            family="localization",
            target_cases="P,B,T,E",
            architecture="CMX + Noiseprint++ dual head",
            input_res="native dynamic <=1024",
            weights_path=str(MODELS_DIR / "partial_ai_edit" / "trufor_ph3" / "trufor.pth.tar"),
            source_repo="grip-unina/TruFor",
            license_name="CC BY-NC-SA 4.0",
            score_polarity="sigmoid(det_logit) + dense mask",
            produces_mask=True,
            notes="Note: IMD2020 is inside TruFor training/benchmark overlap (document cleanly).",
        ),
        dict(
            model_id="trufor_ph2",
            display_name="TruFor Phase 2",
            family="localization",
            target_cases="P,T",
            architecture="CMX + Noiseprint++",
            input_res="native dynamic <=1024",
            weights_path=str(MODELS_DIR / "partial_ai_edit" / "trufor_ph2" / "trufor_ph2.pth.tar"),
            source_repo="grip-unina/TruFor",
            license_name="CC BY-NC-SA 4.0",
            score_polarity="sigmoid(det_logit) + dense mask",
            produces_mask=True,
            notes="",
        ),
        dict(
            model_id="diffusionprint_trufor",
            display_name="DiffusionPrint-TruFor",
            family="localization",
            target_cases="P,B,T,E",
            architecture="64-ch Diffusion Residual CMX",
            input_res="native dynamic <=1024",
            weights_path=str(MODELS_DIR / "partial_ai_edit" / "diffusionprint_trufor" / "trufor_diffusionprint_tgif.pth"),
            source_repo="mever-team/diffusionprint",
            license_name="Apache-2.0",
            score_polarity="sigmoid(det_logit) + dense mask",
            produces_mask=True,
            notes="",
        ),
        dict(
            model_id="iid_net",
            display_name="IID-Net (Inpainting Forensics)",
            family="localization",
            target_cases="P,B,T",
            architecture="NAS + Bayar/PF",
            input_res="native <=1024",
            weights_path=str(MODELS_DIR / "partial_ai_edit" / "iid_net" / "IID_weights.pth"),
            source_repo="HighwayWu/InpaintingForensics",
            license_name="MIT",
            score_polarity="p95(loc_map) + dense mask",
            produces_mask=True,
            notes="",
        ),
        dict(
            model_id="pscc_net",
            display_name="PSCC-Net",
            family="localization",
            target_cases="P,B,T",
            architecture="Progressive Spatio-Channel HRNet",
            input_res="native <=1024",
            weights_path=str(MODELS_DIR / "partial_ai_edit" / "pscc_net" / "HRNet.pth"),
            source_repo="proteus1991/PSCC-Net",
            license_name="Apache-2.0",
            score_polarity="softmax(cls)[1] + dense mask",
            produces_mask=True,
            notes="",
        ),
        dict(
            model_id="mvss_net",
            display_name="MVSS-Net",
            family="localization",
            target_cases="T,P,B",
            architecture="ResNet-50 + Bayar + Sobel + DualAttention",
            input_res="native mult-32 <=1024",
            weights_path=str(MODELS_DIR / "traditional_manipulation" / "mvss_net" / "mvssnet_casia.pt"),
            source_repo="dong03/MVSS-Net",
            license_name="Apache-2.0",
            score_polarity="p995(seg) + dense mask",
            produces_mask=True,
            notes="",
        ),
        dict(
            model_id="mantra_net",
            display_name="ManTra-Net",
            family="localization",
            target_cases="T,P",
            architecture="IMTFE + ConvLSTM anomaly net",
            input_res="native <=512",
            weights_path=str(MODELS_DIR / "traditional_manipulation" / "mantra_net" / "MantraNetv4.pt"),
            source_repo="RonyAbecidan/ManTraNet-pytorch",
            license_name="MIT",
            score_polarity="p995(loc_map) + dense mask",
            produces_mask=True,
            notes="",
        ),
        dict(
            model_id="dinolizer_sliding",
            display_name="DinoLizer (Official 504x504 Sliding Windows)",
            family="localization",
            target_cases="P,B,T,E",
            architecture="B-Free DINOv2-reg4 LoRA sliding-window detector",
            input_res="504x504 stride-128 windows",
            weights_path=str(MODELS_DIR / "phase_b_preparation" / "dinolizer" / "dinolizer.ckpt"),
            source_repo="DinoLizer",
            license_name="Research",
            score_polarity="p99/mean window prob + spatial heatmap",
            produces_mask=True,
            notes="Fixes Phase B single-crop Resize((504,504)) mismatch.",
        ),
        dict(
            model_id="relayformer_dynamic",
            display_name="RelayFormer (Native Dynamic Padding)",
            family="localization",
            target_cases="T,P,B",
            architecture="RelayFormer image-only localization",
            input_res="A.PadIfNeeded native dynamic",
            weights_path=str(MODELS_DIR / "phase_b_preparation" / "relayformer" / "image-only.pth"),
            source_repo="Wenn11/RelayFormer",
            license_name="Research",
            score_polarity="top-1%/max mask logit (calibrated)",
            produces_mask=True,
            notes="Fixes Phase B naive 1024 resize + 0.5 cutoff bias.",
        ),
        dict(
            model_id="maskclip_20241109",
            display_name="OpenSDI MaskCLIP (2024-11-09 AttentionFusion)",
            family="localization",
            target_cases="P,B",
            architecture="MaskCLIP SD1.5 AttentionFusion",
            input_res="512x512",
            weights_path=str(STAGING_DIR / "models" / "MaskCLIP_sd15_20241109_08_53_19.pth"),
            source_repo="nebula/MaskCLIP-weights",
            license_name="Research",
            score_polarity="mask top-percent + mask map",
            produces_mask=True,
            notes="Replaces incompatible 20241103 SideCLIP ckpt that collapsed to 1.0 in Phase B.",
        ),
        # --- Multimodal / Context & VLM ---
        dict(
            model_id="clip_vit_l14",
            display_name="CLIP ViT-L/14",
            family="context",
            target_cases="C,R,W",
            architecture="CLIP ViT-Large/14",
            input_res="224x224 CLIP",
            weights_path=str(MODELS_DIR / "context_verification" / "clip_vit_l14" / "model.safetensors"),
            source_repo="openai/clip-vit-large-patch14",
            license_name="MIT",
            score_polarity="1 - scaled cosine similarity",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="clip_vit_b32",
            display_name="CLIP ViT-B/32",
            family="context",
            target_cases="C,R",
            architecture="CLIP ViT-Base/32",
            input_res="224x224 CLIP",
            weights_path=str(MODELS_DIR / "context_verification" / "clip_vit_b32" / "pytorch_model.bin"),
            source_repo="openai/clip-vit-base-patch32",
            license_name="MIT",
            score_polarity="1 - scaled cosine similarity",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="blip_itm_base",
            display_name="BLIP ITM Base COCO",
            family="context",
            target_cases="C",
            architecture="BLIP Image-Text Matching",
            input_res="384x384",
            weights_path=str(MODELS_DIR / "context_verification" / "blip_itm_base" / "pytorch_model.bin"),
            source_repo="Salesforce/blip-itm-base-coco",
            license_name="BSD-3-Clause",
            score_polarity="P(mismatch) = 1 - ITM_prob",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="vilt_b32_itm",
            display_name="ViLT-B/32 ITM COCO",
            family="context",
            target_cases="C",
            architecture="ViLT Fusion Transformer",
            input_res="384x384",
            weights_path=str(MODELS_DIR / "context_verification" / "vilt_b32_itm" / "pytorch_model.bin"),
            source_repo="dandelin/vilt-b32-finetuned-coco",
            license_name="Apache-2.0",
            score_polarity="P(mismatch) = 1 - ITM_prob",
            produces_mask=False,
            notes="",
        ),
        dict(
            model_id="qwen3_vl_4b",
            display_name="Qwen3-VL 4B Instruct (Local Ollama)",
            family="vlm",
            target_cases="W,F,P,B,E,C",
            architecture="Qwen3-VL-4B-Instruct Q4_K_M",
            input_res="native dynamic VLM",
            weights_path="ollama://qwen3-vl:4b-instruct-q4_K_M",
            source_repo="Ollama local model",
            license_name="Apache-2.0",
            status="ready",
            score_polarity="structured JSON confidence & verdict",
            produces_mask=False,
            notes="Evaluated across blind, structured forensic prompt, and context checks.",
        ),
        # --- Documented Unavailable / Gated Models (never faked) ---
        dict(
            model_id="twind",
            display_name="TwinD",
            family="face",
            target_cases="F",
            architecture="Identity-comparison face deepfake detector",
            input_res="-",
            weights_path="",
            source_repo="yermandy/TwinD",
            license_name="Gated",
            status="gated_unavailable",
            score_polarity="-",
            produces_mask=False,
            notes="HTTP 401 gated HF repository; excluded rather than bypassed.",
        ),
        dict(
            model_id="bfree_grip",
            display_name="B-Free (GRIP UNINA upstream)",
            family="whole_image",
            target_cases="W",
            architecture="B-Free",
            input_res="504x504",
            weights_path="",
            source_repo="https://www.grip.unina.it/download/prog/B-Free/",
            license_name="Research",
            status="gated_unavailable",
            score_polarity="-",
            produces_mask=False,
            notes="www.grip.unina.it timed out on network; B-Free backbone tested via DinoLizer.",
        ),
        dict(
            model_id="prl_dinov3",
            display_name="PRL (DINOv3-Large head)",
            family="whole_image",
            target_cases="W",
            architecture="DINOv3-L/16 + linear head",
            input_res="224x224",
            weights_path=str(MODELS_DIR / "phase_b_preparation" / "prl_head.safetensors"),
            source_repo="timm/vit_large_patch16_dinov3",
            license_name="Gated backbone",
            status="gated_unavailable",
            score_polarity="-",
            produces_mask=False,
            notes="prl_head.safetensors present but base timm/vit_large_patch16_dinov3 weights are gated (HTTP 401).",
        ),
    ]

    entries: list[ModelEntry] = []
    for sp in raw_specs:
        wp = sp.get("weights_path", "")
        status = sp.get("status", "")
        if not status:
            if wp.startswith("ollama://"):
                status = "ready"
            elif wp and Path(wp).exists() and Path(wp).stat().st_size > 1024:
                status = "ready"
            else:
                status = "pending_download"
        sha = file_sha256_short(wp) if not wp.startswith("ollama://") else "ollama-local"
        entries.append(
            ModelEntry(
                model_id=sp["model_id"],
                display_name=sp["display_name"],
                family=sp["family"],
                target_cases=sp["target_cases"],
                architecture=sp["architecture"],
                input_res=sp["input_res"],
                weights_path=wp,
                checkpoint_sha16=sha,
                source_repo=sp["source_repo"],
                license_name=sp["license_name"],
                status=status,
                alias_of=sp.get("alias_of", ""),
                score_polarity=sp["score_polarity"],
                produces_mask=sp["produces_mask"],
                notes=sp.get("notes", ""),
            )
        )
    if _CKPT_HASH_DISK_CACHE is not None:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        (CACHE_DIR / "ckpt_hashes.json").write_text(json.dumps(_CKPT_HASH_DISK_CACHE), encoding="utf-8")
    _INVENTORY_CACHE = entries
    return entries


def export_model_inventory(output_dir: Path) -> Path:
    entries = build_model_inventory()
    output_dir.mkdir(parents=True, exist_ok=True)
    out_csv = output_dir / "model_inventory.csv"
    with out_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(asdict(entries[0]).keys()))
        w.writeheader()
        for e in entries:
            w.writerow(asdict(e))
    return out_csv
