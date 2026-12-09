"""Terminal interface for local image-detector comparison."""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

from .adapters import create_adapter
from .dataset import prepare_dataset, record_dict
from .metrics import calculate_metrics
from .registry import ModelSpec, install_model, list_models, model_status, register_model, verify_artifacts
from .reporting import write_run_report


DEFAULT_OUTPUT = Path(__file__).resolve().parent / "runs"


def _device_name(requested: str) -> str:
    if requested != "auto":
        if requested == "cuda":
            import torch
            if not torch.cuda.is_available():
                raise ValueError("CUDA was requested, but PyTorch cannot access a CUDA GPU. Use --device cpu or install a compatible PyTorch build.")
        return requested
    try:
        import torch
        return "cuda" if torch.cuda.is_available() else "cpu"
    except ImportError:
        return "cpu"


def _format(value: Any) -> str:
    return "—" if value is None else f"{value:.4f}" if isinstance(value, float) else str(value)


def _model_lookup(selected_ids: list[str]) -> list[ModelSpec]:
    available = {spec.model_id: spec for spec in list_models()}
    missing = [model_id for model_id in selected_ids if model_id not in available]
    if missing:
        raise ValueError("Unknown model ID(s): " + ", ".join(missing) + ". Use `models list` to see available IDs.")
    if len(selected_ids) != len(set(selected_ids)):
        raise ValueError("Each model ID can be selected only once.")
    if not selected_ids:
        raise ValueError("Choose at least one model.")
    return [available[model_id] for model_id in selected_ids]


def _evaluate_one(spec: ModelSpec, records: list[Any], threshold_override: float | None, device: str) -> dict[str, Any]:
    base: dict[str, Any] = {
        "model_id": spec.model_id,
        "model_name": spec.name,
        "adapter": spec.adapter,
        "crop_count": spec.crop_count if spec.adapter == "smaug-isolated" else None,
        "model_path": str(spec.model_dir),
        "source": spec.source,
        "revision": spec.revision,
        "license": spec.license,
        "best_for": spec.best_for,
        "limitations": spec.limitations,
        "status": "failed",
        "device": device,
        "threshold": threshold_override if threshold_override is not None else spec.threshold,
        "predictions": [],
        "successful_predictions": 0,
        "prediction_errors": 0,
    }
    try:
        ready, reason = model_status(spec)
        if not ready:
            raise FileNotFoundError(reason)
        base["artifact_sha256"] = verify_artifacts(spec)
        adapter = create_adapter(spec, device)
        base["load_seconds"] = adapter.load_seconds
        try:
            total = len(records)
            report_every = max(1, total // 20)
            successful: list[dict[str, Any]] = []
            for index, record in enumerate(records, start=1):
                row: dict[str, Any] = {
                    "path": record.path,
                    "label": record.label,
                    "label_name": record.label_name,
                    "sha256": record.sha256,
                    "source_group": record.source_group,
                    "threshold": base["threshold"],
                    "predicted_label": None,
                    "ai_score": None,
                    "inference_ms": None,
                    "correct": None,
                    "raw_output": None,
                    "error": None,
                }
                try:
                    output = adapter.predict(record.path)
                    score = float(output["ai_score"])
                    if not math.isfinite(score) or score < 0.0 or score > 1.0:
                        raise ValueError(f"adapter returned an invalid AI score: {score!r}")
                    predicted = int(score >= base["threshold"])
                    row.update({
                        "ai_score": score,
                        "predicted_label": "ai_generated" if predicted else "real",
                        "inference_ms": output.get("inference_ms"),
                        "correct": predicted == record.label,
                        "raw_output": json.dumps(output.get("raw_output"), ensure_ascii=False),
                    })
                    successful.append({
                        "label": record.label,
                        "label_name": record.label_name,
                        "score": score,
                        "source_group": record.source_group,
                    })
                except Exception as exc:  # preserve one-image failures while continuing the benchmark
                    row["error"] = f"{type(exc).__name__}: {exc}"
                    base["prediction_errors"] += 1
                base["predictions"].append(row)
                if index % report_every == 0 or index == total:
                    print(f"  {spec.model_id}: processed {index}/{total}")

            base["successful_predictions"] = len(successful)
            if successful:
                labels = [item["label"] for item in successful]
                scores = [item["score"] for item in successful]
                base["metrics"] = calculate_metrics(labels, scores, base["threshold"])
                base["status"] = "completed_with_image_errors" if base["prediction_errors"] else "completed"
                infer_times = [row["inference_ms"] for row in base["predictions"] if row["inference_ms"] is not None]
                base["average_inference_ms"] = sum(infer_times) / len(infer_times) if infer_times else None
                base["total_inference_seconds"] = sum(infer_times) / 1000.0 if infer_times else 0.0
                groups: dict[str, list[dict[str, Any]]] = {}
                for item in successful:
                    key = f"{item['label_name']} / {item['source_group'] or '(root)'}"
                    groups.setdefault(key, []).append(item)
                base["group_metrics"] = {
                    group: calculate_metrics([item["label"] for item in items], [item["score"] for item in items], base["threshold"])
                    for group, items in sorted(groups.items())
                }
            else:
                base["error"] = "No image predictions succeeded. Check model compatibility and dependency versions."
                base["status"] = "failed"
        finally:
            adapter.close()
    except Exception as exc:
        base["error"] = f"{type(exc).__name__}: {exc}"
        base["status"] = "failed"
        print(f"  {spec.model_id}: failed — {base['error']}")
    return base


def run_evaluation(args: argparse.Namespace) -> int:
    records, skipped_records, audit = prepare_dataset(
        args.ai_folder,
        args.real_folder,
        limit_per_class=args.limit_per_class,
        seed=args.seed,
    )
    specs = _model_lookup([model_id.strip() for model_id in args.models.split(",") if model_id.strip()])
    device = _device_name(args.device)
    print(f"Dataset ready: {audit['evaluated_counts']['ai_generated']} AI-generated, {audit['evaluated_counts']['real']} real.")
    print(f"Excluded or unreadable files: {audit['skipped_file_count']}. Device: {device}.")
    results = []
    for number, spec in enumerate(specs, start=1):
        print(f"[{number}/{len(specs)}] Loading {spec.name} ({spec.model_id})")
        results.append(_evaluate_one(spec, records, args.threshold, device))

    run_id = datetime.now().astimezone().strftime("run_%Y%m%d_%H%M%S")
    config = {
        "ai_folder": str(Path(args.ai_folder).expanduser().resolve()),
        "real_folder": str(Path(args.real_folder).expanduser().resolve()),
        "selected_models": [spec.model_id for spec in specs],
        "threshold_override": args.threshold,
        "device_requested": args.device,
        "device_used": device,
        "limit_per_class": args.limit_per_class,
        "seed": args.seed,
    }
    try:
        run_dir = write_run_report(
            output_root=Path(args.output).expanduser().resolve(),
            run_id=run_id,
            dataset_audit=audit,
            skipped=[record_dict(item) for item in skipped_records],
            model_results=results,
            run_config=config,
        )
    except FileExistsError:
        run_id = datetime.now().astimezone().strftime("run_%Y%m%d_%H%M%S_%f")
        run_dir = write_run_report(
            output_root=Path(args.output).expanduser().resolve(),
            run_id=run_id,
            dataset_audit=audit,
            skipped=[record_dict(item) for item in skipped_records],
            model_results=results,
            run_config=config,
        )
    print("\nResults")
    print("Model                              Status                         Bal. accuracy   F1 (AI)   ROC-AUC")
    for result in results:
        metrics = result.get("metrics") or {}
        print(f"{result['model_id']:<34} {result['status']:<30} {_format(metrics.get('balanced_accuracy')):>12}   {_format(metrics.get('f1_ai')):>7}   {_format(metrics.get('roc_auc')):>7}")
    print(f"\nSaved report: {run_dir}")
    print("Use the detailed report to inspect false alarms and missed AI images; do not interpret scores as proof of authenticity.")
    return 0 if any(result["status"].startswith("completed") for result in results) else 2


def show_models() -> int:
    specs = list_models()
    if not specs:
        print("No image models are listed. Register a local model folder with `models register --help`.")
        return 0
    print("Available image models (weights stay in their current local folders):\n")
    for spec in specs:
        ready, reason = model_status(spec)
        state = "READY" if ready else "NOT READY"
        print(f"{spec.model_id}  [{state}]")
        print(f"  {spec.name}")
        print(f"  type: {spec.adapter} | threshold: {spec.threshold:.3f} | license: {spec.license}")
        if spec.adapter == "smaug-isolated":
            print(f"  mode: {spec.crop_count}-crop inference in the dedicated local runtime")
        print(f"  folder: {spec.model_dir}")
        if not ready:
            print(f"  note: {reason}")
        elif spec.best_for:
            print(f"  scope: {spec.best_for}")
    return 0


def interactive() -> int:
    specs = list_models()
    ready_specs = [(index, spec) for index, spec in enumerate(specs, start=1) if model_status(spec)[0]]
    if not ready_specs:
        show_models()
        print("\nInstall the app's image models or register a local model folder before evaluating.")
        return 2
    print("KalDrishti local image model evaluation\n")
    ai_folder = input("Folder containing AI-generated images: ").strip().strip('"')
    real_folder = input("Folder containing real photographs: ").strip().strip('"')
    print("\nSelect models by comma-separated number(s):")
    for index, spec in ready_specs:
        print(f"  {index}. {spec.name} [{spec.model_id}]")
    raw_selection = input("Models (e.g., 1,3): ").strip()
    by_number = {str(index): spec.model_id for index, spec in ready_specs}
    try:
        selected = [by_number[item.strip()] for item in raw_selection.split(",")]
    except KeyError as exc:
        raise ValueError(f"Invalid model selection: {exc.args[0]}") from exc
    threshold_raw = input("Override threshold for every selected model? Enter 0-1, or press Enter to use each model's default: ").strip()
    threshold = float(threshold_raw) if threshold_raw else None
    if threshold is not None and not 0.0 <= threshold <= 1.0:
        raise ValueError("Threshold must be between 0 and 1.")
    namespace = argparse.Namespace(
        ai_folder=ai_folder,
        real_folder=real_folder,
        models=",".join(selected),
        threshold=threshold,
        device="auto",
        limit_per_class=None,
        seed=20261121,
        output=str(DEFAULT_OUTPUT),
    )
    return run_evaluation(namespace)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="model_testing_and_scoring",
        description="Compare local still-image AI-generation detectors on two labeled folders. No image or model data is uploaded.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("interactive", help="Ask for folders and model selections in the terminal.")
    models_parser = subparsers.add_parser("models", help="List or register local image models.")
    model_commands = models_parser.add_subparsers(dest="models_command", required=True)
    model_commands.add_parser("list", help="List available app and user-registered image models.")
    install_parser = model_commands.add_parser("install", help="Copy a compatible model from an existing local folder and register it for selection.")
    install_parser.add_argument("--id", required=True, dest="model_id", help="Stable ID for this model.")
    install_parser.add_argument("--name", required=True, help="Human-readable model name.")
    install_parser.add_argument("--source-path", required=True, help="Existing folder containing the model artifacts; no network download is performed.")
    install_parser.add_argument("--adapter", required=True, choices=["hf-image-classifier", "community-forensics-384"])
    install_parser.add_argument("--positive-label", help="Exact config label that means AI-generated; required for hf-image-classifier.")
    install_parser.add_argument("--license", default="Not specified", dest="license_name")
    install_parser.add_argument("--source", default="", help="Model card or source URL for provenance.")
    install_parser.add_argument("--revision", default="", help="Model revision or commit hash, if known.")
    install_parser.add_argument("--threshold", type=float, default=0.5, help="Initial screening threshold; default 0.5.")
    register_parser = model_commands.add_parser("register", help="Register an existing local model directory; files are not copied or downloaded.")
    register_parser.add_argument("--id", required=True, dest="model_id", help="Stable ID for this model.")
    register_parser.add_argument("--name", required=True, help="Human-readable model name.")
    register_parser.add_argument("--path", required=True, help="Existing local model directory.")
    register_parser.add_argument("--adapter", required=True, choices=["hf-image-classifier", "community-forensics-384", "smaug-isolated"])
    register_parser.add_argument("--positive-label", help="Exact config label that means AI-generated; required for hf-image-classifier.")
    register_parser.add_argument("--license", default="Not specified", dest="license_name")
    register_parser.add_argument("--source", default="", help="Model card or source URL for provenance.")
    register_parser.add_argument("--revision", default="", help="Model revision or commit hash, if known.")
    register_parser.add_argument("--threshold", type=float, default=0.5, help="Initial screening threshold; default 0.5.")
    register_parser.add_argument("--crops", type=int, choices=[1, 3], default=3, help="Smaug inference mode: one crop is faster; three crops use the model-card default.")

    run_parser = subparsers.add_parser("run", help="Run an evaluation from command-line folder paths.")
    run_parser.add_argument("--ai-folder", required=True, help="Folder containing AI-generated still images.")
    run_parser.add_argument("--real-folder", required=True, help="Folder containing real still photographs.")
    run_parser.add_argument("--models", required=True, help="Comma-separated model IDs from `models list`.")
    run_parser.add_argument("--threshold", type=float, help="Optional shared override; default is each model's registered threshold.")
    run_parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="auto")
    run_parser.add_argument("--limit-per-class", type=int, help="Optional random cap per class for a small exploratory run.")
    run_parser.add_argument("--seed", type=int, default=20261121)
    run_parser.add_argument("--output", default=str(DEFAULT_OUTPUT), help="Directory under which a new run folder is created.")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "interactive":
            return interactive()
        if args.command == "run":
            if args.threshold is not None and not 0.0 <= args.threshold <= 1.0:
                raise ValueError("Threshold must be between 0 and 1.")
            return run_evaluation(args)
        if args.command == "models" and args.models_command == "list":
            return show_models()
        if args.command == "models" and args.models_command == "install":
            destination = install_model(
                model_id=args.model_id,
                name=args.name,
                source_path=args.source_path,
                adapter=args.adapter,
                positive_label=args.positive_label,
                license_name=args.license_name,
                source=args.source,
                revision=args.revision,
                threshold=args.threshold,
            )
            print(f"Installed {args.model_id} into {destination}. It is now available in model selection.")
            return 0
        if args.command == "models" and args.models_command == "register":
            register_model(
                model_id=args.model_id,
                name=args.name,
                path=args.path,
                adapter=args.adapter,
                positive_label=args.positive_label,
                license_name=args.license_name,
                source=args.source,
                revision=args.revision,
                threshold=args.threshold,
                crop_count=args.crops,
            )
            print(f"Registered {args.model_id}. The model files remain in {Path(args.path).expanduser().resolve()}.")
            return 0
    except (ValueError, FileNotFoundError, OSError, json.JSONDecodeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2
    parser.print_help()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

