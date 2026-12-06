@echo off
setlocal enabledelayedexpansion
title NSU Advising Assistant - Publish Updates to Friends

echo =======================================================
echo   NSU Advising Assistant - Push Updates to Friends
echo =======================================================
echo.

where git >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Git is not installed or not in PATH!
    pause
    exit /b 1
)

echo [1/4] Running unit tests...
node test_parser.js
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Unit tests failed! Aborting publish.
    pause
    exit /b 1
)

echo.
echo [2/4] Staging modified files...
git add .

echo.
set /p "COMMIT_MSG=Enter update note (or press Enter for 'Feature updates and improvements'): "
if "!COMMIT_MSG!"=="" set "COMMIT_MSG=Feature updates and improvements"

echo.
echo [3/4] Committing changes: "!COMMIT_MSG!"...
git commit -m "!COMMIT_MSG!"
if %ERRORLEVEL% neq 0 (
    echo [INFO] No new changes to commit. Pushing existing commits...
)

echo.
echo [4/4] Pushing to GitHub (tzrahiq/nsu-advising-assistant)...
git push origin main

if %ERRORLEVEL% equ 0 (
    echo.
    echo =======================================================
    echo   SUCCESS! Updates are live on GitHub!
    echo   Friends running AutoSync or Update_Advising_Assistant
    echo   will receive this update automatically!
    echo =======================================================
) else (
    echo.
    echo [ERROR] Failed to push to GitHub. Check your internet or git connection.
)

echo.
pause
