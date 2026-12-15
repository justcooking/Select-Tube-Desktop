$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$SidecarDir = Join-Path $RootDir "extractor-sidecar"
$TargetBinDir = Join-Path $RootDir "src-tauri\bin"
$TargetJar = Join-Path $TargetBinDir "extractor-sidecar-all.jar"

# Find gradle or a sibling gradlew.bat (e.g. from Select-Tube Android repo)
$GradleCmd = $null
if (Get-Command gradle -ErrorAction SilentlyContinue) {
    $GradleCmd = "gradle"
} else {
    $SiblingGradlew = Join-Path (Split-Path -Parent $RootDir) "Select-Tube\gradlew.bat"
    if (Test-Path $SiblingGradlew) {
        $GradleCmd = $SiblingGradlew
    }
}

if (-not $GradleCmd) {
    Write-Error "Gradle not found on PATH (and no ..\Select-Tube\gradlew.bat found). Install Gradle via 'winget install Gradle.Gradle' or add it to PATH."
    exit 1
}

Write-Host "Building NewPipeExtractor sidecar with $GradleCmd ..." -ForegroundColor Cyan
Push-Location $SidecarDir
try {
    & $GradleCmd fatJar --no-daemon
    if ($LASTEXITCODE -ne 0) {
        throw "Gradle fatJar build failed with exit code $LASTEXITCODE"
    }
} finally {
    Pop-Location
}

$BuiltJar = Join-Path $SidecarDir "build\libs\extractor-sidecar-all.jar"
if (-not (Test-Path $BuiltJar)) {
    throw "Expected JAR not found at $BuiltJar"
}

New-Item -ItemType Directory -Force -Path $TargetBinDir | Out-Null
Copy-Item -Force $BuiltJar $TargetJar
Write-Host "Built and copied sidecar JAR to $TargetJar" -ForegroundColor Green
