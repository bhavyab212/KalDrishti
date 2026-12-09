param (
    [string]$Phase = "A",
    [switch]$Approved
)

# KalDrishti Master Benchmark Reproduction Script - Phase B (Case Datasets Mode)
# Target Hardware: RTX 3060 Laptop (6 GB VRAM / 5.5 GiB Ceiling)
# Working Directory: D:\KalDrishti\model_testing_and_scoring

Set-Location -Path "D:\KalDrishti\model_testing_and_scoring"

Write-Host "================================================================="
Write-Host "KALDRISHTI LOCAL IMAGE FORENSIC BENCHMARK - REPRODUCTION SCRIPT"
Write-Host "================================================================="

# Step 1: Enforce Offline Execution Flags
$env:HF_HUB_OFFLINE = "1"
$env:TRANSFORMERS_OFFLINE = "1"
$env:CUDA_MODULE_LOADING = "LAZY"

if ($Phase -eq "A") {
    Write-Host "[Mode: Phase A - CUSTOM_FIRST]"
    Write-Host "Executing Phase A Historical Anchor & Screening Replication..."
    python compare_screening_spike.py reports/screening_research_spike_20261123 --late-only
    python compare_screening_spike.py reports/screening_research_spike_20261123 --late-only --similarity-grouped
    Write-Host "Phase A evaluation complete."
    Exit 0
}

if ($Phase -eq "B" -and $Approved) {
    Write-Host "[Mode: Phase B - Local Case Datasets Mode (Owner Approved)]"
    
    # Step 2: Verify Phase B Checkpoint Integrity
    Write-Host "[1/4] Verifying Phase B Model Checkpoint Hashes..."
    python -c @"
import hashlib, sys
from pathlib import Path

checkpoints = {
    'relayformer': ('relayformer/image-only.pth', '00a0f145ae4a98e66cad95aa79d2ce470d77821ee4262d6b803b3705c11c2090'),
    'dfd_hr': ('dfd_hr/model.safetensors', '6c2ff2f79617db994703972058a87937b3dddd89612549aa08f3ae511884f3f5'),
    'gapl': ('gapl/checkpoint.pt', 'ffbcb5eb526f0df0fd197d7266bdd0325b66813e95010f1285685acf2d267235'),
    'fsfm': ('fsfm/finetuned_models/FF++_c23_32frames/checkpoint-min_val_loss.pth', '74defa99ab77225ed5ba2db34c9e19f2b4707f17c49b06c8396ee638db2e7575'),
    'dinolizer': ('dinolizer/dinolizer.ckpt', '96cb26f2536919d67b75a5aff195b683a1d8590fe596e6f1260ab7950883e2a2'),
    'maskclip': ('maskclip/MaskCLIP_sd15_20241103_17_45_16.pth', '9a9d2fd37ca5e8dd182e043485c4b28e1d3a602bd8b7930d0405dead7f787a00')
}

base = Path(r'D:\KalDrishti\model_testing_and_scoring\.local\models\phase_b_preparation')
for name, (rel, expected_hash) in checkpoints.items():
    p = base / rel
    assert p.exists(), f'Missing checkpoint for {name}: {p}'
    h = hashlib.sha256(p.read_bytes()).hexdigest()
    assert h == expected_hash, f'Hash mismatch for {name}: {h} != {expected_hash}'
    print(f'  [PASS] {name}: {p.name} verified intact.')
print('All 6 Phase B model checkpoints verified.')
"@
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Checkpoint verification failed!"
        Exit 1
    }

    # Step 3: Execute Phase B Benchmark
    Write-Host "[2/4] Executing Phase B Benchmark Pipeline across Cases W, P, T, F..."
    python run_phase_b_benchmark.py
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Phase B benchmark failed!"
        Exit 1
    }

    # Step 4: Validate Deliverables & Schema Consistency
    Write-Host "[3/4] Validating Phase B Deliverables & Schema Integrity..."
    python -c @"
import pandas as pd
from pathlib import Path

run_dir = Path('reports/all_image_cases/run_20261124_phase_b')
required = [
    'RUN_PLAN.json', 'data_manifest.csv', 'split_manifest.csv',
    'catalog_coverage.csv', 'technique_coverage.csv', 'predictions.csv',
    'face_predictions.csv', 'metrics.csv', 'slices.csv',
    'robustness.csv', 'ablations.csv', 'resources.csv', 'report.md'
]

for fname in required:
    p = run_dir / fname
    assert p.exists(), f'Missing required deliverable: {fname}'
    print(f'  [PASS] Deliverable verified: {fname}')

assert (run_dir / 'review_examples').exists(), 'Missing review_examples directory!'

# Check prediction rows and metrics
preds = pd.read_csv(run_dir / 'predictions.csv')
assert len(preds) > 0, 'predictions.csv is empty'
assert not preds['continuous_score'].isna().any(), 'NaN values found in predictions'
assert not preds['decision'].isna().any(), 'NaN decisions found'

tech = pd.read_csv(run_dir / 'technique_coverage.csv')
assert len(tech) == 28, f'Expected 28 techniques, got {len(tech)}'

cat = pd.read_csv(run_dir / 'catalog_coverage.csv')
assert len(cat) == 51, f'Expected 51 catalog models, got {len(cat)}'

print('All deliverables and prediction constraints strictly satisfied.')
"@
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Deliverable validation failed!"
        Exit 1
    }

    Write-Host "[4/4] Phase B Evaluation and Deliverables Successfully Validated."
    Write-Host "================================================================="
    Write-Host "PHASE B BENCHMARK RUN COMPLETE."
    Write-Host "Report available at: reports/all_image_cases/run_20261124_phase_b/report.md"
    Write-Host "================================================================="
} else {
    Write-Host "STOPPING CONDITION: Stopped for owner review before Phase B."
    Write-Host "To execute Phase B on local case datasets, run:"
    Write-Host "  .\reproduce.ps1 -Phase B -Approved"
    Write-Host "or instruct: 'Continue with the case datasets'."
    Write-Host "================================================================="
}
