param(
    [Parameter(Mandatory)][string]$ResearchRoot,
    [string]$AppModelCache = "$env:LOCALAPPDATA/KalDrishti/models"
)
$ErrorActionPreference = 'Stop'
$library = Join-Path (Split-Path -Parent $PSScriptRoot) 'model-library'
$manifestPath = Join-Path $library 'manifest.json'
$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json -AsHashtable
$runtime = (& py -3 -c 'import sys; print(sys.executable)').Trim()
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $runtime)) { throw 'Python 3 runtime could not be resolved.' }
$models = Join-Path $ResearchRoot '.local/models'
$definitions = @{
    swin = @{ root = "$models/haywoodsloan_swinv2"; weight = 'model.safetensors'; config = @('config.json','preprocessor_config.json'); sha = '3a4439d47a41dc62ef1b4ca5067f2954da0652e8c3ced36705820adc6c1abe31' }
    detectra = @{ root = "$models/detectra_v1"; weight = 'model.safetensors'; config = @(); sha = '6ba0d02023ec9272f60c2ab61a53dae8dba815c38f809b11b86bf3aa15acdfab' }
    commfor = @{ root = "$AppModelCache/image_aigi_commfor"; weight = 'model.safetensors'; config = @(); sha = 'b89f36275f3bf5e2b040eee36597a8f19db051bff9a473a9cf7b2466284fb387' }
    dima = @{ root = "$AppModelCache/image_aigi"; weight = 'model.safetensors'; config = @('config.json','preprocessor_config.json'); sha = '4f5d0d4e8e6475faccca9385a2869648bb1f18d3f64c0239ad2bca909d3adc50' }
    sbi = @{ root = "$models/face_manipulation/sbi_detector"; weight = 'model.pth'; config = @(); sha = 'a52f6712ed0512ad9d68af16d58baba516a6af1aba69428d774b05ed65956216' }
    mvss = @{ root = "$models/traditional_manipulation/mvss_net"; weight = 'mvssnet_casia.pt'; config = @(); sha = '080bc6c3aae59f748b547dbf090786fe9d31a6e50749daaa40871e298d6a7e50' }
}
function Digest([string]$file) {
    (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
}
foreach ($id in $definitions.Keys) {
    $entry = $definitions[$id]
    $destination = Join-Path $library $id
    New-Item -ItemType Directory -Force -Path $destination | Out-Null
    $files = [ordered]@{}
    $weight = Join-Path $entry.root $entry.weight
    if ((Digest $weight) -ne $entry.sha) { throw "Checkpoint digest mismatch for $id." }
    foreach ($name in @($entry.weight) + $entry.config) {
        Copy-Item -LiteralPath (Join-Path $entry.root $name) -Destination $destination
        $files[$name] = Digest (Join-Path $destination $name)
    }
    if ($id -eq 'mvss') {
        $code = Join-Path $ResearchRoot 'models_impl/mvss_net/mvssnet.py'
        if ((Digest $code) -ne '4173d4bb041109731c16c3b8b5477ad88d31d554bd62d73753cd2130c578202f') { throw 'MVSS benchmark implementation digest mismatch.' }
        New-Item -ItemType Directory -Force -Path "$destination/upstream" | Out-Null
        Copy-Item -LiteralPath $code -Destination "$destination/upstream/mvssnet.py"
        $files['upstream/mvssnet.py'] = Digest "$destination/upstream/mvssnet.py"
    }
    $manifest.profiles[$id] = @{ root = $destination; runtime = $runtime; files = $files }
}
$tempPath = $manifestPath + '.tmp'
$manifest | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8NoBOM -LiteralPath $tempPath
[IO.File]::Move($tempPath, $manifestPath, $true)
Write-Output "$($manifest.profiles.Count) profiles in $manifestPath"
