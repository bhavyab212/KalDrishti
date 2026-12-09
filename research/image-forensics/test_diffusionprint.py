import sys
import os
import time
from pathlib import Path
import torch
import numpy as np
from PIL import Image

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
TRUFOR_IMPL = REPO_ROOT / "models_impl" / "trufor"
if str(TRUFOR_IMPL) not in sys.path:
    sys.path.insert(0, str(TRUFOR_IMPL))

from config import _C as config
from models.cmx.builder_np_conf import myEncoderDecoder as confcmx

yaml_path = TRUFOR_IMPL / "trufor.yaml"
config.defrost()
config.merge_from_file(str(yaml_path))
config.MODEL.EXTRA.NP_OUT_CHANNELS = 64
config.freeze()

device = "cuda:0" if torch.cuda.is_available() else "cpu"
print(f"Testing DiffusionPrint-TruFor on device: {device}")

weights_path = REPO_ROOT / ".local" / "models" / "partial_ai_edit" / "diffusionprint_trufor" / "trufor_diffusionprint_tgif.pth"
checkpoint = torch.load(weights_path, map_location=device, weights_only=False)

state = checkpoint.get("state_dict", checkpoint.get("model", checkpoint))
cleaned_state = {k[len("module."):] if k.startswith("module.") else k: v for k, v in state.items()}

if "cuda" in device:
    torch.cuda.reset_peak_memory_stats()
    torch.cuda.empty_cache()

model = confcmx(cfg=config)
res = model.load_state_dict(cleaned_state, strict=True)
print("Load state dict successful!", res)

model = model.to(device).eval()

# Sample image
sample_img_path = list((REPO_ROOT / "datasets" / "partial_ai_edit" / "images").glob("*.jpg"))[0]
with Image.open(sample_img_path) as im:
    rgb = im.convert("RGB")
    tensor = torch.from_numpy(np.array(rgb)).permute(2, 0, 1).float() / 255.0
    tensor = tensor.unsqueeze(0).to(device)

start = time.perf_counter()
with torch.no_grad():
    pred, conf, det, npp = model(tensor)
elapsed = time.perf_counter() - start

loc_map = torch.softmax(pred.squeeze(0), dim=0)[1].cpu().numpy()
score = torch.sigmoid(det).item() if det is not None else float(loc_map.mean())

print(f"Inference elapsed: {elapsed*1000:.2f} ms")
print(f"Localization map shape: {loc_map.shape}, range: [{loc_map.min():.4f}, {loc_map.max():.4f}]")
print(f"Anomaly score: {score:.4f}")

if "cuda" in device:
    peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024)
    print(f"Peak VRAM allocated: {peak_vram:.2f} MiB")
