"""Score two pinned public checkpoints locally, without executing remote Python."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import urllib.request
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"

import numpy as np
import pandas as pd
from PIL import Image

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / ".local" / "models" / "research_spike"
MODELS = {
    "openfake": {
        "repo": "bendavidsteel/openfake-swinv2-base",
        "revision": "90837e19c45b9a49af435d35071114ba1448c239",
        "files": ("config.json", "preprocessor_config.json", "model.safetensors"),
    },
    "metaproof": {
        "repo": "1anc6/metaproof-detector",
        "revision": "a37a3e7f3169089fa42ccb2d8a1a660b4cdceee6",
        "files": ("detector.onnx",),
    },
}


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def checkpoint(name):
    spec = MODELS[name]
    repo, rev = spec["repo"], spec["revision"]
    root = CACHE / name / rev
    root.mkdir(exist_ok=True, parents=True)
    url = f"https://huggingface.co/api/models/{repo}/revision/{rev}?blobs=true"
    with urllib.request.urlopen(url,timeout=30) as response:
        blobs = {item["rfilename"]:item for item in json.load(response)["siblings"]}
    hashes = {}
    for file in spec["files"]:
        path = root/file
        item = blobs[file]
        sha = item.get("lfs",{}).get("sha256")
        if not path.is_file() or path.stat().st_size != item["size"] or (sha and digest(path)!=sha):
            pending = path.with_suffix(path.suffix+".part")
            print(f"Downloading {name}/{file} ({item['size']:,} bytes)",flush=True)
            with urllib.request.urlopen(f"https://huggingface.co/{repo}/resolve/{rev}/{file}",timeout=60) as response:
                with pending.open("wb") as stream:
                    shutil.copyfileobj(response,stream,2**20)
            if pending.stat().st_size != item["size"] or (sha and digest(pending)!=sha):
                raise ValueError(f"Artifact checksum or size mismatch: {file}")
            pending.replace(path)
        hashes[file] = digest(path)
    return root, {**spec,"sha256":hashes}


def score_openfake(weights, files):
    import torch
    from adapters import create_adapter
    from registry import ModelSpec

    spec = ModelSpec("openfake","OpenFake SwinV2","hf-image-classifier",weights,positive_label="fake")
    preferred_device = "cuda" if torch.cuda.is_available() else "cpu"
    for device in dict.fromkeys([preferred_device,"cpu"]):
        model = None
        try:
            model = create_adapter(spec,device)
            return [float(model.predict(path)["ai_score"]) for path in files], device
        except Exception as exc:
            print(f"OpenFake on {device}: {type(exc).__name__}: {exc}",flush=True)
            if device == "cpu":
                raise
        finally:
            if model is not None:
                model.close()


def metaproof_pixels(path):
    def resize_short(image, target):
        w,h = image.size
        if w <= h:
            size = (target,int(target*h/w))
        else:
            size = (int(target*w/h),target)
        return image.resize(size,Image.Resampling.BICUBIC)

    with Image.open(path) as opened:
        rgb = opened.convert("RGB")
    if min(rgb.size) > 256:
        factor = 256 / min(rgb.size)
        rgb = rgb.resize(tuple(round(side*factor) for side in rgb.size),Image.Resampling.BICUBIC)
    stream = io.BytesIO()
    rgb.save(stream,format="JPEG",quality=90)
    stream.seek(0)
    with Image.open(stream) as jpeg:
        image = resize_short(jpeg,224)
    w,h = image.size
    left,top = int(round((w-224)/2)),int(round((h-224)/2))
    image = image.crop((left,top,left+224,top+224))
    x = np.asarray(image,dtype=np.float32)/255.
    mean = np.asarray([.48145466,.4578275,.40821073],dtype=np.float32)
    std = np.asarray([.26862954,.26130258,.27577711],dtype=np.float32)
    return np.ascontiguousarray(((x-mean)/std).transpose(2,0,1))[None,...]


def score_metaproof(weights, files):
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 3
    opts.inter_op_num_threads = 1
    model = ort.InferenceSession(str(weights/"detector.onnx"),opts,providers=["CPUExecutionProvider"])
    scores = []
    for path in files:
        score, = model.run(["p_ai"],{"pixels":metaproof_pixels(path)})
        scores.append(float(score.reshape(-1)[0]))
    return scores,"cpu"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("model",choices=MODELS.keys())
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    weights, metadata = checkpoint(args.model)
    data = pd.read_csv(args.output/"features.csv",usecols=["source","view","path"])
    run = {"openfake":score_openfake,"metaproof":score_metaproof}[args.model]
    score,device = run(weights,data.path)
    if not np.isfinite(score).all() or min(score)<0 or max(score)>1:
        raise ValueError("Invalid scores")
    data[f"score_{args.model}"] = score
    data.drop(columns="path").to_csv(args.output/f"{args.model}_scores.csv",index=False)
    metadata["device"] = device
    (args.output/f"{args.model}_manifest.json").write_text(json.dumps(metadata,indent=2),encoding="utf-8")
    print(f"{args.model}: {len(score)} scores on {device}",flush=True)
