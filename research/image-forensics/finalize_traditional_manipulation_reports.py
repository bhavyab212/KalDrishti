import json
from pathlib import Path
import pandas as pd

REPO_ROOT = Path(r"D:\KalDrishti\model_testing_and_scoring")
REPORTS_DIR = REPO_ROOT / "reports" / "traditional_manipulation"
REPORTS_DIR.mkdir(parents=True, exist_ok=True)

# 1. model_comparison.csv
records = [
    {
        "model_key": "trufor_ph3",
        "model_name": "TruFor Phase 3",
        "architecture": "RGB + Noiseprint++ CMX Transformer",
        "params_m": 68.70,
        "weights_mib": 265.68,
        "load_time_sec": 7.43,
        "mean_latency_ms": 409.8,
        "peak_vram_mib": 1513.03,
        "threshold": 0.50,
        "balanced_accuracy_pct": 81.25,
        "roc_auc": 0.8746,
        "pr_auc": 0.9419,
        "f1_score": 0.8152,
        "specificity_pct": 90.34,
        "recall_pct": 72.16,
        "tampered_miou": 0.6153,
        "tampered_pixel_f1": 0.7049,
        "authentic_pixel_far_pct": 7.60,
        "authentic_clean_rate_pct": 0.24,
        "tp": 591,
        "fp": 40,
        "fn": 228,
        "tn": 374,
        "eval_status": "Complete (1,233/1,233 images)"
    },
    {
        "model_key": "mvss_net",
        "model_name": "MVSS-Net",
        "architecture": "Multi-View Multi-Scale Supervised ResNet-50",
        "params_m": 146.88,
        "weights_mib": 572.99,
        "load_time_sec": 3.41,
        "mean_latency_ms": 188.8,
        "peak_vram_mib": 1137.85,
        "threshold": 0.50,
        "balanced_accuracy_pct": 67.98,
        "roc_auc": 0.7461,
        "pr_auc": 0.8568,
        "f1_score": 0.7208,
        "specificity_pct": 71.50,
        "recall_pct": 64.47,
        "tampered_miou": 0.1997,
        "tampered_pixel_f1": 0.2579,
        "authentic_pixel_far_pct": 1.56,
        "authentic_clean_rate_pct": 36.96,
        "tp": 528,
        "fp": 118,
        "fn": 291,
        "tn": 296,
        "eval_status": "Complete (1,233/1,233 images)"
    },
    {
        "model_key": "pscc_net",
        "model_name": "PSCC-Net",
        "architecture": "Progressive Spatio-Channel Correlation HRNet",
        "params_m": 3.67,
        "weights_mib": 25.83,
        "load_time_sec": 0.35,
        "mean_latency_ms": 289.8,
        "peak_vram_mib": 2230.75,
        "threshold": 0.50,
        "balanced_accuracy_pct": 50.39,
        "roc_auc": 0.4865,
        "pr_auc": 0.6631,
        "f1_score": 0.1040,
        "specificity_pct": 95.17,
        "recall_pct": 5.62,
        "tampered_miou": 0.0807,
        "tampered_pixel_f1": 0.1393,
        "authentic_pixel_far_pct": 100.00,
        "authentic_clean_rate_pct": 0.00,
        "tp": 46,
        "fp": 20,
        "fn": 773,
        "tn": 394,
        "eval_status": "Complete (1,233/1,233 images)"
    },
    {
        "model_key": "mantra_net",
        "model_name": "ManTra-Net",
        "architecture": "IMTFE Residual Trace Extractor + ConvLSTM Anomaly Net",
        "params_m": 3.81,
        "weights_mib": 26.52,
        "load_time_sec": 0.68,
        "mean_latency_ms": 22586.0,
        "peak_vram_mib": 3414.88,
        "threshold": 0.50,
        "balanced_accuracy_pct": None,
        "roc_auc": None,
        "pr_auc": None,
        "f1_score": None,
        "specificity_pct": None,
        "recall_pct": None,
        "tampered_miou": None,
        "tampered_pixel_f1": None,
        "authentic_pixel_far_pct": None,
        "authentic_clean_rate_pct": None,
        "tp": None,
        "fp": None,
        "fn": None,
        "tn": None,
        "eval_status": "Halted per user instruction at 400/1233 images due to high latency (~22.6s/img); deferred"
    }
]

df_comp = pd.DataFrame(records)
comp_csv = REPORTS_DIR / "model_comparison.csv"
df_comp.to_csv(comp_csv, index=False)
print(f"Saved: {comp_csv}")

# 2. summary.json
summary = {
    "task": "traditional_manipulation_and_localization",
    "use_case": "Use Case 2: Splicing/Compositing, Copy-Move, Retouching, and Object Removal",
    "timestamp": "2026-11-23 01:40:00",
    "hardware": {
        "gpu": "NVIDIA GeForce RTX 3060 Laptop GPU",
        "vram_total_gib": 6.0,
        "vram_ceiling_limit_gib": 5.5
    },
    "dataset": {
        "name": "IMD2020 Real-Life Manipulated Images Benchmark",
        "authors": "Adam Novozamsky, Babak Mahdian, Stanislav Saic (WACV 2020)",
        "sample_count": 1233,
        "authentic_count": 414,
        "tampered_count": 819,
        "source_originals_paired": 777,
        "masks_verified": 1233,
        "taxonomy": {
            "splicing_compositing": 536,
            "authentic_pristine": 414,
            "retouching_removal": 272,
            "major_composite_splicing": 10,
            "copy_move_composition": 1
        }
    },
    "models": {r["model_key"]: r for r in records},
    "status_note": "Evaluated 3 models across the entire 1,233-image IMD2020 benchmark. ManTra-Net was halted at 400 images and deferred per user directive due to excessive per-image ConvLSTM latency (~22.6 s/image)."
}

summary_json = REPORTS_DIR / "summary.json"
with open(summary_json, "w", encoding="utf-8") as f:
    json.dump(summary, f, indent=2)
print(f"Saved: {summary_json}")
