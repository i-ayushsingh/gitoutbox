<#
.SYNOPSIS
  Reproducible Windows x64 build & packaging script for GitOutbox.
  Uses dedicated CARGO_TARGET_DIR directories so Production, Preview, and QA
  builds never overwrite each other.
#>
param(
  [ValidateSet("production", "preview")]
  [string]$Channel = "production",
  [string]$ExpectedVersion = "",
  [switch]$SkipFrontendBuild
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

Push-Location $repoRoot
try {
  # 1. Version parity check
  $pkg = Get-Content -Path (Join-Path $repoRoot "package.json") -Raw | ConvertFrom-Json
  $version = $pkg.version
  if ($ExpectedVersion -and $ExpectedVersion -ne $version) {
    throw "Expected version '$ExpectedVersion' does not match package.json '$version'"
  }

  $coreToml = Get-Content -Path (Join-Path $repoRoot "crates\gitoutbox-core\Cargo.toml") -Raw
  $appToml = Get-Content -Path (Join-Path $repoRoot "src-tauri\Cargo.toml") -Raw
  $prodConf = Get-Content -Path (Join-Path $repoRoot "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json
  $prevConf = Get-Content -Path (Join-Path $repoRoot "src-tauri\tauri.preview.conf.json") -Raw | ConvertFrom-Json

  if ($coreToml -notmatch ('version\s*=\s*"' + [regex]::Escape($version) + '"')) {
    throw "crates/gitoutbox-core/Cargo.toml version mismatch (expected $version)"
  }
  if ($appToml -notmatch ('version\s*=\s*"' + [regex]::Escape($version) + '"')) {
    throw "src-tauri/Cargo.toml version mismatch (expected $version)"
  }
  if ($prodConf.version -ne $version -or $prevConf.version -ne $version) {
    throw "Tauri config version mismatch (expected $version)"
  }

  $settingsRaw = Get-Content -Path (Join-Path $repoRoot "src\components\SettingsView.tsx") -Raw
  if ($settingsRaw -notmatch ('App version:\s*' + [regex]::Escape($version))) {
    throw "SettingsView.tsx version mismatch (expected $version)"
  }
  Write-Host "[release-build] Version parity verified: $version"

  # 2. Multi-resolution icon verification
  $icoPath = Join-Path $repoRoot "src-tauri\icons\icon.ico"
  $icoBytes = [System.IO.File]::ReadAllBytes($icoPath)
  $icoCount = [BitConverter]::ToUInt16($icoBytes, 4)
  if ($icoCount -lt 6) {
    throw "src-tauri/icons/icon.ico has only $icoCount resolution(s); expected >= 6 (16-256)."
  }
  Write-Host "[release-build] icon.ico verified: $icoCount resolutions ($($icoBytes.Length) bytes)"

  # 3. Select channel-isolated config & target dir
  if ($Channel -eq "preview") {
    $configRel = "src-tauri/tauri.preview.conf.json"
    $targetDir = Join-Path $repoRoot "target\preview"
    $expectedProduct = "GitOutbox Preview"
    $expectedId = "app.gitoutbox.preview"
    $outDir = Join-Path $repoRoot "release-artifacts\preview"
    $prefix = "GitOutbox-Preview"
  } else {
    $configRel = "src-tauri/tauri.conf.json"
    $targetDir = Join-Path $repoRoot "target\production"
    $expectedProduct = "GitOutbox"
    $expectedId = "app.gitoutbox.desktop"
    $outDir = Join-Path $repoRoot "release-artifacts"
    $prefix = "GitOutbox"
  }

  # 4. Frontend build (optional skip if already built cleanly)
  if (-not $SkipFrontendBuild) {
    Write-Host "[release-build] Building frontend (npm run build)..."
    npm run build
    if ($LASTEXITCODE -ne 0) {
      throw "Frontend build failed (exit $LASTEXITCODE)"
    }
  }

  # 5. Build NSIS bundle in isolated CARGO_TARGET_DIR with path remapping (no qa-native / test-isolation)
  Write-Host "[release-build] Building $Channel NSIS installer in $targetDir..."
  $prevTarget = $env:CARGO_TARGET_DIR
  $prevEncoded = $env:CARGO_ENCODED_RUSTFLAGS
  $prevRustflags = $env:RUSTFLAGS
  $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE ".cargo" }
  $rustupHome = if ($env:RUSTUP_HOME) { $env:RUSTUP_HOME } else { Join-Path $env:USERPROFILE ".rustup" }
  $remapArgs = @(
    "--remap-path-prefix=$cargoHome=/cargo",
    "--remap-path-prefix=$rustupHome=/rustup",
    "--remap-path-prefix=$repoRoot=/gitoutbox"
  )
  if ($env:USERPROFILE) {
    $remapArgs += "--remap-path-prefix=$($env:USERPROFILE)=/user"
  }
  $env:CARGO_TARGET_DIR = $targetDir
  $env:CARGO_ENCODED_RUSTFLAGS = ($remapArgs -join [char]0x1f)
  Remove-Item Env:\RUSTFLAGS -ErrorAction SilentlyContinue
  try {
    npx tauri build --config $configRel --bundles nsis
    if ($LASTEXITCODE -ne 0) {
      throw "tauri build failed (exit $LASTEXITCODE)"
    }
  } finally {
    if ($null -eq $prevTarget) { Remove-Item Env:\CARGO_TARGET_DIR -ErrorAction SilentlyContinue } else { $env:CARGO_TARGET_DIR = $prevTarget }
    if ($null -eq $prevEncoded) { Remove-Item Env:\CARGO_ENCODED_RUSTFLAGS -ErrorAction SilentlyContinue } else { $env:CARGO_ENCODED_RUSTFLAGS = $prevEncoded }
    if ($null -eq $prevRustflags) { Remove-Item Env:\RUSTFLAGS -ErrorAction SilentlyContinue } else { $env:RUSTFLAGS = $prevRustflags }
  }

  $releaseBinDir = Join-Path $targetDir "release"
  $exeSrc = Join-Path $releaseBinDir "gitoutbox.exe"
  if (-not (Test-Path -LiteralPath $exeSrc)) {
    throw "Expected executable not found: $exeSrc"
  }

  # 6. Validate build identity via --gitoutbox-build-info
  $infoPath = Join-Path $env:TEMP ("gitoutbox-release-info-" + [Guid]::NewGuid().ToString("N") + ".json")
  try {
    $proc = Start-Process -FilePath $exeSrc -ArgumentList @("--gitoutbox-build-info", $infoPath) -Wait -PassThru -NoNewWindow
    if ($proc.ExitCode -ne 0 -or (-not (Test-Path -LiteralPath $infoPath))) {
      throw "Binary failed --gitoutbox-build-info check (exit $($proc.ExitCode))"
    }
    $infoRaw = (Get-Content -LiteralPath $infoPath -Raw).Trim()
  } finally {
    Remove-Item -LiteralPath $infoPath -Force -ErrorAction SilentlyContinue
  }
  $info = $infoRaw | ConvertFrom-Json
  if ($info.profile -ne "release") { throw "Build profile is not release: $infoRaw" }
  if ($info.version -ne $version) { throw "Binary version mismatch: $infoRaw" }
  if ($info.test_isolation) { throw "test_isolation MUST be false in release builds: $infoRaw" }
  if ($info.require_sandbox) { throw "require_sandbox MUST be false in release builds: $infoRaw" }
  if (-not $info.custom_protocol) { throw "custom_protocol MUST be true in bundled release builds: $infoRaw" }
  Write-Host "[release-build] Build info verified: $infoRaw"

  # 7. Validate PE version metadata
  $vi = (Get-Item -LiteralPath $exeSrc).VersionInfo
  if ($vi.ProductName -ne $expectedProduct) { throw "Unexpected ProductName '$($vi.ProductName)' (expected '$expectedProduct')" }
  if ($vi.CompanyName -ne "GitOutbox") { throw "Unexpected CompanyName '$($vi.CompanyName)' (expected 'GitOutbox')" }
  if (-not $vi.FileVersion.StartsWith($version)) { throw "Unexpected FileVersion '$($vi.FileVersion)' (expected '$version')" }
  Write-Host "[release-build] PE metadata verified: Product=$($vi.ProductName) Company=$($vi.CompanyName) Version=$($vi.FileVersion)"

  # 8. Find generated NSIS installer
  $nsisDir = Join-Path $releaseBinDir "bundle\nsis"
  $setupItem = Get-ChildItem -LiteralPath $nsisDir -Filter "*-setup.exe" | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
  if (-not $setupItem) {
    throw "No NSIS setup executable found under $nsisDir"
  }

  # 9. Prepare clean output directory
  if (Test-Path -LiteralPath $outDir) {
    Get-ChildItem -LiteralPath $outDir -Force | Remove-Item -Recurse -Force
  } else {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  }

  $setupName = "${prefix}_${version}_x64-setup.exe"
  $setupDst = Join-Path $outDir $setupName
  Copy-Item -LiteralPath $setupItem.FullName -Destination $setupDst -Force

  # 10. Package standalone ZIP (clearly labeled NOT portable storage)
  $stageDir = Join-Path $env:TEMP ("gitoutbox-zip-stage-" + [Guid]::NewGuid().ToString("N"))
  $zipName = "${prefix}_${version}_x64-standalone.zip"
  $zipDst = Join-Path $outDir $zipName
  try {
    New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
    Copy-Item -LiteralPath $exeSrc -Destination (Join-Path $stageDir "${prefix}.exe") -Force
    Copy-Item -LiteralPath (Join-Path $repoRoot "LICENSE") -Destination (Join-Path $stageDir "LICENSE") -Force
    Copy-Item -LiteralPath (Join-Path $repoRoot "docs\SMARTSCREEN_GUIDE.md") -Destination (Join-Path $stageDir "SMARTSCREEN_GUIDE.md") -Force

    $readmeText = @"
$expectedProduct $version — Windows x64 Standalone Package

1. Launch ${prefix}.exe directly — no installer is required.
2. Git must be installed and available on PATH for repository operations.
3. Because this build is currently unsigned, Windows SmartScreen may show a
   warning on first launch. See SMARTSCREEN_GUIDE.md for details.

IMPORTANT — Standalone vs. Portable Storage
-------------------------------------------
This ZIP is a standalone executable (no installer), NOT portable storage.
Application data (SQLite database, snapshots, logs, and settings) is stored in:
  %APPDATA%\$expectedId\

WebView2 browser profile data is stored in:
  %LOCALAPPDATA%\$expectedId\EBWebView\

Uninstalling or deleting ${prefix}.exe never deletes your Git repositories.
Project page: https://github.com/i-ayushsingh/gitoutbox
"@
    [System.IO.File]::WriteAllText((Join-Path $stageDir "README.txt"), $readmeText, [System.Text.UTF8Encoding]::new($false))
    Compress-Archive -Path (Join-Path $stageDir "*") -DestinationPath $zipDst -CompressionLevel Optimal -Force
  } finally {
    Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
  }

  # 11. Verify ZIP contents contain no stray/sensitive files
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($zipDst)
  try {
    $entries = $zip.Entries | ForEach-Object { $_.FullName }
    foreach ($e in $entries) {
      if ($e -match '\.(db|sqlite|log|env|key|pem|pfx)$') {
        throw "Unexpected sensitive/runtime file in standalone ZIP: $e"
      }
    }
    Write-Host "[release-build] ZIP contents verified: $($entries -join ', ')"
  } finally {
    $zip.Dispose()
  }

  # 11b. Artifact privacy scan (binary + installer + standalone ZIP text)
  $privacyFailures = [System.Collections.Generic.List[string]]::new()
  $winUser = $env:USERNAME
  $emailCheck = [regex]'[A-Za-z0-9._%+-]+@(gmail|yahoo|outlook|hotmail|proton|icloud)\.[A-Za-z]{2,}'
  $devPathCheck = [regex]'([A-Za-z]:\\(Users|Projects|home)\\(?!<|Public\\|example)[^\\/\s"]+\\(\.cargo|\.rustup|Projects|Gitoutbox)|/home/runner/|[A-Za-z]:\\a\\)'

  function Assert-ArtifactPrivacy([string]$Label, [byte[]]$Bytes) {
    $ascii = [System.Text.Encoding]::ASCII.GetString($Bytes)
    $utf16 = [System.Text.Encoding]::Unicode.GetString($Bytes)
    foreach ($encName in @("ascii", "utf16")) {
      $txt = if ($encName -eq "ascii") { $ascii } else { $utf16 }
      # Strip intentional public GitHub repo URLs before checking username substring
      $scrubbed = $txt -replace 'https?://(api\.)?github\.com/(repos/)?i-ayushsingh/gitoutbox[^\s"<>]*', ''
      if ($devPathCheck.IsMatch($scrubbed)) {
        $privacyFailures.Add("$Label ($encName): embedded absolute developer/CI path detected")
      }
      if ($emailCheck.IsMatch($scrubbed)) {
        $privacyFailures.Add("$Label ($encName): embedded personal email detected [redacted]")
      }
      if ($winUser -and $winUser.Length -ge 4 -and $scrubbed.IndexOf($winUser, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        # Ignore generic CI runner account names like "runneradmin" only if not matching real local username
        $privacyFailures.Add("$Label ($encName): embedded build username detected [redacted]")
      }
    }
  }

  Assert-ArtifactPrivacy "gitoutbox.exe" ([System.IO.File]::ReadAllBytes($exeSrc))
  Assert-ArtifactPrivacy $setupName ([System.IO.File]::ReadAllBytes($setupDst))
  $zipCheck = [System.IO.Compression.ZipFile]::OpenRead($zipDst)
  try {
    foreach ($entry in $zipCheck.Entries) {
      if ($entry.FullName -match '\.(txt|md)$') {
        $ms = New-Object System.IO.MemoryStream
        $es = $entry.Open(); $es.CopyTo($ms); $es.Dispose()
        Assert-ArtifactPrivacy "ZIP:$($entry.FullName)" ($ms.ToArray())
        $ms.Dispose()
      }
    }
  } finally {
    $zipCheck.Dispose()
  }
  if ($privacyFailures.Count -gt 0) {
    Write-Host "[release-build] PRIVACY CHECK FAILED:" -ForegroundColor Red
    $privacyFailures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    throw "Artifact privacy validation failed ($($privacyFailures.Count) issue(s))."
  }
  Write-Host "[release-build] Artifact privacy verified (0 personal paths/usernames/emails)."

  # 12. Generate SHA256SUMS.txt
  $sumLines = @($setupDst, $zipDst) | ForEach-Object {
    $h = (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant()
    "$h  $([System.IO.Path]::GetFileName($_))"
  }
  $sumsPath = Join-Path $outDir "SHA256SUMS.txt"
  [System.IO.File]::WriteAllText($sumsPath, (($sumLines -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))

  Write-Host "[release-build] SUCCESS ($Channel $version):" -ForegroundColor Green
  Get-ChildItem -LiteralPath $outDir -File | ForEach-Object {
    Write-Host ("  - {0} ({1:N0} bytes)" -f $_.Name, $_.Length)
  }
  Write-Host "[release-build] Checksums:"
  $sumLines | ForEach-Object { Write-Host "  $_" }
} finally {
  Pop-Location
}
