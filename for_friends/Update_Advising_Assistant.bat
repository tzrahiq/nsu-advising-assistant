@echo off
setlocal
title NSU Advising Assistant - 1-Click Updater

echo =======================================================
echo      NSU Advising Assistant - Fetching Updates
echo =======================================================
echo.

set "DESKTOP_DIR=%USERPROFILE%\Desktop"
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "[Environment]::GetFolderPath('Desktop')"`) do (
    if not "%%D"=="" set "DESKTOP_DIR=%%D"
)

:: Detect installation target directory
if exist "%~dp0manifest.json" (
    set "TARGET_DIR=%~dp0"
    echo [INFO] Detected current extension folder.
) else if exist "%DESKTOP_DIR%\NSU_Advising_Assistant\manifest.json" (
    set "TARGET_DIR=%DESKTOP_DIR%\NSU_Advising_Assistant"
    echo [INFO] Detected Desktop extension folder.
) else if exist "%USERPROFILE%\Desktop\NSU_Advising_Assistant\manifest.json" (
    set "TARGET_DIR=%USERPROFILE%\Desktop\NSU_Advising_Assistant"
    echo [INFO] Detected Desktop extension folder.
) else (
    set "TARGET_DIR=%DESKTOP_DIR%\NSU_Advising_Assistant"
    echo [INFO] Target folder not found. Installing directly to:
    echo        %DESKTOP_DIR%\NSU_Advising_Assistant
    if not exist "%TARGET_DIR%" mkdir "%TARGET_DIR%"
)

if "%TARGET_DIR:~-1%"=="\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"
echo Target: "%TARGET_DIR%"
echo.

set "NSU_TARGET=%TARGET_DIR%"
set "NSU_DESKTOP=%DESKTOP_DIR%"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;" ^
  "$ProgressPreference = 'SilentlyContinue';" ^
  "$zip = Join-Path $env:TEMP 'nsu_adv_update.zip';" ^
  "$extract = Join-Path $env:TEMP 'nsu_adv_update_extract';" ^
  "if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force };" ^
  "if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force };" ^
  "Write-Host '[1/3] Downloading latest code from GitHub...';" ^
  "Invoke-WebRequest -Uri 'https://github.com/tzrahiq/nsu-advising-assistant/archive/refs/heads/main.zip' -OutFile $zip -UseBasicParsing;" ^
  "Write-Host '[2/3] Updating extension files...';" ^
  "Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force;" ^
  "$src = Join-Path $extract 'nsu-advising-assistant-main';" ^
  "if (-not (Test-Path -LiteralPath (Join-Path $src 'manifest.json'))) { throw 'Could not locate manifest.json in archive.' };" ^
  "$items = @('manifest.json','theme.css','README.md','SHARE_GUIDE.md','for_friends','update.sh','background','content','icons','options','popup','utils');" ^
  "foreach ($item in $items) { $p = Join-Path $src $item; if (Test-Path -LiteralPath $p) { Copy-Item -Path $p -Destination $env:NSU_TARGET -Recurse -Force } };" ^
  "foreach ($bat in @('Update_Advising_Assistant.bat','AutoSync_Advising_Assistant.bat')) { $bp = Join-Path $src ('for_friends\' + $bat); if (Test-Path -LiteralPath $bp) { Copy-Item -Path $bp -Destination $env:NSU_TARGET -Force } };" ^
  "try { $r = Invoke-RestMethod -Uri 'https://api.github.com/repos/tzrahiq/nsu-advising-assistant/commits/main' -Headers @{'User-Agent'='NSUUpdater'} -TimeoutSec 10; Set-Content -LiteralPath (Join-Path $env:NSU_TARGET '.last_commit') -Value $r.sha -Force } catch {};" ^
  "Write-Host '[3/3] Cleaning up temporary files...';" ^
  "Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue;" ^
  "Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue;" ^
  "Write-Host '';" ^
  "Write-Host '=======================================================' -ForegroundColor Green;" ^
  "Write-Host '  SUCCESS! Extension files updated to latest version!' -ForegroundColor Green;" ^
  "Write-Host '=======================================================' -ForegroundColor Green;" ^
  "Write-Host '';" ^
  "Write-Host 'To apply updates in Google Chrome:';" ^
  "Write-Host '  - Click Reload Extension on the HUD/Popup update banner, OR';" ^
  "Write-Host '  - Go to chrome://extensions and click Reload on RDS Advising Assistant.';" ^
  "Write-Host '(Saved credentials, profiles, and target sections remain intact.)';" ^
  "Write-Host '';" & pause & exit /b %ERRORLEVEL%
