param(
    [int]$QuickLimit = 0
)

$ErrorActionPreference = "Stop"
$BenchmarkRoot = "D:\KalDrishti\model_testing_and_scoring"
Set-Location $BenchmarkRoot

$env:HF_HUB_OFFLINE = "1"
$env:PYTHONUNBUFFERED = "1"

Write-Host "=== Running KalDrishti Case-Specific Image Forensics Benchmark (QuickLimit=$QuickLimit) ==="
py -3.12 -m case_forensics_benchmark.run_benchmark --quick-limit $QuickLimit
if ($LASTEXITCODE -ne 0) {
    throw "Benchmark execution failed with exit code $LASTEXITCODE"
}
