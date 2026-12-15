$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$PublicLogo = Join-Path $RootDir "public\logo.png"
$SiblingLogo = Join-Path (Split-Path -Parent $RootDir) "Select-Tube\docs\assets\icon.png"
$RemoteLogoUrl = "https://raw.githubusercontent.com/justcooking/Select-Tube/main/docs/assets/icon.png"

New-Item -ItemType Directory -Force -Path (Join-Path $RootDir "public") | Out-Null

if (Test-Path $SiblingLogo) {
    Write-Host "Copying SelectTube logo from sibling Android repo ($SiblingLogo)..." -ForegroundColor Cyan
    Copy-Item -Force $SiblingLogo $PublicLogo
} else {
    Write-Host "Downloading SelectTube logo from justcooking/Select-Tube..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri $RemoteLogoUrl -OutFile $PublicLogo
}

Write-Host "Generating Windows/Desktop app icons from public/logo.png..." -ForegroundColor Cyan
Push-Location $RootDir
try {
    npx tauri icon public/logo.png
    if ($LASTEXITCODE -ne 0) {
        throw "npx tauri icon failed with exit code $LASTEXITCODE"
    }
} finally {
    Pop-Location
}

Write-Host "SelectTube brand logo and desktop app icons updated." -ForegroundColor Green
