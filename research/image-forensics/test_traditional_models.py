"""Test and verify all four traditional manipulation models on CUDA:
1. TruFor Phase 3 (trufor_ph3)
2. PSCC-Net (pscc_net)
3. MVSS-Net (mvss_net)
4. ManTra-Net (mantra_net)
"""

import gc
import hashlib
import os
import sys
import time
from pathlib import Path
import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
MODELS_DIR = REPO_ROOT / ".local" / "models" / "traditional_manipulation"
DATASET_DIR = REPO_ROOT / "datasets" / "traditional_manipulation"
IMAGES_DIR = DATASET_DIR / "images"

TRUFOR_IMPL = REPO_ROOT / "models_impl" / "trufor"
PSCC_IMPL = REPO_ROOT / "models_impl" / "pscc_net"
MVSS_IMPL = REPO_ROOT / "models_impl" / "mvss_net"
MANTRA_IMPL = REPO_ROOT / "models_impl" / "mantra_net"

DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"


def clean_state(raw):
    s = raw.get("state_dict", raw.get("model", raw)) if isinstance(raw, dict) else raw
    return {k[len("module."):] if k.startswith("module.") else k: v for k, v in s.items()}


def activate_impl_env(target_dir: Path):
    for mod in list(sys.modules.keys()):
        for prefix in ["models", "utils", "config", "mvssnet", "mantranet"]:
            if mod == prefix or mod.startswith(f"{prefix}."):
                del sys.modules[mod]
                break
    for p in [str(TRUFOR_IMPL), str(PSCC_IMPL), str(MVSS_IMPL), str(MANTRA_IMPL)]:
        if p in sys.path:
            sys.path.remove(p)
    sys.path.insert(0, str(target_dir))


def test_trufor_ph3(sample_img_path: Path):
    print("\n--- Testing 1/4: TruFor Phase 3 ---")
    activate_impl_env(TRUFOR_IMPL)
    from config import _C as config
    from models.cmx.builder_np_conf import myEncoderDecoder as confcmx

    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()

    yaml_path = TRUFOR_IMPL / "trufor.yaml"
    config.defrost()
    config.merge_from_file(str(yaml_path))
    config.MODEL.EXTRA.NP_OUT_CHANNELS = 1
    config.freeze()

    model = confcmx(cfg=config)
    weights_path = MODELS_DIR / "trufor_ph3" / "trufor.pth.tar"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    model.load_state_dict(clean_state(ckpt), strict=True)
    model = model.to(DEVICE).eval()
    load_time = time.time() - t0
    params = sum(p.numel() for p in model.parameters()) / 1e6

    # TruFor expects RGB float tensor in [0, 1]
    with Image.open(sample_img_path) as im:
        rgb = im.convert("RGB")
    arr = np.array(rgb)
    tensor = torch.from_numpy(arr).permute(2, 0, 1).float() / 255.0
    tensor = tensor.unsqueeze(0).to(DEVICE)

    t1 = time.time()
    with torch.no_grad():
        outputs = model(tensor)
        loc_prob = torch.softmax(outputs[0], dim=1)[0, 1]
        loc_map = loc_prob.cpu().numpy()
        det = outputs[2]
        score = torch.sigmoid(det).item() if det is not None else float(loc_map.mean())
    latency = (time.time() - t1) * 1000
    peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024)

    print(f"Loaded in {load_time:.2f}s | Params: {params:.2f}M | Peak VRAM: {peak_vram:.1f} MiB")
    print(f"Inference latency: {latency:.1f}ms | Score: {score:.4f} | LocMap shape: {loc_map.shape}, range: [{loc_map.min():.3f}, {loc_map.max():.3f}]")
    assert peak_vram < 5500, f"Peak VRAM {peak_vram} exceeded 5500 MiB!"
    del model, ckpt, tensor, outputs
    gc.collect()
    torch.cuda.empty_cache()
    return True


def test_pscc_net(sample_img_path: Path):
    print("\n--- Testing 2/4: PSCC-Net ---")
    activate_impl_env(PSCC_IMPL)
    from models.seg_hrnet import get_seg_model
    from models.seg_hrnet_config import get_hrnet_cfg
    from models.NLCDetection import NLCDetection
    from models.detection_head import DetectionHead
    from utils.config import get_pscc_args

    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()

    args = get_pscc_args()
    fe_net = get_seg_model(get_hrnet_cfg()).eval().to(DEVICE)
    fe_path = MODELS_DIR / "pscc_net" / "HRNet.pth"
    fe_net.load_state_dict(clean_state(torch.load(fe_path, map_location=DEVICE, weights_only=False)))

    seg_net = NLCDetection(args).eval().to(DEVICE)
    seg_path = MODELS_DIR / "pscc_net" / "NLCDetection.pth"
    seg_net.load_state_dict(clean_state(torch.load(seg_path, map_location=DEVICE, weights_only=False)))

    cls_net = DetectionHead(args).eval().to(DEVICE)
    cls_path = MODELS_DIR / "pscc_net" / "DetectionHead.pth"
    cls_net.load_state_dict(clean_state(torch.load(cls_path, map_location=DEVICE, weights_only=False)))

    load_time = time.time() - t0
    params = (sum(p.numel() for p in fe_net.parameters()) +
              sum(p.numel() for p in seg_net.parameters()) +
              sum(p.numel() for p in cls_net.parameters())) / 1e6

    with Image.open(sample_img_path) as im:
        rgb = im.convert("RGB")
        w, h = rgb.size
    arr = np.array(rgb)
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    norm = (arr.astype(np.float32) / 255.0 - mean) / std
    tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)

    t1 = time.time()
    with torch.no_grad():
        feat = fe_net(tensor)
        pred_mask = seg_net(feat)[0]
        loc_map = torch.sigmoid(pred_mask)[0, 0].cpu().numpy()
        pred_logit = cls_net(feat)
        score = F.softmax(pred_logit, dim=1)[0, 1].item()
    latency = (time.time() - t1) * 1000
    peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024)

    print(f"Loaded in {load_time:.2f}s | Params: {params:.2f}M | Peak VRAM: {peak_vram:.1f} MiB")
    print(f"Inference latency: {latency:.1f}ms | Score: {score:.4f} | LocMap shape: {loc_map.shape}, range: [{loc_map.min():.3f}, {loc_map.max():.3f}]")
    assert peak_vram < 5500, f"Peak VRAM {peak_vram} exceeded 5500 MiB!"
    del fe_net, seg_net, cls_net, tensor, feat
    gc.collect()
    torch.cuda.empty_cache()
    return True


def test_mvss_net(sample_img_path: Path):
    print("\n--- Testing 3/4: MVSS-Net ---")
    activate_impl_env(MVSS_IMPL)
    from mvssnet import get_mvss

    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()

    model = get_mvss(backbone='resnet50', pretrained_base=False, nclass=1, sobel=True, constrain=True, n_input=3)
    weights_path = MODELS_DIR / "mvss_net" / "mvssnet_casia.pt"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    state = clean_state(ckpt)
    model.load_state_dict(state, strict=True)
    model = model.to(DEVICE).eval()

    load_time = time.time() - t0
    params = sum(p.numel() for p in model.parameters()) / 1e6

    with Image.open(sample_img_path) as im:
        rgb = im.convert("RGB")
    arr = np.array(rgb)
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    norm = (arr.astype(np.float32) / 255.0 - mean) / std
    tensor = torch.from_numpy(norm).permute(2, 0, 1).unsqueeze(0).float().to(DEVICE)

    t1 = time.time()
    with torch.no_grad():
        edge, outputs = model(tensor)
        seg = torch.sigmoid(outputs).squeeze().cpu().numpy()
        score = float(seg.max())
    latency = (time.time() - t1) * 1000
    peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024)

    print(f"Loaded in {load_time:.2f}s | Params: {params:.2f}M | Peak VRAM: {peak_vram:.1f} MiB")
    print(f"Inference latency: {latency:.1f}ms | Score: {score:.4f} | LocMap shape: {seg.shape}, range: [{seg.min():.3f}, {seg.max():.3f}]")
    assert peak_vram < 5500, f"Peak VRAM {peak_vram} exceeded 5500 MiB!"
    del model, ckpt, tensor, outputs, edge
    gc.collect()
    torch.cuda.empty_cache()
    return True


def test_mantra_net(sample_img_path: Path):
    print("\n--- Testing 4/4: ManTra-Net ---")
    activate_impl_env(MANTRA_IMPL)
    from mantranet import MantraNet

    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()

    model = MantraNet(device=DEVICE)
    weights_path = MODELS_DIR / "mantra_net" / "MantraNetv4.pt"
    ckpt = torch.load(weights_path, map_location=DEVICE, weights_only=False)
    state = clean_state(ckpt)
    model.load_state_dict(state, strict=True)
    model = model.to(DEVICE).eval()

    load_time = time.time() - t0
    params = sum(p.numel() for p in model.parameters()) / 1e6

    with Image.open(sample_img_path) as im:
        rgb = im.convert("RGB")
    np_img = np.array(rgb).astype(np.float32)
    tensor = torch.from_numpy(np_img).unsqueeze(0).permute(0, 3, 1, 2).to(DEVICE)

    t1 = time.time()
    with torch.no_grad():
        out = model(tensor)
        loc_map = out.squeeze().cpu().numpy()
        score = float(loc_map.max())
    latency = (time.time() - t1) * 1000
    peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024)

    print(f"Loaded in {load_time:.2f}s | Params: {params:.2f}M | Peak VRAM: {peak_vram:.1f} MiB")
    print(f"Inference latency: {latency:.1f}ms | Score: {score:.4f} | LocMap shape: {loc_map.shape}, range: [{loc_map.min():.3f}, {loc_map.max():.3f}]")
    assert peak_vram < 5500, f"Peak VRAM {peak_vram} exceeded 5500 MiB!"
    del model, ckpt, tensor, out
    gc.collect()
    torch.cuda.empty_cache()
    return True


if __name__ == "__main__":
    sample = next(IMAGES_DIR.glob("*.png"))
    print(f"Testing models on sample image: {sample.name}")
    test_trufor_ph3(sample)
    test_pscc_net(sample)
    test_mvss_net(sample)
    test_mantra_net(sample)
    print("\n>>> ALL FOUR TRADITIONAL MANIPULATION MODELS PASSED LOCAL CUDA VERIFICATION! <<<")
