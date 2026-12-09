"""Small JSON-lines worker for the isolated, locally installed Smaug model."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path


def emit(payload: dict[str, object]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--device", choices=["cpu", "cuda"], required=True)
    parser.add_argument("--crops", choices=["1", "3"], default="3")
    args = parser.parse_args()

    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    model_dir = Path(args.model_dir).resolve(strict=True)
    sys.path.insert(0, str(model_dir))
    from smaug_image_detect import SmaugImageDetect

    detector = SmaugImageDetect.from_pretrained(str(model_dir), device=args.device)
    crops = int(args.crops)
    emit({"ready": True, "device": args.device, "crops": crops})
    for line in sys.stdin:
        try:
            request = json.loads(line)
            if request.get("command") == "close":
                emit({"closed": True})
                break
            started = time.perf_counter()
            score = detector(str(request["path"]), crops=crops)
            vram_mb = 0.0
            if args.device == "cuda":
                import torch
                vram_mb = round(torch.cuda.max_memory_allocated() / (1024 * 1024), 1)
            emit({
                "ai_score": float(score),
                "inference_ms": round((time.perf_counter() - started) * 1000.0, 3),
                "peak_vram_mb": vram_mb,
            })
        except Exception as exc:
            emit({"error": f"{type(exc).__name__}: {exc}"})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
