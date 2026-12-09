param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]] $CliArguments
)

$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location $projectRoot
try {
    & py -3.12 -m model_testing_and_scoring @CliArguments
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
