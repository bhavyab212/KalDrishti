"""Download pinned KalDrishti image checkpoints and write a portable local manifest."""
import argparse
import hashlib
import json
import re
import shutil
import tempfile
from pathlib import Path, PurePosixPath
from urllib.parse import quote, urlsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
QUICK = ("screen", "detectra", "commfor")


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def provision_file(path, url, expected, verify_only):
    if path.is_file() and digest(path) == expected:
        print(f"Verified {path.name}", flush=True)
        return
    if verify_only:
        raise ValueError(f"Missing file or SHA-256 mismatch: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {path.name}", flush=True)
    with tempfile.TemporaryDirectory(prefix=".download-", dir=path.parent) as directory:
        temp = Path(directory) / "model-part"
        with urlopen(url, timeout=90) as response, temp.open("xb") as output:
            if urlsplit(response.geturl()).scheme != "https":
                raise ValueError("The download was redirected outside HTTPS.")
            shutil.copyfileobj(response, output, 1024 * 1024)
        if digest(temp) != expected:
            raise ValueError(f"Model SHA-256 mismatch: {url}")
        temp.replace(path)


def update_manifest(destination, profiles):
    target = destination / "manifest.json"
    existing = {"schema": 1, "profiles": {}}
    if target.is_file():
        existing = json.loads(target.read_text(encoding="utf-8-sig"))
        if existing.get("schema") != 1 or not isinstance(existing.get("profiles"), dict):
            raise ValueError(f"Existing manifest is incompatible: {target}")
    existing["profiles"].update(profiles)
    with tempfile.TemporaryDirectory(prefix=".manifest-", dir=destination) as directory:
        staged = Path(directory) / "manifest.json"
        staged.write_text(json.dumps(existing, indent=2) + "\n", encoding="utf-8")
        staged.replace(target)
    print(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--destination", type=Path, default=ROOT / "model-library")
    parser.add_argument("--python", type=Path, default=ROOT / ".venv-models/Scripts/python.exe")
    parser.add_argument("--smaug-python", type=Path, default=ROOT / ".venv-smaug/Scripts/python.exe")
    parser.add_argument("--scope", choices=("quick", "synthesis"), default="quick")
    parser.add_argument("--verify-only", action="store_true", help="Use cached files and make no network requests.")
    args = parser.parse_args()
    data = json.loads((Path(__file__).parent / "model-catalog.json").read_text(encoding="utf-8"))
    catalog = data["profiles"]
    destination = args.destination.resolve()
    runtimes = {"models": args.python.resolve(), "smaug": args.smaug_python.resolve()}
    for runtime in runtimes.values():
        if not runtime.is_file():
            parser.error(f"Missing interpreter: {runtime}. Run setup-models.ps1 first.")
    profiles = {}
    for name in QUICK if args.scope == "quick" else catalog:
        profile = catalog[name]
        print(f"Preparing {name}: {profile['repo']} ({profile['license']})", flush=True)
        folder = destination / name
        for relative, expected in profile["files"].items():
            parts = relative.split("/")
            if any(not re.fullmatch(r"[A-Za-z0-9_.-]+", part) or part in (".", "..") for part in parts):
                raise ValueError(f"Unsupported catalog file path: {relative}")
            path = folder.joinpath(*PurePosixPath(relative).parts)
            if not path.resolve().is_relative_to(folder) or folder.resolve() != folder:
                raise ValueError(f"Unexpected link in the model library: {path}")
            url = f"https://huggingface.co/{profile['repo']}/resolve/{profile['revision']}/{quote(relative)}"
            provision_file(path, url, expected, args.verify_only)
        profiles[name] = {"root": str(folder), "runtime": str(runtimes[profile["runtime"]]), "files": profile["files"]}
    update_manifest(destination, profiles)


if __name__ == "__main__":
    main()
