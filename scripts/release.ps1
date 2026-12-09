param(
  [string]$Version = "",
  [string]$Notes = "",
  [switch]$NoBump
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
Push-Location $RootDir

try {
  if ($NoBump) {
    Write-Host "=== Quick Push (No Version Bump) ===" -ForegroundColor Cyan

    node (Join-Path $RootDir "test_parser.js")
    if ($LASTEXITCODE -ne 0) { throw "Unit tests failed. Aborting push." }

    git add -A
    $msg = if ($Notes) { $Notes } else { Read-Host "Enter commit message (leave blank for 'Feature updates and improvements')" }
    if ([string]::IsNullOrWhiteSpace($msg)) { $msg = "Feature updates and improvements" }

    git commit -m $msg
    if ($LASTEXITCODE -ne 0) {
      Write-Host "[INFO] No new changes to commit. Pushing existing commits..." -ForegroundColor Yellow
    }

    git push origin main
    if ($LASTEXITCODE -ne 0) { throw "Failed to push to origin main." }

    Write-Host "`nPushed to main! Friends running AutoSync will receive the update automatically." -ForegroundColor Green
    return
  }

  if ([string]::IsNullOrWhiteSpace($Version) -or [string]::IsNullOrWhiteSpace($Notes)) {
    throw "Specify -Version and -Notes for a versioned release, or pass -NoBump for a quick push."
  }

  Write-Host "=== Publishing Public Release v$Version ===" -ForegroundColor Cyan
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

  # 1. Update manifest.json version (UTF-8 without BOM)
  $manifestPath = Join-Path $RootDir "manifest.json"
  $manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
  $manifest.version = $Version
  [System.IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 10) + "`n", $utf8NoBom)

  # 2. Update version.json feed metadata on main (UTF-8 without BOM)
  $versionPath = Join-Path $RootDir "version.json"
  $versionData = [ordered]@{
    version        = $Version
    releasedAt     = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ssK")
    notes          = $Notes
    downloadUrl    = "https://github.com/tzrahiq/nsu-advising-assistant/releases/latest/download/nsu-advising-assistant.zip"
    releasePageUrl = "https://github.com/tzrahiq/nsu-advising-assistant/releases/latest"
  }
  [System.IO.File]::WriteAllText($versionPath, ($versionData | ConvertTo-Json -Depth 5) + "`n", $utf8NoBom)

  # 3. Validate tests and package clean ZIPs
  node (Join-Path $RootDir "scripts\package-release.js")
  if ($LASTEXITCODE -ne 0) { throw "Packaging failed." }

  # 4. Commit, tag, and push to public GitHub repo (GitHub Actions creates Release automatically)
  git add manifest.json version.json
  git commit -m "release: v$Version - $Notes"
  git tag -a "v$Version" -m "$Notes"
  git push origin main --tags

  Write-Host "`nPushed v$Version! GitHub Actions is publishing the release ZIP, and all friends' extensions will notify automatically." -ForegroundColor Green
} finally {
  Pop-Location
}
