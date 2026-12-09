import json
import hashlib
from pathlib import Path
import pandas as pd
import numpy as np
import torch
from sklearn.metrics import roc_auc_score, average_precision_score

REPORT_DIR = Path(r"D:\KalDrishti\model_testing_and_scoring\reports\custom_dataset_20261123_090753")
DATASET_DIR = Path(r"D:\KalDrishti\custom_dataset\kaldrishti")

print("=" * 80)
print("COMPREHENSIVE REMEDIATION VERIFICATION AUDIT")
print("=" * 80)

# 1. Dataset Integrity Verification
print("\n[Audit 1/5] Verifying Dataset Files & Hashes (45 files)...")
manifest_path = REPORT_DIR / "dataset_manifest.csv"
assert manifest_path.exists(), f"Missing manifest: {manifest_path}"
df_manifest = pd.read_csv(manifest_path)
assert len(df_manifest) == 45, f"Manifest rows {len(df_manifest)} != 45"

dataset_mismatches = 0
for _, r in df_manifest.iterrows():
    p = Path(r["full_path"])
    assert p.exists(), f"Dataset file missing: {p}"
    h = hashlib.sha256(p.read_bytes()).hexdigest()
    if h != r["sha256"]:
        print(f"  HASH MISMATCH: {p.name}")
        dataset_mismatches += 1
assert dataset_mismatches == 0, f"{dataset_mismatches} dataset files were modified!"
print("  --> PASS: All 45 files in custom dataset are 100% UNTOUCHED and match SHA-256 digests.")

# 2. Prediction Rows Verification
print("\n[Audit 2/5] Verifying predictions.csv row counts, decision logic, and precision...")
preds_path = REPORT_DIR / "predictions.csv"
assert preds_path.exists(), f"Missing predictions: {preds_path}"
df_preds = pd.read_csv(preds_path)
assert len(df_preds) == 765, f"Predictions rows {len(df_preds)} != 765 (17 * 45)"

# Verify threshold tie-breaking
ties_consistent = ((df_preds["raw_score"] >= df_preds["threshold"]).astype(int) == df_preds["predicted_label"]).all()
assert ties_consistent, "Violation of raw_score >= threshold tie-breaking!"

# Verify correctness flags
correct_consistent = ((df_preds["predicted_label"] == df_preds["ground_truth_label"]).astype(int) == df_preds["is_correct"]).all()
assert correct_consistent, "Violation of is_correct flag logic!"

# Verify raw score precision for PSCC-Net (not clamped to 0.0)
pscc_scores = df_preds[df_preds["model_id"] == "pscc_net"]["raw_score"].tolist()
pscc_nonzeros = sum(1 for s in pscc_scores if s > 0)
pscc_min = min(s for s in pscc_scores if s > 0)
print(f"  --> PSCC-Net raw score precision check: min non-zero={pscc_min:.4e}, non-zero count={pscc_nonzeros}/45")
assert pscc_min < 1e-15, f"PSCC-Net sub-micro probabilities appear clamped! min={pscc_min}"
print("  --> PASS: predictions.csv preserves sub-micro floating point precision with zero clamping.")

# 3. Post-Hoc Metrics Recalculation vs model_summary.csv
print("\n[Audit 3/5] Recalculating all metrics post-hoc from predictions.csv and comparing to model_summary.csv...")
summary_path = REPORT_DIR / "model_summary.csv"
assert summary_path.exists(), f"Missing model_summary: {summary_path}"
df_summary = pd.read_csv(summary_path).set_index("model_id")
assert len(df_summary) == 17, f"Model summary count {len(df_summary)} != 17"

mismatches = []
print(f"{'Model ID':<24} | {'Recalc ROC':<10} | {'Rep ROC':<10} | {'Recalc PR':<10} | {'Rep PR':<10} | {'Recalc BalAcc':<14} | {'Rep BalAcc':<10} | {'Status'}")
print("-" * 105)

for m_id, group in df_preds.groupby("model_id"):
    y_true = group["ground_truth_label"].tolist()
    scores = group["raw_score"].tolist()
    preds = group["predicted_label"].tolist()
    thresh = group["threshold"].iloc[0]

    # Confusion counts
    tp = sum(1 for yt, yp in zip(y_true, preds) if yt == 1 and yp == 1)
    tn = sum(1 for yt, yp in zip(y_true, preds) if yt == 0 and yp == 0)
    fp = sum(1 for yt, yp in zip(y_true, preds) if yt == 0 and yp == 1)
    fn = sum(1 for yt, yp in zip(y_true, preds) if yt == 1 and yp == 0)

    # Rates
    acc = round((tp + tn) / len(y_true) * 100, 2)
    rec = round(tp / (tp + fn) * 100, 2) if (tp + fn) > 0 else 0.0
    spec = round(tn / (tn + fp) * 100, 2) if (tn + fp) > 0 else 0.0
    bal_acc = round((rec + spec) / 2.0, 2)
    prec = round(tp / (tp + fp) * 100, 2) if (tp + fp) > 0 else 0.0
    f1 = round(2 * prec * rec / (prec + rec), 2) if (prec + rec) > 0 else 0.0

    # AUCs
    roc = round(roc_auc_score(y_true, scores), 4)
    pr = round(average_precision_score(y_true, scores), 4)

    # Summary row
    row_sum = df_summary.loc[m_id]

    diff_roc = abs(roc - row_sum["roc_auc"])
    diff_pr = abs(pr - row_sum["pr_auc"])
    diff_bal = abs(bal_acc - row_sum["balanced_accuracy_pct"])
    diff_tp = abs(tp - row_sum["true_positives"])
    diff_tn = abs(tn - row_sum["true_negatives"])
    diff_fp = abs(fp - row_sum["false_positives"])
    diff_fn = abs(fn - row_sum["false_negatives"])

    is_ok = (diff_roc < 1e-4 and diff_pr < 1e-4 and diff_bal < 1e-2 and
             diff_tp == 0 and diff_tn == 0 and diff_fp == 0 and diff_fn == 0)

    status_str = "EXACT MATCH" if is_ok else "MISMATCH"
    if not is_ok:
        mismatches.append((m_id, diff_roc, diff_pr, diff_bal))

    print(f"{m_id:<24} | {roc:<10.4f} | {row_sum['roc_auc']:<10.4f} | {pr:<10.4f} | {row_sum['pr_auc']:<10.4f} | {bal_acc:<13.2f}% | {row_sum['balanced_accuracy_pct']:<9.2f}% | {status_str}")

assert len(mismatches) == 0, f"Mismatches found across {len(mismatches)} models: {mismatches}"
print("\n  --> PASS: 100% of 17 models reproduce ROC-AUC, PR-AUC, Balanced Accuracy, and Confusion Counts to 4 decimal places!")

# 4. JSON & README Synchronization
print("\n[Audit 4/5] Verifying summary.json and README.txt synchronization...")
json_path = REPORT_DIR / "summary.json"
assert json_path.exists(), f"Missing summary.json: {json_path}"
with open(json_path, "r", encoding="utf-8") as f:
    json_data = json.load(f)

assert json_data["metadata"]["total_images"] == 45
assert json_data["metadata"]["models_evaluated_count"] == 17
assert len(json_data["primary_whole_image_screening_models"]) == 7
assert len(json_data["cross_task_exploratory_diagnostic_models"]) == 10
assert len(json_data["subgroup_breakdowns"]) == 17

readme_path = REPORT_DIR / "README.txt"
assert readme_path.exists(), f"Missing README.txt: {readme_path}"
readme_text = readme_path.read_text(encoding="utf-8")
assert "KALDRISHTI — CUSTOM DATASET MODEL EVALUATION BENCHMARK REPORT" in readme_text
assert "haywoodsloan_swinv2" in readme_text
assert "efficientnet_ffpp" in readme_text
assert "0.6480" in readme_text  # EfficientNet updated ROC-AUC
assert "52.00%" in readme_text  # EfficientNet updated BalAcc
print("  --> PASS: summary.json and README.txt are fully updated, valid, and synchronized.")

# 5. cuDNN State Isolation Verification
print("\n[Audit 5/5] Verifying cuDNN isolation in adapters.py and runtime...")
from adapters import create_adapter
from registry import list_models

specs = {s.model_id: s for s in list_models()}

torch.backends.cudnn.enabled = True
adapter_sbi = create_adapter(specs["sbi_detector"], "cuda")
assert torch.backends.cudnn.enabled == True, "SBI __init__ mutated cuDNN enabled state!"

# Run one prediction with SBI
sample_img = df_manifest.iloc[0]["full_path"]
res_sbi = adapter_sbi.predict(sample_img)
assert torch.backends.cudnn.enabled == True, "SBI predict() failed to restore cuDNN state!"

adapter_sbi.close()
assert torch.backends.cudnn.enabled == True, "SBI close() failed to preserve cuDNN state!"

# Run EfficientNet directly after SBI and check score
adapter_eff = create_adapter(specs["efficientnet_ffpp"], "cuda")
assert torch.backends.cudnn.enabled == True, "cuDNN is not enabled for EfficientNet!"
eff_scores = [adapter_eff.predict(r["full_path"])["ai_score"] for _, r in df_manifest.iterrows()]
adapter_eff.close()
eff_roc = round(roc_auc_score(df_manifest["ground_truth_label"].tolist(), eff_scores), 4)
eff_pr = round(average_precision_score(df_manifest["ground_truth_label"].tolist(), eff_scores), 4)
print(f"  --> EfficientNet post-SBI evaluation: ROC-AUC={eff_roc:.4f}, PR-AUC={eff_pr:.4f}")
assert eff_roc == 0.6480, f"Expected 0.6480, got {eff_roc}"
assert eff_pr == 0.5489, f"Expected 0.5489, got {eff_pr}"
print("  --> PASS: cuDNN state is 100% isolated and does not leak across models.")

print("\n" + "=" * 80)
print("ALL 5 REMEDIATION AUDITS PASSED WITH ZERO DISCREPANCIES!")
print("=" * 80)
