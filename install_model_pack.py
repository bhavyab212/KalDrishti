"""Provision one reviewed KalDrishti image pack. This does not execute pack code."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
from urllib.parse import urlsplit
from urllib.request import urlopen
from zipfile import ZipFile

HASH = re.compile(r"[0-9a-f]{64}\Z")
PROFILES = {"screen", "swin", "detectra", "commfor", "dima", "generative", "tamper", "mvss", "sbi", "faces", "openfake", "spai", "gend"}
LIMIT = 40 * 1024**3


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def safe_name(name):
    parts = name.split("/")
    if any(not re.fullmatch(r"[A-Za-z0-9_.-]+", part) or part in {".", ".."} or part.endswith(".")
           or re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", part)
           for part in parts):
        raise ValueError(f"Unsafe archive path: {name!r}")
    return name


def copy_download(url, output):
    if urlsplit(url).scheme != "https":
        raise ValueError("Supply an HTTPS asset URL or a local ZIP.")
    with urlopen(url, timeout=60) as response, output.open("wb") as target:
        if urlsplit(response.geturl()).scheme != "https":
            raise ValueError("The asset was redirected outside HTTPS.")
        size = 0
        for chunk in iter(lambda: response.read(1024 * 1024), b""):
            size += len(chunk)
            if size > LIMIT:
                raise ValueError("Model pack download exceeds the size limit.")
            target.write(chunk)


def provision(archive, stage, final, python, smaug_python):
    with ZipFile(archive) as pack:
        members = {}
        seen = set()
        for info in pack.infolist():
            name = safe_name(info.filename.rstrip("/"))
            if name.casefold() in seen or stat.S_ISLNK(info.external_attr >> 16):
                raise ValueError("Duplicate name or symlink in model pack.")
            seen.add(name.casefold())
            if not info.is_dir():
                members[name] = info
        if sum(member.file_size for member in members.values()) > min(LIMIT, shutil.disk_usage(stage).free):
            raise ValueError("Model pack exceeds available disk space or the expansion limit.")
        index = members.get("pack-manifest.json")
        if index is None or index.file_size > 1024 * 1024:
            raise ValueError("Missing or oversized pack-manifest.json.")
        raw = json.loads(pack.read(index))
        profiles = raw["profiles"]
        if raw["schema"] != 1 or not profiles or set(profiles) - PROFILES:
            raise ValueError("Unsupported pack schema or profile.")
        output = {"schema": 1, "profiles": {}}
        consumed = {"pack-manifest.json"}
        for name, profile in profiles.items():
            root = safe_name(profile["folder"])
            if root in {"manifest.json", "pack-manifest.json"} or "/" in root or not profile["files"]:
                raise ValueError("Each profile needs one top-level folder and a nonempty file map.")
            runtime = smaug_python if name == "screen" else python
            output["profiles"][name] = {"root": str(final / root), "runtime": str(runtime), "files": profile["files"]}
            for relative, expected in profile["files"].items():
                key = f"{root}/{safe_name(relative)}"
                if not HASH.fullmatch(expected) or key not in members or key in consumed:
                    raise ValueError(f"Invalid or missing member: {key}")
                target = stage / key
                target.parent.mkdir(parents=True, exist_ok=True)
                with pack.open(members[key]) as source, target.open("xb") as dest:
                    shutil.copyfileobj(source, dest, 1024 * 1024)
                if sha256(target) != expected:
                    raise ValueError(f"File digest mismatch: {key}")
                consumed.add(key)
        if consumed != set(members):
            raise ValueError("Pack contains unlisted files. List every redistributed file in the inventory.")
    (stage / "manifest.json").write_text(json.dumps(output, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--destination", required=True, type=Path)
    parser.add_argument("--python", required=True, type=Path)
    parser.add_argument("--smaug-python", required=True, type=Path)
    args = parser.parse_args()
    final = args.destination.resolve()
    if final.exists():
        parser.error("Use a new destination for each verified pack.")
    expected = args.sha256.strip().lower()
    if not HASH.fullmatch(expected):
        parser.error("Provide the published SHA-256 digest (64 hex characters).")
    if not args.python.is_file() or not args.smaug_python.is_file():
        parser.error("Provide existing Python executables for the two model runtimes.")
    final.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".model-pack-", dir=final.parent) as work:
        stage = Path(work) / "verified"
        stage.mkdir()
        archive = Path(args.source)
        if not archive.is_file():
            archive = Path(work) / "download.zip"
            copy_download(args.source, archive)
        if sha256(archive) != expected:
            parser.error("Archive SHA-256 mismatch.")
        provision(archive, stage, final, args.python.resolve(), args.smaug_python.resolve())
        os.rename(stage, final)
    print(final / "manifest.json")


if __name__ == "__main__":
    main()
