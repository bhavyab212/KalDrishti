"""Local image-folder scanning and duplicate-aware dataset preparation."""

from __future__ import annotations

import hashlib
import random
import warnings
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from PIL import Image, UnidentifiedImageError


IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".jfif", ".png", ".webp", ".bmp", ".tif", ".tiff", ".gif"}
Image.MAX_IMAGE_PIXELS = 100_000_000


@dataclass
class ImageRecord:
    path: str
    label: int  # 1 = AI-generated, 0 = real
    label_name: str
    sha256: str
    size_bytes: int
    width: int
    height: int
    image_format: str
    source_group: str


@dataclass
class SkippedRecord:
    path: str
    label_name: str
    reason: str


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _source_group(root: Path, path: Path) -> str:
    relative_parent = path.parent.relative_to(root)
    return relative_parent.parts[0] if relative_parent.parts else "(root)"


def _scan_class(
    folder_value: str,
    label: int,
    label_name: str,
    *,
    limit: int | None = None,
    seed: int = 0,
) -> tuple[list[ImageRecord], list[SkippedRecord], int]:
    root = Path(folder_value).expanduser().resolve(strict=True)
    if not root.is_dir():
        raise ValueError(f"{label_name} folder is not a directory: {root}")
    records: list[ImageRecord] = []
    skipped: list[SkippedRecord] = []
    candidates = sorted(path for path in root.rglob("*") if path.is_file() and not path.is_symlink() and path.suffix.lower() in IMAGE_EXTENSIONS)
    if not candidates:
        raise ValueError(f"No supported image files found under {label_name} folder: {root}")
    candidate_count = len(candidates)
    if limit is not None and candidate_count > limit:
        candidates = sorted(random.Random(seed).sample(candidates, limit), key=lambda path: str(path).casefold())

    for path in candidates:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(path) as image:
                    image.verify()
                with Image.open(path) as image:
                    image.load()
                    if getattr(image, "n_frames", 1) > 1:
                        raise ValueError("animated images are outside the still-image evaluation scope")
                    width, height = image.size
                    image_format = image.format or path.suffix.lstrip(".").upper()
            if width < 1 or height < 1:
                raise ValueError("empty image dimensions")
            records.append(
                ImageRecord(
                    path=str(path),
                    label=label,
                    label_name=label_name,
                    sha256=_sha256(path),
                    size_bytes=path.stat().st_size,
                    width=width,
                    height=height,
                    image_format=image_format,
                    source_group=_source_group(root, path),
                )
            )
        except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
            skipped.append(SkippedRecord(str(path), label_name, f"image validation failed: {exc}"))
    return records, skipped, candidate_count


def prepare_dataset(
    ai_folder: str,
    real_folder: str,
    limit_per_class: int | None = None,
    seed: int = 20261121,
) -> tuple[list[ImageRecord], list[SkippedRecord], dict[str, Any]]:
    if limit_per_class is not None and limit_per_class < 1:
        raise ValueError("limit_per_class must be at least 1")
    ai_records, skipped_ai, ai_candidate_count = _scan_class(
        ai_folder, 1, "ai_generated", limit=limit_per_class, seed=seed + 1
    )
    real_records, skipped_real, real_candidate_count = _scan_class(
        real_folder, 0, "real", limit=limit_per_class, seed=seed + 2
    )
    skipped = skipped_ai + skipped_real

    # Remove repeated byte-identical files so duplicates cannot inflate a score.
    by_digest: dict[str, list[ImageRecord]] = {}
    for record in ai_records + real_records:
        by_digest.setdefault(record.sha256, []).append(record)
    unique: list[ImageRecord] = []
    cross_label_conflicts = 0
    same_label_duplicates = 0
    for group in by_digest.values():
        labels = {item.label for item in group}
        if len(labels) > 1:
            cross_label_conflicts += len(group)
            for item in group:
                skipped.append(SkippedRecord(item.path, item.label_name, "identical file bytes occur in both classes; excluded from scoring"))
            continue
        group.sort(key=lambda item: item.path.casefold())
        unique.append(group[0])
        for duplicate in group[1:]:
            same_label_duplicates += 1
            skipped.append(SkippedRecord(duplicate.path, duplicate.label_name, f"duplicate bytes of {group[0].path}; duplicate excluded"))

    ai_unique = [item for item in unique if item.label == 1]
    real_unique = [item for item in unique if item.label == 0]
    before_limit = {"ai_generated": len(ai_unique), "real": len(real_unique)}
    records = sorted(ai_unique + real_unique, key=lambda item: (item.label, item.path.casefold()))
    counts = {"ai_generated": len(ai_unique), "real": len(real_unique)}
    if not records or not ai_unique or not real_unique:
        raise ValueError(f"Need at least one valid, unique image in each class after duplicate handling. Current counts: {counts}")
    audit = {
        "input_counts_after_validation_before_dedup": {"ai_generated": len(ai_records), "real": len(real_records)},
        "unique_counts_before_limit": before_limit,
        "evaluated_counts": counts,
        "skipped_file_count": len(skipped),
        "cross_label_duplicate_count": cross_label_conflicts,
        "same_label_duplicate_count": same_label_duplicates,
        "sampling_limit_per_class": limit_per_class,
        "sampling_seed": seed,
        "sampling_method": (
            "seeded file-path sample before image validation and hashing; duplicate checks apply within the sample"
            if limit_per_class is not None
            else "all candidate images validated and hashed before scoring"
        ),
        "candidate_file_counts": {"ai_generated": ai_candidate_count, "real": real_candidate_count},
        "sampled_file_counts_before_validation": {
            "ai_generated": min(ai_candidate_count, limit_per_class) if limit_per_class is not None else ai_candidate_count,
            "real": min(real_candidate_count, limit_per_class) if limit_per_class is not None else real_candidate_count,
        },
    }
    return records, skipped, audit


def record_dict(record: ImageRecord | SkippedRecord) -> dict[str, Any]:
    return asdict(record)
