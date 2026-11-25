$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $project 'runtime'
$version = '3.12.10'
$zip = Join-Path ([System.IO.Path]::GetTempPath()) "kaldrishti-python-$version-embed-amd64.zip"
if (!(Test-Path (Join-Path $runtime 'python.exe'))) {
    Invoke-WebRequest "https://www.python.org/ftp/python/$version/python-$version-embed-amd64.zip" -OutFile $zip
    Expand-Archive -LiteralPath $zip -DestinationPath $runtime
}
$site = Join-Path $runtime 'Lib/site-packages'
py -3 -m pip install --disable-pip-version-check --no-deps --only-binary=:all: --platform win_amd64 --implementation cp --python-version 3.12 --target $site 'numpy==1.26.4' 'opencv-python-headless==4.11.0.86' 'Pillow==12.3.0'
if ($LASTEXITCODE -ne 0) { throw 'Could not prepare image runtime.' }
@('python312.zip', '.', 'Lib\site-packages') | Set-Content -Encoding ascii (Join-Path $runtime 'python312._pth')
& (Join-Path $runtime 'python.exe') -s -B -c 'from PIL import Image; import cv2,numpy; assert cv2.SIFT_create()'
if ($LASTEXITCODE -ne 0) { throw 'Embedded runtime self-test failed.' }
