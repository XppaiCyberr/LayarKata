param(
    [switch]$Rebuild,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$WebDir = Join-Path $Root "web"
$ServerDir = Join-Path $Root "server"

if ($Rebuild -or -not (Test-Path (Join-Path $WebDir "dist\overlay\index.html"))) {
    Write-Host "Building web overlay & control panel..." -ForegroundColor Cyan
    Push-Location $WebDir
    try {
        if (-not (Test-Path "node_modules")) {
            pnpm install
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        pnpm build
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }
}

Write-Host ""
Write-Host "LayarKata (Indonesian · local GPU)" -ForegroundColor Green
Write-Host "  Control panel : http://127.0.0.1:7777/panel/"
Write-Host "  OBS overlay   : http://127.0.0.1:7777/overlay/"
Write-Host "  Press Ctrl+C to stop."
Write-Host ""

if (-not $NoBrowser) {
    Start-Process "http://127.0.0.1:7777/panel/"
}

Push-Location $ServerDir
try {
    $env:PYTHONIOENCODING = "utf-8"
    uv run python -m app
} finally {
    Pop-Location
}
