<#
.SYNOPSIS
  Launch GitOutbox in an isolated native test sandbox (Phase 7B).
  Never touches production %APPDATA% or attaches to a running production instance.
#>
param(
  [string]$SandboxDir = (Join-Path $env:TEMP ("gitoutbox-sandbox-" + (Get-Date -Format "yyyyMMdd-HHmmss"))),
  [switch]$KeepOnExit
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $SandboxDir | Out-Null
New-Item -ItemType File -Force -Path (Join-Path $SandboxDir ".gitoutbox-test-sandbox") | Out-Null

$exe = Join-Path $PSScriptRoot "..\target\debug\gitoutbox.exe"
if (-not (Test-Path $exe)) {
  Write-Host "Building debug binary with test-isolation feature..."
  cargo build -p gitoutbox --bin gitoutbox --features test-isolation
}

$env:GITOUTBOX_TEST_APP_DATA_DIR = (Resolve-Path $SandboxDir).Path
Write-Host "Launching GitOutbox in isolated sandbox: $($env:GITOUTBOX_TEST_APP_DATA_DIR)"
& $exe

if (-not $KeepOnExit) {
  Write-Host "Sandbox retained at: $SandboxDir (pass -KeepOnExit explicitly or delete manually)."
}
