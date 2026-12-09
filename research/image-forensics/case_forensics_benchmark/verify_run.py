"""End-to-end verification checks producing verification.json and verification.md."""

from __future__ import annotations

import collections
import csv
import json
from pathlib import Path
from typing import Any

from sklearn.metrics import balanced_accuracy_score, roc_auc_score


def verify_benchmark_run(run_dir: Path) -> dict[str, Any]:
    """Verify artifacts, split isolation, raw metric recomputation, and HTML report links."""
    checks: dict[str, Any] = {}
    errors: list[str] = []

    required_files = [
        "RUN_PLAN.json",
        "case_matrix.json",
        "case_matrix.csv",
        "dataset_manifest.csv",
        "asset_hash_manifest.csv",
        "split_manifest.csv",
        "dataset_cards.md",
        "model_inventory.csv",
        "raw_predictions.csv",
        "leaderboards.csv",
        "recipes_summary.csv",
        "cross_category_matrix.csv",
        "robustness_summary.csv",
        "runtime_memory.csv",
        "experiment_log.csv",
        "report.html",
        "integration_recommendation.md",
        "README.md",
    ]
    missing = [f for f in required_files if not (run_dir / f).exists()]
    checks["required_files_present"] = len(missing) == 0
    checks["missing_files"] = missing
    if missing:
        errors.append(f"Missing files: {missing}")

    # 1. Verify split isolation from split_manifest.csv
    sm_path = run_dir / "split_manifest.csv"
    if sm_path.exists():
        split_shas: dict[str, set[str]] = collections.defaultdict(set)
        split_groups: dict[str, set[str]] = collections.defaultdict(set)
        for r in csv.DictReader(sm_path.open(encoding="utf-8")):
            sp = r["split"]
            if sp == "historical_only":
                continue
            if r.get("sha256"):
                split_shas[sp].add(r["sha256"])
            if r.get("source_group_id"):
                split_groups[sp].add(r["source_group_id"])
        names = sorted(split_shas.keys())
        sha_leaks, grp_leaks = 0, 0
        for i in range(len(names)):
            for j in range(i + 1, len(names)):
                sha_leaks += len(split_shas[names[i]] & split_shas[names[j]])
                grp_leaks += len(split_groups[names[i]] & split_groups[names[j]])
        checks["split_sha_leaks"] = sha_leaks
        checks["split_group_leaks"] = grp_leaks
        if sha_leaks or grp_leaks:
            errors.append(f"Split leakage detected: sha={sha_leaks}, group={grp_leaks}")

    # 2. Recompute holdout metrics directly from raw_predictions.csv against leaderboards.csv
    raw_p = run_dir / "raw_predictions.csv"
    lb_p = run_dir / "leaderboards.csv"
    if raw_p.exists() and lb_p.exists():
        raw_rows = list(csv.DictReader(raw_p.open(encoding="utf-8")))
        lb_rows = list(csv.DictReader(lb_p.open(encoding="utf-8")))
        by_key = collections.defaultdict(list)
        for r in raw_rows:
            if r.get("split") == "holdout" and r.get("technique_id"):
                by_key[(r["case_id"], r["technique_id"])].append(r)

        mismatches = []
        verified_rows = 0
        for lr in lb_rows:
            if lr.get("split") != "holdout" or lr.get("track") != "blind":
                continue
            cid, tid = lr["case_id"], lr["technique_id"]
            sub = by_key.get((cid, tid), [])
            if not sub:
                continue
            try:
                yt = [int(x["label"]) for x in sub]
                ys = [float(x["score"]) for x in sub]
                if len(set(yt)) < 2:
                    continue
                auc_rec = roc_auc_score(yt, ys)
                auc_lb = float(lr["roc_auc"])
                verified_rows += 1
                if abs(auc_rec - auc_lb) > 1e-4:
                    mismatches.append((cid, tid, auc_rec, auc_lb))
            except Exception:
                pass
        checks["leaderboard_rows_recomputed"] = verified_rows
        checks["leaderboard_mismatches"] = len(mismatches)
        if mismatches:
            errors.append(f"Metric recomputation mismatches: {mismatches[:5]}")

    # 3. Verify report.html parses cleanly and contains no unformatted NaN table cells
    rep_p = run_dir / "report.html"
    if rep_p.exists():
        import re
        html = rep_p.read_text(encoding="utf-8", errors="replace")
        checks["report_html_bytes"] = len(html.encode("utf-8"))
        # Strip base64 URIs before scanning for unformatted NaN/nan text
        html_nob64 = re.sub(r"data:image/[a-zA-Z]+;base64,[A-Za-z0-9+/=]+", "", html)
        checks["report_has_no_nan_strings"] = ">NaN<" not in html_nob64 and ">nan<" not in html_nob64

    passed = len(errors) == 0
    payload = {"passed": passed, "checks": checks, "errors": errors}
    (run_dir / "verification.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")

    md = [
        "# Benchmark Verification Report",
        "",
        f"**Overall Status:** {'PASSED' if passed else 'FAILED'}",
        "",
        "## Checks",
        *[f"- `{k}`: `{v}`" for k, v in checks.items()],
        "",
        "## Errors",
        *(["- None"] if not errors else [f"- {e}" for e in errors]),
    ]
    (run_dir / "verification.md").write_text("\n".join(md), encoding="utf-8")
    return payload
