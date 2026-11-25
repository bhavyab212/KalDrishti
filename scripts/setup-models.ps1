param(
    [ValidateSet('quick','synthesis')][string]$Scope = 'quick',
    [ValidateSet('cpu','cu124')][string]$Device = 'cpu'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$index = "https://download.pytorch.org/whl/$Device"

function Set-UpRuntime([string]$Folder, [string]$Torch, [string]$Vision, [string]$Requirements) {
    $envDir = Join-Path $root $Folder
    $python = Join-Path $envDir 'Scripts/python.exe'
    if (!(Test-Path -LiteralPath $python)) {
        & py -3.12 -m venv $envDir
        if ($LASTEXITCODE -ne 0) { throw "Could not create $envDir" }
    }
    $expectedTorch = "$Torch+$Device"
    $expectedVision = "$Vision+$Device"
    & $python -c 'import importlib.metadata as m, sys; sys.exit(not all(m.version(k) == v for k,v in zip(("torch","torchvision"),sys.argv[1:])))' $expectedTorch $expectedVision 2>$null
    if ($LASTEXITCODE -ne 0) {
        & $python -m pip install --upgrade --index-url $index "torch==$expectedTorch" "torchvision==$expectedVision"
        if ($LASTEXITCODE -ne 0) { throw "Could not install PyTorch for $Folder" }
    }
    & $python -m pip install -r (Join-Path $root $Requirements)
    if ($LASTEXITCODE -ne 0) { throw "Could not install dependencies for $Folder" }
    & $python -m pip check
    if ($LASTEXITCODE -ne 0) { throw "Conflicting dependencies in $Folder" }
}

Set-UpRuntime '.venv-models' '2.4.1' '0.19.1' 'requirements-models.txt'
Set-UpRuntime '.venv-smaug' '2.6.0' '0.21.0' 'requirements-smaug.txt'
& py -3.12 (Join-Path $PSScriptRoot 'download-image-models.py') --scope $Scope
if ($LASTEXITCODE -ne 0) { throw 'Model download or verification failed.' }
