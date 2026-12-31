<#
.SYNOPSIS
  Launch GitOutbox in an isolated native test sandbox (Phase 7B / 8D).
  Uses ONLY the dedicated target\qa-native\release\gitoutbox.exe artifact
  (never target\release\ or target\debug\) and verifies BOTH the build
  manifest SHA-256 and live --gitoutbox-build-info JSON before launch.
  Only deletes the sandbox directory on exit when BOTH:
    1) this script created it (no -SandboxDir supplied), AND
    2) -KeepOnExit is NOT specified, AND
    3) the directory carries the launcher-owned marker file.
#>
param(
  [string]$SandboxDir,
  [switch]$KeepOnExit,
  [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$qaTargetDir = Join-Path $repoRoot "target\qa-native"
$exe = Join-Path $qaTargetDir "release\gitoutbox.exe"
$manifestPath = Join-Path $qaTargetDir "qa-build-manifest.json"
$prodDir = Join-Path $env:APPDATA "app.gitoutbox.desktop"

if ($Rebuild -or (-not (Test-Path $exe)) -or (-not (Test-Path $manifestPath))) {
  Write-Host "[launch-sandbox] Dedicated QA artifact missing or -Rebuild specified; building..."
  & (Join-Path $PSScriptRoot "qa-build.ps1")
  if ($LASTEXITCODE -ne 0) {
    throw "qa-build.ps1 failed with exit code $LASTEXITCODE"
  }
}

# Verify executable stays strictly inside target\qa-native\
$resolvedExe = (Resolve-Path $exe).Path
$resolvedQaRoot = (Resolve-Path $qaTargetDir).Path
if (-not $resolvedExe.StartsWith($resolvedQaRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to launch executable outside target\qa-native\: $resolvedExe"
}

# Verify manifest SHA-256 + live machine-readable build identity
$manifest = Get-Content -Path $manifestPath -Raw | ConvertFrom-Json
$actualHash = (Get-FileHash -Path $resolvedExe -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualHash -ne $manifest.exe_sha256) {
  throw "QA artifact hash mismatch! Expected $($manifest.exe_sha256), got $actualHash. Re-run tools/qa-build.ps1."
}
$infoFile = Join-Path $env:TEMP ("gitoutbox-build-info-" + [Guid]::NewGuid().ToString("N") + ".json")
try {
  $proc = Start-Process -FilePath $resolvedExe -ArgumentList @("--gitoutbox-build-info", $infoFile) -Wait -PassThru -NoNewWindow
  if ($proc.ExitCode -ne 0 -or (-not (Test-Path $infoFile))) {
    throw "QA artifact failed --gitoutbox-build-info check (exit $($proc.ExitCode))."
  }
  $infoRaw = (Get-Content -Path $infoFile -Raw).Trim()
} finally {
  Remove-Item -LiteralPath $infoFile -Force -ErrorAction SilentlyContinue
}
$info = $infoRaw | ConvertFrom-Json
if (-not ($info.test_isolation -and $info.custom_protocol -and $info.require_sandbox)) {
  throw "Refusing to launch non-isolated binary: $infoRaw"
}

# Validate or create sandbox directory
$launcherOwned = $false
if ([string]::IsNullOrWhiteSpace($SandboxDir)) {
  $SandboxDir = Join-Path $env:TEMP ("gitoutbox-sandbox-" + (Get-Date -Format "yyyyMMdd-HHmmss") + "-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
  $launcherOwned = $true
} else {
  if (-not [System.IO.Path]::IsPathRooted($SandboxDir)) {
    throw "SandboxDir must be an absolute path: $SandboxDir"
  }
  $fullCandidate = [System.IO.Path]::GetFullPath($SandboxDir).TrimEnd('\')
  $fullProd = [System.IO.Path]::GetFullPath($prodDir).TrimEnd('\')
  if ($fullCandidate.Equals($fullProd, [System.StringComparison]::OrdinalIgnoreCase) -or
      $fullCandidate.StartsWith($fullProd + '\', [System.StringComparison]::OrdinalIgnoreCase) -or
      $fullProd.StartsWith($fullCandidate + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to use SandboxDir overlapping production app data: $fullCandidate"
  }
}

New-Item -ItemType Directory -Force -Path $SandboxDir | Out-Null
New-Item -ItemType File -Force -Path (Join-Path $SandboxDir ".gitoutbox-test-sandbox") | Out-Null
$ownerMarker = Join-Path $SandboxDir ".gitoutbox-launcher-owned"
if ($launcherOwned) {
  Set-Content -Path $ownerMarker -Value "created-by-launch-sandbox.ps1" -NoNewline
}

$resolvedSandbox = (Resolve-Path $SandboxDir).Path
$prevSandboxEnv = $env:GITOUTBOX_TEST_APP_DATA_DIR
$env:GITOUTBOX_TEST_APP_DATA_DIR = $resolvedSandbox
Write-Host "Launching dedicated qa-native GitOutbox in isolated sandbox: $resolvedSandbox"

try {
  & $resolvedExe
} finally {
  if ($null -eq $prevSandboxEnv) {
    Remove-Item Env:\GITOUTBOX_TEST_APP_DATA_DIR -ErrorAction SilentlyContinue
  } else {
    $env:GITOUTBOX_TEST_APP_DATA_DIR = $prevSandboxEnv
  }
  if ($launcherOwned -and (-not $KeepOnExit) -and (Test-Path $ownerMarker)) {
    try {
      Remove-Item -LiteralPath $resolvedSandbox -Recurse -Force -ErrorAction Stop
      Write-Host "Removed launcher-owned disposable sandbox: $resolvedSandbox"
    } catch {
      Write-Host "Could not remove sandbox yet (file lock still releasing): $resolvedSandbox"
    }
  } else {
    Write-Host "Sandbox retained at: $resolvedSandbox"
  }
}
