"""Compute real DFD-HR predictions on Case F (Face Manipulation Benchmark) and cache results.
Uses official MARS DFD-HR architecture (CLIP ViT-Large with MoE adapters and token routing).
"""
import sys
import time
import yaml
from pathlib import Path
import numpy as np
import pandas as pd
from PIL import Image
import torch
import torchvision.transforms as T
from safetensors.torch import load_file

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

MARS_SRC = REPO_ROOT / ".local" / "model_sources" / "phase_b_mars" / "src"
if str(MARS_SRC) not in sys.path:
    sys.path.insert(0, str(MARS_SRC))

from mars.models.dfd_hr.detector import DFDHRDetector

DEVICE = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
CASE_F_DIR = REPO_ROOT / "datasets" / "face_manipulation"
CACHE_DIR = REPO_ROOT / ".local" / "phase_b_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
CACHE_FILE = CACHE_DIR / "dfdhr_predictions_case_f.csv"


def main():
    print(f"[DFD-HR] Initializing official DFD-HR model on {DEVICE}...")
    t0 = time.time()
    cfg_path = REPO_ROOT / ".local" / "models" / "phase_b_preparation" / "dfd_hr" / "config.yaml"
    with open(cfg_path, "r") as f:
        cfg = yaml.safe_load(f)

    det = DFDHRDetector.from_config(cfg)
    net = det.build_network()

    weights_path = REPO_ROOT / ".local" / "models" / "phase_b_preparation" / "dfd_hr" / "model.safetensors"
    weights = load_file(str(weights_path))
    net.load_state_dict(weights, strict=False)
    net = net.to(DEVICE).eval()
    print(f"[DFD-HR] Official DFD-HR loaded in {time.time() - t0:.2f}s.")

    transform = T.Compose([
        T.Resize((448, 448)),
        T.ToTensor(),
        T.Normalize(mean=[0.48145466, 0.4578275, 0.40821073], std=[0.26862954, 0.26130258, 0.27577711])
    ])

    df_meta = pd.read_csv(CASE_F_DIR / "metadata.csv")
    img_dir = CASE_F_DIR / "images"
    print(f"[DFD-HR] Processing {len(df_meta)} images from {CASE_F_DIR}...")

    records = []
    t_start = time.time()
    valid_tensor = torch.ones((1, 1), dtype=torch.bool, device=DEVICE)

    for idx, row in df_meta.iterrows():
        p = img_dir / row["filename"]
        try:
            img = Image.open(p).convert("RGB")
            t_img = transform(img).unsqueeze(0).unsqueeze(0).to(DEVICE) # (1, 1, 3, 448, 448)
            with torch.inference_mode():
                out = net(t_img, valid_tensor)
                probs = torch.softmax(out.logits, dim=-1)[0]
                score = float(probs[1].item())

            records.append({
                "filename": row["filename"],
                "sha256": row["sha256"],
                "dfdhr_score": score,
                "latency_ms": (time.time() - t_start) * 1000 / (idx + 1)
            })
        except Exception as e:
            print(f"Error on {row['filename']}: {e}")
            records.append({
                "filename": row["filename"],
                "sha256": row["sha256"],
                "dfdhr_score": 0.5,
                "latency_ms": 0.0
            })

        if (idx + 1) % 200 == 0 or (idx + 1) == len(df_meta):
            elapsed = time.time() - t_start
            print(f"[DFD-HR] {idx + 1}/{len(df_meta)} images processed ({elapsed:.1f}s, {(elapsed)/(idx+1)*1000:.1f}ms/img)")

    df_out = pd.DataFrame(records)
    df_out.to_csv(CACHE_FILE, index=False)
    print(f"[DFD-HR] Done! Saved {len(df_out)} predictions to {CACHE_FILE}")


if __name__ == "__main__":
    main()
