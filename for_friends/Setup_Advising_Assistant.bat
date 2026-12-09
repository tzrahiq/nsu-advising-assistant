@echo off
setlocal
title NSU Advising Assistant - Friend Auto-Installer

echo =======================================================
echo     NSU RDS Advising Assistant - Quick Setup
echo =======================================================
echo.
echo Setting up the extension directly on your Desktop...
echo (No Git or Python required)
echo.

set "DESKTOP_DIR=%USERPROFILE%\Desktop"
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "[Environment]::GetFolderPath('Desktop')"`) do (
    if not "%%D"=="" set "DESKTOP_DIR=%%D"
)

set "TARGET_DIR=%DESKTOP_DIR%\NSU_Advising_Assistant"
set "ZIP_PATH=%TEMP%\nsu_adv_repo.zip"
set "EXTRACT_DIR=%TEMP%\nsu_adv_extract"

if exist "%ZIP_PATH%" del /F /Q "%ZIP_PATH%" >nul 2>nul
if exist "%EXTRACT_DIR%" rmdir /S /Q "%EXTRACT_DIR%" >nul 2>nul

set "NSU_ZIP=%ZIP_PATH%"
set "NSU_EXTRACT=%EXTRACT_DIR%"
set "NSU_TARGET=%TARGET_DIR%"
set "NSU_DESKTOP=%DESKTOP_DIR%"

echo [1/4] Downloading latest extension from GitHub...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; $ProgressPreference = 'SilentlyContinue'; Invoke-WebRequest -Uri 'https://github.com/tzrahiq/nsu-advising-assistant/archive/refs/heads/main.zip' -OutFile $env:NSU_ZIP -UseBasicParsing } catch { Write-Host ('[ERROR] ' + $_.Exception.Message) -ForegroundColor Red; exit 1 }"
if %ERRORLEVEL% neq 0 (
    echo.
    echo [ERROR] Failed to download extension from GitHub.
    echo [HINT] Check your internet connection and verify the repo is accessible.
    pause
    exit /b 1
)
if not exist "%ZIP_PATH%" (
    echo.
    echo [ERROR] Download file was not created. Please check your internet connection!
    pause
    exit /b 1
)

echo [2/4] Extracting extension files...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath $env:NSU_ZIP -DestinationPath $env:NSU_EXTRACT -Force"
if %ERRORLEVEL% neq 0 (
    echo.
    echo [ERROR] Failed to unpack archive!
    pause
    exit /b 1
)

if not exist "%EXTRACT_DIR%\nsu-advising-assistant-main\manifest.json" (
    echo.
    echo [ERROR] Could not locate manifest.json inside archive!
    pause
    exit /b 1
)

if not exist "%TARGET_DIR%" mkdir "%TARGET_DIR%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$src = Join-Path $env:NSU_EXTRACT 'nsu-advising-assistant-main'; $items = @('manifest.json','theme.css','README.md','SHARE_GUIDE.md','for_friends','update.sh','background','content','icons','options','popup','utils'); foreach ($item in $items) { $p = Join-Path $src $item; if (Test-Path -LiteralPath $p) { Copy-Item -Path $p -Destination $env:NSU_TARGET -Recurse -Force } }"
if %ERRORLEVEL% neq 0 (
    echo.
    echo [ERROR] Failed to copy extension files to %TARGET_DIR%!
    pause
    exit /b 1
)

:: Place Update and AutoSync shortcuts inside TARGET_DIR and directly on Desktop
if exist "%EXTRACT_DIR%\nsu-advising-assistant-main\for_friends\Update_Advising_Assistant.bat" (
    copy /Y "%EXTRACT_DIR%\nsu-advising-assistant-main\for_friends\Update_Advising_Assistant.bat" "%TARGET_DIR%\" >nul
    copy /Y "%EXTRACT_DIR%\nsu-advising-assistant-main\for_friends\Update_Advising_Assistant.bat" "%DESKTOP_DIR%\" >nul
)
if exist "%EXTRACT_DIR%\nsu-advising-assistant-main\for_friends\AutoSync_Advising_Assistant.bat" (
    copy /Y "%EXTRACT_DIR%\nsu-advising-assistant-main\for_friends\AutoSync_Advising_Assistant.bat" "%TARGET_DIR%\" >nul
    copy /Y "%EXTRACT_DIR%\nsu-advising-assistant-main\for_friends\AutoSync_Advising_Assistant.bat" "%DESKTOP_DIR%\" >nul
)

:: Save initial commit SHA so AutoSync stays aligned
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-RestMethod -Uri 'https://api.github.com/repos/tzrahiq/nsu-advising-assistant/commits/main' -Headers @{'User-Agent'='NSUSetup'} -TimeoutSec 10; Set-Content -LiteralPath (Join-Path $env:NSU_TARGET '.last_commit') -Value $r.sha -Force } catch {}"

echo [3/4] Cleaning up temporary files...
del /F /Q "%ZIP_PATH%" >nul 2>nul
rmdir /S /Q "%EXTRACT_DIR%" >nul 2>nul

echo [4/4] Launching Chrome Extensions page...
start "" chrome.exe "chrome://extensions" 2>nul

echo.
echo =======================================================
echo               INSTALLATION COMPLETE!
echo =======================================================
echo.
echo Extension folder created at:
echo   %TARGET_DIR%
echo (Update_Advising_Assistant.bat is also inside that folder
echo  and on your Desktop.)
echo.
echo Final 2 steps in Google Chrome:
echo   1. Turn ON "Developer mode" (toggle in top right corner).
echo   2. Click "Load unpacked" (top left button) and select:
echo      Desktop -^> NSU_Advising_Assistant
echo.
echo -------------------------------------------------------
echo REAL-TIME UPDATES FOR FRIENDS:
echo   - Run "AutoSync_Advising_Assistant.bat" to auto-sync
echo     new features automatically every 30 seconds!
echo   - Or double-click "Update_Advising_Assistant.bat" anytime.
echo =======================================================
echo.
pause
