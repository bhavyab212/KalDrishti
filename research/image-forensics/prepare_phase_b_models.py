"""Download pinned public checkpoints for the Phase B inventory."""
import hashlib
import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from huggingface_hub import HfApi, hf_hub_download

ROOT = Path(__file__).parent / ".local" / "models" / "phase_b_preparation"
ITEMS = {
    "relayformer": ("Wenn11/RelayFormer", ["image-only.pth"]),
    "dfd_hr": ("vector-institute/mars-dfd-hr", ["model.safetensors", "config.yaml", "README.md"]),
    "gapl": ("AbyssLumine/GAPL", ["checkpoint.pt", "stage1.pt", "README.md"]),
    "fsfm": ("Wolowolo/fsfm-3c", ["finetuned_models/FF++_c23_32frames/checkpoint-min_val_loss.pth", "finetuned_models/FF++_c23_32frames/README.md"]),
    "twind": ("yermandy/TwinD", ["TwinD.safetensors", "scrfd_10g.pth", "README.md"]),
    "maskclip": ("nebula/MaskCLIP-weights", ["MaskCLIP_sd15_20241103_17_45_16.pth", "README.md"]),
}


def fetch(item):
    name, (repo, files) = item
    result = {"model": name, "repository": repo, "files": [], "status": "incomplete"}
    try:
        revision = HfApi().model_info(repo).sha
        result["revision"] = revision
        for filename in files:
            try:
                path = Path(hf_hub_download(repo, filename, revision=revision, local_dir=ROOT / name))
                digest = hashlib.sha256()
                with path.open("rb") as stream:
                    for block in iter(lambda: stream.read(1024 * 1024), b""):
                        digest.update(block)
                result["files"].append({"name": filename, "path": str(path), "bytes": path.stat().st_size, "sha256": digest.hexdigest()})
            except Exception as error:
                result["files"].append({"name": filename, "error": str(error)})
        if all("sha256" in file for file in result["files"]):
            result["status"] = "downloaded; adapter and inference unverified"
    except Exception as error:
        result["error"] = str(error)
    return result


if __name__ == "__main__":
    ROOT.mkdir(parents=True, exist_ok=True)
    results = []
    with ThreadPoolExecutor(max_workers=3) as executor:
        for future in as_completed([executor.submit(fetch, item) for item in ITEMS.items()]):
            result = future.result()
            results.append(result)
            (ROOT / "download_manifest.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
            print(result["model"], result["status"], flush=True)
