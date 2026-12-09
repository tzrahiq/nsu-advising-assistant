@echo off
setlocal
title NSU Advising Assistant - Real-Time AutoSync Daemon

echo =======================================================
echo   NSU Advising Assistant AutoSync - Real-Time Daemon
echo =======================================================
echo.

set "DESKTOP_DIR=%USERPROFILE%\Desktop"
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "[Environment]::GetFolderPath('Desktop')"`) do (
    if not "%%D"=="" set "DESKTOP_DIR=%%D"
)

:: Detect installation target directory
if exist "%~dp0manifest.json" (
    set "TARGET_DIR=%~dp0"
    echo [INFO] Syncing current extension folder.
) else if exist "%DESKTOP_DIR%\NSU_Advising_Assistant\manifest.json" (
    set "TARGET_DIR=%DESKTOP_DIR%\NSU_Advising_Assistant"
    echo [INFO] Syncing Desktop extension folder.
) else if exist "%USERPROFILE%\Desktop\NSU_Advising_Assistant\manifest.json" (
    set "TARGET_DIR=%USERPROFILE%\Desktop\NSU_Advising_Assistant"
    echo [INFO] Syncing Desktop extension folder.
) else (
    set "TARGET_DIR=%DESKTOP_DIR%\NSU_Advising_Assistant"
    echo [INFO] Target folder not found. Initializing:
    echo        %DESKTOP_DIR%\NSU_Advising_Assistant
    if not exist "%TARGET_DIR%" mkdir "%TARGET_DIR%"
)

if "%TARGET_DIR:~-1%"=="\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"
echo Target: "%TARGET_DIR%"
echo Watching for updates from GitHub (tzrahiq/nsu-advising-assistant)...
echo Keep this window open or minimized while using the extension.
echo Press Ctrl+C at any time to stop.
echo.

set "NSU_SELF=%~f0"
set "NSU_TARGET=%TARGET_DIR%"

powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create(((Get-Content -Raw -LiteralPath $env:NSU_SELF) -split ('::' + '___PS_START___'), 2)[1]))"
if %ERRORLEVEL% neq 0 (
    echo.
    echo [ERROR] AutoSync exited unexpectedly with code %ERRORLEVEL%.
    pause
)
exit /b %ERRORLEVEL%

::___PS_START___
$ErrorActionPreference = 'Stop'
$targetDir = $env:NSU_TARGET
if (-not (Test-Path -LiteralPath $targetDir)) {
    New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
}
$commitFile = Join-Path $targetDir '.last_commit'
$etagFile = Join-Path $targetDir '.last_etag'
$apiUrl = 'https://api.github.com/repos/tzrahiq/nsu-advising-assistant/commits/main'
$zipUrl = 'https://github.com/tzrahiq/nsu-advising-assistant/archive/refs/heads/main.zip'
$tempRoot = [System.IO.Path]::GetTempPath()
$tempZip = Join-Path $tempRoot 'nsu_adv_autosync.zip'
$tempExtract = Join-Path $tempRoot 'nsu_adv_autosync_ext'

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Write-Host '[INFO] AutoSync daemon running (conditional ETag check every 30s)...' -ForegroundColor Cyan

$firstCheck = $true
while ($true) {
    $time = (Get-Date).ToString('HH:mm:ss')
    try {
        $headers = @{'User-Agent'='NSUAdvAutoSync'; 'Cache-Control'='no-cache'}
        $lastSha = if (Test-Path -LiteralPath $commitFile) { (Get-Content -LiteralPath $commitFile -Raw).Trim() } else { '' }
        $lastEtag = if (Test-Path -LiteralPath $etagFile) { (Get-Content -LiteralPath $etagFile -Raw).Trim() } else { '' }
        if ($lastEtag -and $lastSha) {
            $headers['If-None-Match'] = $lastEtag
        }

        $notModified = $false
        $resp = $null
        try {
            $resp = Invoke-WebRequest -Uri $apiUrl -Headers $headers -TimeoutSec 15 -UseBasicParsing
        } catch [System.Net.WebException] {
            $webResp = $_.Exception.Response
            if ($webResp -and [int]$webResp.StatusCode -eq 304) {
                $notModified = $true
            } else {
                throw
            }
        }

        if ($notModified) {
            if ($firstCheck -and $lastSha) {
                $shortSha = $lastSha.Substring(0, [Math]::Min(7, $lastSha.Length))
                Write-Host "[$time] [OK] Already up to date ($shortSha, 304 Not Modified). Watching..." -ForegroundColor Green
            }
            $firstCheck = $false
            Start-Sleep -Seconds 30
            continue
        }

        $res = $resp.Content | ConvertFrom-Json
        $latestSha = ($res.sha).Trim()
        $newEtag = if ($resp.Headers['ETag']) { ([string]$resp.Headers['ETag']).Trim() } else { '' }

        if ($latestSha -and ($latestSha -ne $lastSha)) {
            $shortSha = $latestSha.Substring(0, [Math]::Min(7, $latestSha.Length))
            Write-Host "[$time] [UPDATE] New update detected ($shortSha) - Downloading..." -ForegroundColor Yellow
            $ProgressPreference = 'SilentlyContinue'
            if (Test-Path -LiteralPath $tempZip) { Remove-Item -LiteralPath $tempZip -Force }
            Invoke-WebRequest -Uri $zipUrl -OutFile $tempZip -UseBasicParsing -TimeoutSec 30
            if (Test-Path -LiteralPath $tempExtract) { Remove-Item -LiteralPath $tempExtract -Recurse -Force }
            Expand-Archive -LiteralPath $tempZip -DestinationPath $tempExtract -Force
            $srcDir = Join-Path $tempExtract 'nsu-advising-assistant-main'
            if (Test-Path -LiteralPath (Join-Path $srcDir 'manifest.json')) {
                $items = @('manifest.json','theme.css','README.md','SHARE_GUIDE.md','for_friends','update.sh','background','content','icons','options','popup','utils')
                foreach ($item in $items) {
                    $p = Join-Path $srcDir $item
                    if (Test-Path -LiteralPath $p) {
                        Copy-Item -Path $p -Destination $targetDir -Recurse -Force
                    }
                }
                foreach ($bat in @('Update_Advising_Assistant.bat','AutoSync_Advising_Assistant.bat')) {
                    $bp = Join-Path $srcDir ('for_friends\' + $bat)
                    if (Test-Path -LiteralPath $bp) {
                        Copy-Item -Path $bp -Destination $targetDir -Force
                    }
                }
                Set-Content -LiteralPath $commitFile -Value $latestSha -Force
                if ($newEtag) { Set-Content -LiteralPath $etagFile -Value $newEtag -Force }
                Write-Host "[$time] [OK] Extension updated successfully ($shortSha)! Click Reload in chrome://extensions or on the HUD." -ForegroundColor Green
            } else {
                Write-Host "[$time] [WARN] Could not locate manifest.json in downloaded archive." -ForegroundColor Red
            }
            if (Test-Path -LiteralPath $tempZip) { Remove-Item -LiteralPath $tempZip -Force }
            if (Test-Path -LiteralPath $tempExtract) { Remove-Item -LiteralPath $tempExtract -Recurse -Force }
        } else {
            if ($newEtag) { Set-Content -LiteralPath $etagFile -Value $newEtag -Force }
            if ($firstCheck -and $latestSha) {
                $shortSha = $latestSha.Substring(0, [Math]::Min(7, $latestSha.Length))
                Write-Host "[$time] [OK] Already up to date ($shortSha). Watching for new commits..." -ForegroundColor Green
            }
        }
        $firstCheck = $false
    } catch {
        Write-Host "[$time] [WARN] GitHub check failed: $($_.Exception.Message) - Retrying in 30s..." -ForegroundColor DarkYellow
    }
    Start-Sleep -Seconds 30
}
