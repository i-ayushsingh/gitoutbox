<#
.SYNOPSIS
  Build the dedicated, isolated native QA binary into target/qa-native/.
  Never touches target/release/ or target/debug/ so ordinary builds, tests,
  or benchmarks (target/qa-bench/) can never overwrite the QA artifact.
#>
param(
  [switch]$SkipFrontendBuild
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$qaTargetDir = Join-Path $repoRoot "target\qa-native"
$exePath = Join-Path $qaTargetDir "release\gitoutbox.exe"
$manifestPath = Join-Path $qaTargetDir "qa-build-manifest.json"

Push-Location $repoRoot
try {
  if (-not $SkipFrontendBuild) {
    Write-Host "[qa-build] Building frontend bundle (npm run build)..."
    npm run build
    if ($LASTEXITCODE -ne 0) {
      throw "Frontend build failed with exit code $LASTEXITCODE"
    }
  }

  $distHtmlPath = Join-Path $repoRoot "dist\index.html"
  if (-not (Test-Path $distHtmlPath)) {
    throw "Missing dist\index.html. Run without -SkipFrontendBuild."
  }
  $distHtml = Get-Content -Path $distHtmlPath -Raw
  $entryMatch = [regex]::Match($distHtml, 'assets/(index-[^"]+\.js)')
  if (-not $entryMatch.Success) {
    throw "Could not determine Vite entry asset hash from dist\index.html"
  }
  $distEntry = $entryMatch.Groups[1].Value

  Write-Host "[qa-build] Compiling dedicated qa-native binary into target\qa-native\..."
  $prevTargetDir = $env:CARGO_TARGET_DIR
  $env:CARGO_TARGET_DIR = $qaTargetDir
  try {
    cargo build -p gitoutbox --release --bin gitoutbox --features "qa-native"
    if ($LASTEXITCODE -ne 0) {
      throw "cargo build failed with exit code $LASTEXITCODE"
    }
  } finally {
    if ($null -eq $prevTargetDir) {
      Remove-Item Env:\CARGO_TARGET_DIR -ErrorAction SilentlyContinue
    } else {
      $env:CARGO_TARGET_DIR = $prevTargetDir
    }
  }

  if (-not (Test-Path $exePath)) {
    throw "Expected QA artifact not found at: $exePath"
  }

  $infoFile = Join-Path $env:TEMP ("gitoutbox-build-info-" + [Guid]::NewGuid().ToString("N") + ".json")
  try {
    $proc = Start-Process -FilePath $exePath -ArgumentList @("--gitoutbox-build-info", $infoFile) -Wait -PassThru -NoNewWindow
    if ($proc.ExitCode -ne 0 -or (-not (Test-Path $infoFile))) {
      throw "QA binary failed --gitoutbox-build-info check (exit $($proc.ExitCode))"
    }
    $infoRaw = (Get-Content -Path $infoFile -Raw).Trim()
  } finally {
    Remove-Item -LiteralPath $infoFile -Force -ErrorAction SilentlyContinue
  }
  $info = $infoRaw | ConvertFrom-Json
  if (-not ($info.test_isolation -and $info.custom_protocol -and $info.require_sandbox)) {
    throw "QA binary reported invalid flags: $infoRaw"
  }

  $sha256 = (Get-FileHash -Path $exePath -Algorithm SHA256).Hash.ToLowerInvariant()
  $manifest = [ordered]@{
    exe_path        = $exePath
    exe_sha256      = $sha256
    version         = $info.version
    profile         = $info.profile
    test_isolation  = [bool]$info.test_isolation
    custom_protocol = [bool]$info.custom_protocol
    require_sandbox = [bool]$info.require_sandbox
    schema_version  = [int]$info.schema_version
    dist_entry      = $distEntry
    built_at        = (Get-Date).ToUniversalTime().ToString("o")
  }
  $manifestJson = $manifest | ConvertTo-Json -Depth 4
  [System.IO.File]::WriteAllText($manifestPath, $manifestJson + "`n", [System.Text.UTF8Encoding]::new($false))
  Write-Host "[qa-build] Ready: $exePath"
  Write-Host "[qa-build] SHA-256: $sha256"
  Write-Host "[qa-build] Build info: $infoRaw"
  Write-Host "[qa-build] Manifest: $manifestPath"
} finally {
  Pop-Location
}
