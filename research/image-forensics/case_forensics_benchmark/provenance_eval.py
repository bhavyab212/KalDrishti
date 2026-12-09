"""Case V (Provenance & C2PA Verification) harness using KalDrishti-Rebuild's compiled c2pa-service."""

from __future__ import annotations

import json
import mimetypes
import subprocess
from pathlib import Path
from typing import Any

from .config import PROVENANCE_C2PA_DIR, REBUILD_ROOT

C2PA_SERVICE_JS = (REBUILD_ROOT / "dist-main" / "c2pa-service.js").resolve()

_BATCH_NODE_SCRIPT = r"""
const fs = require('fs');
const path = require('path');
const svc = require(process.argv[1]);

const input = fs.readFileSync(0, 'utf8');
const items = JSON.parse(input);

async function run() {
  const out = [];
  for (const item of items) {
    const t0 = performance.now();
    try {
      const res = await svc.validateCredentials(
        item.asset_path,
        item.mime_type || 'image/jpeg',
        item.sidecar_path || undefined,
        item.custom_anchors || undefined,
      );
      const ms = performance.now() - t0;
      out.push({
        asset_id: item.asset_id,
        ok: true,
        elapsed_ms: Number(ms.toFixed(3)),
        result: res,
      });
    } catch (err) {
      const ms = performance.now() - t0;
      out.push({
        asset_id: item.asset_id,
        ok: false,
        elapsed_ms: Number(ms.toFixed(3)),
        error: String(err && err.stack ? err.stack : err),
      });
    }
  }
  process.stdout.write(JSON.stringify(out));
}
run().catch(err => {
  console.error(err);
  process.exit(1);
});
"""


def guess_mime_type(path: str | Path) -> str:
    p = str(path).lower()
    if p.endswith(".jpg") or p.endswith(".jpeg"):
        return "image/jpeg"
    if p.endswith(".png"):
        return "image/png"
    if p.endswith(".webp"):
        return "image/webp"
    if p.endswith(".avif"):
        return "image/avif"
    if p.endswith(".heic") or p.endswith(".heif"):
        return "image/heic"
    if p.endswith(".tif") or p.endswith(".tiff"):
        return "image/tiff"
    if p.endswith(".svg"):
        return "image/svg+xml"
    if p.endswith(".dng"):
        return "image/x-adobe-dng"
    mime, _ = mimetypes.guess_type(p)
    return mime or "application/octet-stream"


def run_c2pa_batch(items: list[dict[str, Any]], chunk_size: int = 50) -> dict[str, dict[str, Any]]:
    """Run KalDrishti-Rebuild's c2pa-service.js validateCredentials on a batch of assets.

    Each item should contain:
      - asset_id: str
      - asset_path: str
      - mime_type: optional str
      - sidecar_path: optional str
    """
    if not C2PA_SERVICE_JS.exists():
        raise FileNotFoundError(f"Compiled c2pa-service.js not found: {C2PA_SERVICE_JS}")

    results: dict[str, dict[str, Any]] = {}
    for start in range(0, len(items), chunk_size):
        chunk = items[start : start + chunk_size]
        payload = [
            {
                "asset_id": str(it["asset_id"]),
                "asset_path": str(it["asset_path"]),
                "mime_type": it.get("mime_type") or guess_mime_type(it["asset_path"]),
                "sidecar_path": str(it["sidecar_path"]) if it.get("sidecar_path") else None,
            }
            for it in chunk
        ]
        proc = subprocess.run(
            ["node", "-e", _BATCH_NODE_SCRIPT, str(C2PA_SERVICE_JS)],
            input=json.dumps(payload),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"c2pa batch failed (rc={proc.returncode}): {proc.stderr.strip()}"
            )
        parsed = json.loads(proc.stdout)
        for row in parsed:
            results[row["asset_id"]] = row
    return results


def summarize_c2pa_result(raw_entry: dict[str, Any]) -> dict[str, Any]:
    """Flatten a c2pa-service result into uniform benchmark columns."""
    if not raw_entry.get("ok", False):
        return {
            "c2pa_state": "parser_error",
            "manifest_present": False,
            "signature_status": "error",
            "asset_binding_status": "error",
            "signer_trust_status": "error",
            "origin_class": "error",
            "generator_summary": "",
            "elapsed_ms": raw_entry.get("elapsed_ms", 0.0),
            "error": raw_entry.get("error", "unknown"),
        }
    res = raw_entry.get("result") or {}
    prov = res.get("provenance") or {}
    origin = res.get("origin") or "absent"
    return {
        "c2pa_state": str(res.get("state") or "unknown"),
        "manifest_present": bool(res.get("manifestPresent", False)),
        "signature_status": str(res.get("signatureStatus") or "unknown"),
        "asset_binding_status": str(res.get("assetBindingStatus") or "unknown"),
        "signer_trust_status": str(res.get("signerTrustStatus") or "unknown"),
        "origin_class": str(origin),
        "embedded": bool(res.get("embedded", False)),
        "generator_summary": str(res.get("generatorSummary") or ""),
        "ai_generated_assertion": bool(prov.get("aiGenerated", False)) if isinstance(prov, dict) else False,
        "ai_edited_assertion": bool(prov.get("aiEdited", False)) if isinstance(prov, dict) else False,
        "failure_codes": ";".join(
            str(x.get("code") or x) if isinstance(x, dict) else str(x)
            for x in (res.get("failure") or [])
        ),
        "elapsed_ms": float(raw_entry.get("elapsed_ms", 0.0)),
        "error": "",
    }


def list_official_c2pa_test_assets() -> list[Path]:
    """Enumerate image and sidecar test files from c2pa-org/public-testfiles and contentauth/example-assets."""
    if not PROVENANCE_C2PA_DIR.exists():
        return []
    exts = {".jpg", ".jpeg", ".png", ".webp", ".avif", ".heic", ".tif", ".tiff", ".svg", ".dng"}
    files = []
    for p in PROVENANCE_C2PA_DIR.rglob("*"):
        if p.is_file() and p.suffix.lower() in exts and ".git" not in p.parts:
            files.append(p)
    return sorted(files)
