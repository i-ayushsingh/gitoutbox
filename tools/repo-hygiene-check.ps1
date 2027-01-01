<#
.SYNOPSIS
  Lightweight repository hygiene check for GitOutbox.
  Scans tracked files present in the working tree for accidental secrets,
  personal absolute paths, unexpected binaries, databases, and oversized files.
  Never prints discovered secret values.
#>
param(
  [int]$MaxFileKB = 1500
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$failures = [System.Collections.Generic.List[string]]::new()

Push-Location $repoRoot
try {
  $tracked = git ls-files | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $repoRoot $_)) }

  # 1. Forbidden file types / paths
  $forbiddenExt = @(".db", ".sqlite", ".sqlite3", ".db-wal", ".db-shm", ".exe", ".msi", ".zip", ".log", ".pfx", ".p12", ".key", ".pem")
  foreach ($rel in $tracked) {
    $lower = $rel.ToLowerInvariant()
    foreach ($ext in $forbiddenExt) {
      if ($lower.EndsWith($ext)) {
        $failures.Add("Forbidden tracked file extension: $rel")
      }
    }
    if ($lower -match '^(builds/|target/|node_modules/|dist/|internal development workspace/|\.agents/|\.opencode/)') {
      $failures.Add("Forbidden internal/generated directory tracked: $rel")
    }
    $item = Get-Item -LiteralPath (Join-Path $repoRoot $rel)
    $kb = [math]::Round($item.Length / 1024, 1)
    if ($kb -gt $MaxFileKB) {
      $failures.Add("Oversized tracked file ($kb KB > $MaxFileKB KB): $rel")
    }
  }

  # 2. Text content checks (skip lockfiles, binary assets, and self-script)
  $textFiles = $tracked | Where-Object {
    $_ -notmatch '(Cargo\.lock|package-lock\.json|skills-lock\.json|repo-hygiene-check\.ps1)$' -and
    $_ -notmatch '\.(png|ico|icns|bmp|jpg|jpeg|webp|woff2?)$'
  }

  $secretPatterns = @(
    @{ Name = "Private key header"; Regex = 'BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY' },
    @{ Name = "GitHub PAT"; Regex = '\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b' },
    @{ Name = "AWS Access Key"; Regex = '\bAKIA[0-9A-Z]{16}\b' }
  )
  $absPathRegex = 'file:///c:/|c:\\Projects\\Projects\\Gitoutbox|C:\\Users\\(?!<|username|user\b|example|Public\\)[A-Za-z0-9._-]+'
  $emailRegex = '[A-Za-z0-9._%+-]+@(gmail|yahoo|outlook|hotmail|proton|icloud)\.[A-Za-z]{2,}'

  foreach ($rel in $textFiles) {
    $full = Join-Path $repoRoot $rel
    $lines = Get-Content -LiteralPath $full -ErrorAction SilentlyContinue
    if (-not $lines) { continue }
    $lineNo = 0
    foreach ($line in $lines) {
      $lineNo++
      if ($rel -ne "src-tauri/tests/phase7b_security.rs") {
        foreach ($p in $secretPatterns) {
          if ($line -match $p.Regex) {
            $failures.Add("Potential secret ($($p.Name)) at ${rel}:${lineNo} [value redacted]")
          }
        }
      }
      if ($line -match $absPathRegex) {
        $failures.Add("Personal absolute path at ${rel}:${lineNo}")
      }
      if ($line -match $emailRegex) {
        $failures.Add("Personal email address at ${rel}:${lineNo} [value redacted]")
      }
    }
  }

  if ($failures.Count -gt 0) {
    Write-Host "[repo-hygiene] FAILED ($($failures.Count) issue(s)):" -ForegroundColor Red
    foreach ($f in $failures) {
      Write-Host "  - $f" -ForegroundColor Red
    }
    exit 1
  }

  Write-Host "[repo-hygiene] PASSED ($($tracked.Count) files checked, 0 issues)." -ForegroundColor Green
} finally {
  Pop-Location
}
