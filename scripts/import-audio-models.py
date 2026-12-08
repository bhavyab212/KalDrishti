"""Install the tested audio profiles into the existing local model manifest."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile


def install(benchmark, library, cache):
    runtime = benchmark / ".local/venv_audio/Scripts/python.exe"
    if not runtime.is_file():
        raise FileNotFoundError(f"Benchmark audio environment missing: {runtime}")
    sources = benchmark / ".local/model_sources"
    common = ["src/__init__.py", "src/data/__init__.py", "src/data/audio_io.py",
              "src/adapters/__init__.py", "src/adapters/base.py", "configs/frozen_calibration.json"]
    vad = ["src/applied/__init__.py", "src/adapters/tools_adapter.py"]
    manifest_path = library / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig")) if manifest_path.exists() else {"schema": 1, "profiles": {}}
    if manifest.get("schema") != 1:
        raise ValueError("Unsupported model library manifest.")
    profiles = manifest["profiles"]
    recipes = {
        "audioSpeech": (common + vad + ["src/adapters/pellav2_adapter.py", "src/applied/a1_speech_windows.py"], {
            "cache/r01_pellav2/pellav2_infer.py": cache / "r01_pellav2/pellav2_infer.py",
            "cache/r01_pellav2/pellav2_detector.pt": cache / "r01_pellav2/pellav2_detector.pt",
            "cache/r01_w2v_bert_2/config.json": cache / "r01_w2v_bert_2/config.json",
        }),
        "audioMusic": (common + ["src/adapters/fakeprint_adapter.py"], {
            f"cache/r07_fakeprint/{name}": cache / "r07_fakeprint" / name
            for name in ("ai_music_detector.onnx", "model.safetensors", "preprocessing_config.json")
        }),
        "audioSound": (common + ["src/adapters/envsdd_adapter.py"], {
            ".local/model_sources/envsdd/config.py": sources / "envsdd/config.py",
            ".local/model_sources/envsdd/LICENSE": sources / "envsdd/LICENSE",
            **{f".local/model_sources/envsdd/{p.relative_to(sources / 'envsdd').as_posix()}": p
               for p in (sources / "envsdd/networks").rglob("*.py")},
            "checkpoints/envsdd/ATA_beats_aasist.pth": benchmark / "checkpoints/envsdd/ATA_beats_aasist.pth",
            "cache/r09_beats/BEATs_iter3_plus_AS2M.pt": cache / "r09_beats/BEATs_iter3_plus_AS2M.pt",
        }),
        "audioSinging": (common + ["src/adapters/ctrsvdd_adapter.py"], {
            **{f".local/model_sources/ctrsvdd/{p.relative_to(sources / 'ctrsvdd').as_posix()}": p
               for p in (sources / "ctrsvdd/models").rglob("*.py")},
            ".local/model_sources/ctrsvdd/weights/lfcc_model_weights.pt":
                sources / "ctrsvdd/weights/lfcc_model_weights.pt",
        }),
        "audioPartial": (common + vad + ["src/adapters/partialspoof_adapter.py",
            "src/adapters/mms_antideepfake_adapter.py", "src/applied/a3_partial_localization.py"], {
            **{f".local/model_sources/partialspoof/{p.relative_to(sources / 'partialspoof').as_posix()}": p
               for folder in ("modules", "project-NN-Pytorch-scripts.202102")
               for p in (sources / "partialspoof" / folder).rglob("*.py")},
            "checkpoints/partialspoof_multireso/multi-reso/01/trained_network.pt":
                benchmark / "checkpoints/partialspoof_multireso/multi-reso/01/trained_network.pt",
        }),
        "audioEdits": (common + ["src/adapters/conventional_edit_adapter.py"], {}),
    }
    library.mkdir(parents=True, exist_ok=True)
    for check, (local_files, external) in recipes.items():
        files = {**{name: benchmark / name for name in local_files}, **external}
        root = library / check
        root.mkdir(exist_ok=True)
        inventory = {}
        for name, source in files.items():
            if not source.is_file():
                raise FileNotFoundError(f"{check}: missing {source}")
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            adapted = None
            if name in {"src/adapters/pellav2_adapter.py", "src/adapters/fakeprint_adapter.py",
                        "src/adapters/envsdd_adapter.py", "src/adapters/partialspoof_adapter.py",
                        "src/data/audio_io.py"}:
                adapted = source.read_text(encoding="utf-8").replace(
                    'Path.home() / ".cache" / "kaldrishti_audio_models"',
                    'Path(__file__).resolve().parents[2] / "cache"',
                ).replace("weights_only=False", "weights_only=True").replace(
                    '"ffprobe", "-v", "error", "-show_streams"',
                    '"ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe", "-show_streams"',
                ).encode("utf-8")
            if name.endswith("/beats/BEATs.py"):
                adapted = source.read_text(encoding="utf-8").replace(
                    "torch.load(cfg_path)", 'torch.load(cfg_path, map_location="cpu", weights_only=True)'
                ).encode("utf-8")
            with source.open("rb") as stream:
                digest = (hashlib.sha256(adapted) if adapted is not None
                          else hashlib.file_digest(stream, "sha256")).hexdigest()
            if target.exists():
                with target.open("rb") as stream:
                    unchanged = hashlib.file_digest(stream, "sha256").hexdigest() == digest
            else:
                unchanged = False
            if not unchanged:
                if adapted is None:
                    shutil.copyfile(source, target)
                else:
                    target.write_bytes(adapted)
            inventory[name] = digest
        profiles[check] = {"root": str(root), "runtime": str(runtime), "files": inventory}
        print(f"{check}: {len(inventory)} pinned files", flush=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=library, delete=False) as stream:
        json.dump(manifest, stream, indent=2)
        staged_manifest = Path(stream.name)
    staged_manifest.replace(manifest_path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--benchmark", type=Path, default=Path(r"D:\KalDrishti\audio_testing_and_scoring"))
    parser.add_argument("--library", type=Path, default=Path(__file__).resolve().parents[1] / "model-library")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache/kaldrishti_audio_models")
    args = parser.parse_args()
    install(args.benchmark.resolve(), args.library.resolve(), args.cache.resolve())
