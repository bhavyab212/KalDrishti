param([Parameter(Mandatory)][string]$ResearchRoot, [Parameter(Mandatory)][string]$ClipArchive)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$library = Join-Path $project 'model-library'
$bench = (Resolve-Path -LiteralPath $ResearchRoot).Path
$local = Join-Path $bench '.local'
$basePython = (& py -3 -c 'import sys; print(sys.executable)').Trim()
if ($LASTEXITCODE -ne 0) { throw 'A local Python model runtime is required.' }
function Copy-Dependency([string]$source, [string]$destination) {
    $entry = Get-Item -LiteralPath $source
    if (!$entry.PSIsContainer) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
        Copy-Item -LiteralPath $entry.FullName -Destination $destination
        return
    }
    foreach ($file in Get-ChildItem -LiteralPath $entry.FullName -Recurse -File) {
        $relative = [System.IO.Path]::GetRelativePath($entry.FullName, $file.FullName)
        if ($relative -match '(^|[\\/])(\.git|\.cache|__pycache__)([\\/]|$)') { continue }
        $target = Join-Path $destination $relative
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
        Copy-Item -LiteralPath $file.FullName -Destination $target
    }
}
function Assert-SHA([string]$file, [string]$expected) {
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ine $expected) { throw "Unexpected SHA-256 for $file" }
}
$screen = Join-Path $library 'smaug'
$generative = Join-Path $library 'dinolizer'
$tamper = Join-Path $library 'trufor'
$faces = Join-Path $library 'dfd-hr'
Copy-Dependency "$local/models/smaug_ai_image_detector" $screen
Copy-Dependency "$local/models/phase_b_preparation/dinolizer/dinolizer.ckpt" "$generative/dinolizer.ckpt"
Copy-Dependency "$local/model_sources/phase_b_dinolizer/networks" "$generative/upstream/networks"
Copy-Dependency "$local/model_sources/phase_b_dinolizer/utils" "$generative/upstream/utils"
Copy-Dependency "$local/model_sources/phase_b_dinolizer/README.md" "$generative/upstream/README.md"
Copy-Dependency "$local/models/traditional_manipulation/trufor_ph3/trufor.pth.tar" "$tamper/trufor.pth.tar"
Copy-Dependency "$bench/models_impl/trufor/models" "$tamper/upstream/models"
Copy-Dependency "$bench/models_impl/trufor/config.py" "$tamper/upstream/config.py"
Copy-Dependency "$bench/models_impl/trufor/trufor.yaml" "$tamper/upstream/trufor.yaml"
Copy-Dependency "$local/models/phase_b_preparation/dfd_hr/config.yaml" "$faces/config.yaml"
Copy-Dependency "$local/models/phase_b_preparation/dfd_hr/model.safetensors" "$faces/model.safetensors"
Copy-Dependency "$local/models/phase_b_preparation/dfd_hr/README.md" "$faces/README.md"
Copy-Dependency "$local/model_sources/phase_b_mars/src/mars" "$faces/upstream/mars"
Copy-Dependency $ClipArchive "$faces/ViT-L-14.pt"
Assert-SHA "$generative/dinolizer.ckpt" '96cb26f2536919d67b75a5aff195b683a1d8590fe596e6f1260ab7950883e2a2'
Assert-SHA "$tamper/trufor.pth.tar" 'ac1d90e329a72e0d66e8665e123a19e94bfae3209c3ef8a4f9ca3b91578c7844'
Assert-SHA "$faces/model.safetensors" '6c2ff2f79617db994703972058a87937b3dddd89612549aa08f3ae511884f3f5'
Assert-SHA "$screen/model.safetensors" 'c5ae3fac7470126f25d2dca2386d8728f7c828fae53e8ac9eb006937821ea006'
$clipSource = Get-Content -Raw "$faces/upstream/mars/models/dfd_hr/clip.py"
$clipDigest = [regex]::Match($clipSource, '([0-9a-f]{64})/ViT-L-14\.pt').Groups[1].Value
if (!$clipDigest) { throw 'OpenAI CLIP digest is absent from the upstream module.' }
Assert-SHA "$faces/ViT-L-14.pt" $clipDigest
function Inventory([string]$folder, [string]$python) {
    $result = [ordered]@{}
    foreach ($file in Get-ChildItem -LiteralPath $folder -Recurse -File | Sort-Object FullName) {
        if ($file.DirectoryName -match '\\__pycache__(\\|$)') { continue }
        $name = [System.IO.Path]::GetRelativePath($folder, $file.FullName).Replace('\', '/')
        $result[$name] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    return @{ root = $folder; runtime = $python; files = $result }
}
$manifest = @{
    schema = 1
    profiles = @{
        screen = Inventory $screen (Resolve-Path -LiteralPath "$local/venvs/smaug/Scripts/python.exe").Path
        generative = Inventory $generative $basePython
        tamper = Inventory $tamper $basePython
        faces = Inventory $faces $basePython
    }
}
$output = Join-Path $library 'manifest.json'
if (Test-Path -LiteralPath $output) {
    $current = Get-Content -LiteralPath $output -Raw | ConvertFrom-Json
    if ($current.schema -ne 1) { throw 'The existing model manifest has an unsupported schema.' }
    foreach ($entry in $current.profiles.PSObject.Properties) {
        if (!$manifest.profiles.ContainsKey($entry.Name)) { $manifest.profiles[$entry.Name] = $entry.Value }
    }
}
$manifest | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 $output
Write-Output $output
