"""Deterministic group-isolated train/dev/calibration/holdout/external split assignment."""

from __future__ import annotations

import collections
import csv
import hashlib
from pathlib import Path
from typing import Any


class _UnionFind:
    def __init__(self, n: int) -> None:
        self.parent = list(range(n))

    def find(self, x: int) -> int:
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra


def assign_splits(rows: list[dict[str, Any]], seed: int = 42) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Assign dev (45%), cal (20%), holdout (35%) with strict source_group_id + SHA-256 isolation.

    Rows marked split_hint == 'external' keep 'external' unless linked via group/sha to an internal asset,
    in which case the linked cluster is audited and locked consistently.
    """
    n = len(rows)
    uf = _UnionFind(n)

    by_group: dict[str, int] = {}
    by_sha: dict[str, int] = {}
    by_ref: dict[str, int] = {}

    for idx, r in enumerate(rows):
        g = str(r.get("source_group_id") or r["uid"])
        if g in by_group:
            uf.union(idx, by_group[g])
        else:
            by_group[g] = idx

        sha = str(r.get("sha256") or "")
        if sha:
            if sha in by_sha:
                uf.union(idx, by_sha[sha])
            else:
                by_sha[sha] = idx

        ref = str(r.get("reference_path") or "")
        if ref:
            rkey = f"ref::{Path(ref).name}"
            if rkey in by_ref:
                uf.union(idx, by_ref[rkey])
            else:
                by_ref[rkey] = idx

    clusters: dict[int, list[int]] = collections.defaultdict(list)
    for idx in range(n):
        clusters[uf.find(idx)].append(idx)

    cluster_split: dict[int, str] = {}
    for root, member_idxs in sorted(clusters.items()):
        hints = {str(rows[i].get("split_hint") or "internal") for i in member_idxs}
        if "historical_only" in hints:
            cluster_split[root] = "historical_only"
            continue
        if hints == {"external"}:
            cluster_split[root] = "external"
            continue

        # Deterministic hash of primary source_group_id for internal split
        primary_case = rows[member_idxs[0]]["case_id"]
        primary_grp = str(rows[member_idxs[0]].get("source_group_id") or root)
        digest = hashlib.sha256(f"{seed}:{primary_case}:{primary_grp}".encode("utf-8")).digest()
        bucket = int.from_bytes(digest[:4], "big") % 100
        if bucket < 45:
            cluster_split[root] = "dev"
        elif bucket < 65:
            cluster_split[root] = "cal"
        else:
            cluster_split[root] = "holdout"

    out_rows = []
    split_shas: dict[str, set[str]] = collections.defaultdict(set)
    split_groups: dict[str, set[str]] = collections.defaultdict(set)
    summary: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)

    for idx, r in enumerate(rows):
        sp = cluster_split[uf.find(idx)]
        nr = dict(r)
        nr["split"] = sp
        nr["cluster_id"] = f"clu_{uf.find(idx):05d}"
        out_rows.append(nr)
        summary[nr["case_id"]][sp] += 1
        if nr.get("sha256"):
            split_shas[sp].add(nr["sha256"])
        if nr.get("source_group_id"):
            split_groups[sp].add(nr["source_group_id"])

    # Verify zero SHA-256 or source_group_id leakage across splits
    split_names = [s for s in ("dev", "cal", "holdout", "external") if split_shas.get(s) or split_groups.get(s)]
    sha_overlaps = []
    group_overlaps = []
    for i in range(len(split_names)):
        for j in range(i + 1, len(split_names)):
            s1, s2 = split_names[i], split_names[j]
            common_sha = split_shas[s1] & split_shas[s2]
            common_grp = split_groups[s1] & split_groups[s2]
            if common_sha:
                sha_overlaps.append((s1, s2, len(common_sha)))
            if common_grp:
                group_overlaps.append((s1, s2, len(common_grp)))

    audit = {
        "total_clusters": len(clusters),
        "by_case_split": {k: dict(v) for k, v in sorted(summary.items())},
        "sha_cross_split_overlaps": sha_overlaps,
        "group_cross_split_overlaps": group_overlaps,
        "leakage_free": len(sha_overlaps) == 0 and len(group_overlaps) == 0,
    }
    return out_rows, audit


def write_split_manifest(output_dir: Path, split_rows: list[dict[str, Any]]) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    sp_path = output_dir / "split_manifest.csv"
    fields = ["uid", "case_id", "sample_id", "dataset_name", "split", "cluster_id", "source_group_id", "label", "subtype", "sha256"]
    with sp_path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in split_rows:
            w.writerow({k: r.get(k, "") for k in fields})
    return sp_path
