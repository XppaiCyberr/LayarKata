param(
    [switch]$Rebuild,
    [switch]$NoBrowser,
    [switch]$Tray
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$WebDir = Join-Path $Root "web"
$ServerDir = Join-Path $Root "server"

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Write-Host "uv is required to run LayarKata." -ForegroundColor Red
    Write-Host "Install it in PowerShell with:  winget install astral-sh.uv" -ForegroundColor Yellow
    exit 1
}

if (-not (Test-Path (Join-Path $ServerDir ".venv"))) {
    Write-Host "First-time setup: installing Python 3.12 & CUDA speech dependencies..." -ForegroundColor Cyan
    Push-Location $ServerDir
    try {
        uv sync
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }
}

if ($Rebuild -or -not (Test-Path (Join-Path $WebDir "dist\overlay\index.html"))) {
    if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
        Write-Host "pnpm is required to build the web UI." -ForegroundColor Red
        Write-Host "Install Node.js + pnpm:  winget install OpenJS.NodeJS.LTS ; corepack enable pnpm" -ForegroundColor Yellow
        exit 1
    }
    Write-Host "Building web overlay & Studio Panel..." -ForegroundColor Cyan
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

if ($Tray) {
    $PythonW = Join-Path $ServerDir ".venv\Scripts\pythonw.exe"
    $ArgsList = @("-m", "app", "--tray")
    if (-not $NoBrowser) { $ArgsList += "--open" }
    if (Test-Path $PythonW) {
        Write-Host "Starting LayarKata in the Windows System Tray..." -ForegroundColor Green
        Start-Process -FilePath $PythonW -ArgumentList $ArgsList -WorkingDirectory $ServerDir
        exit 0
    }
    Push-Location $ServerDir
    try {
        $env:PYTHONIOENCODING = "utf-8"
        uv run python @ArgsList
    } finally {
        Pop-Location
    }
    exit $LASTEXITCODE
}

Write-Host ""
Write-Host "LayarKata (Indonesian · local GPU)" -ForegroundColor Green
Write-Host "  Studio panel  : http://127.0.0.1:7777/panel/"
Write-Host "  OBS overlay   : http://127.0.0.1:7777/overlay/"
Write-Host "  Press Ctrl+C to stop."
Write-Host ""

$RunArgs = @("-m", "app")
if (-not $NoBrowser) { $RunArgs += "--open" }

Push-Location $ServerDir
try {
    $env:PYTHONIOENCODING = "utf-8"
    uv run python @RunArgs
} finally {
    Pop-Location
}
