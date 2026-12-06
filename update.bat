@echo off
setlocal
cd /d "%~dp0"
echo === Updating NSU RDS Advising Assistant ===

if exist ".git" (
  git pull origin main
  if %ERRORLEVEL% EQU 0 goto :done
  echo [WARN] git pull failed, falling back to latest release ZIP...
)

powershell -NoProfile -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$zip = Join-Path $env:TEMP 'nsu-advising-assistant.zip';" ^
  "$stage = Join-Path $env:TEMP 'nsu-advising-stage';" ^
  "if (Test-Path $stage) { Remove-Item $stage -Recurse -Force };" ^
  "Write-Host 'Downloading latest release from GitHub...';" ^
  "Invoke-WebRequest -Uri 'https://github.com/tzrahiq/nsu-advising-assistant/releases/latest/download/nsu-advising-assistant.zip' -OutFile $zip -UseBasicParsing;" ^
  "Expand-Archive -Path $zip -DestinationPath $stage -Force;" ^
  "robocopy $stage '.' /E /NFL /NDL /NJH /NJS | Out-Null;" ^
  "$rc = $LASTEXITCODE;" ^
  "Remove-Item $zip -Force -ErrorAction SilentlyContinue;" ^
  "Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue;" ^
  "if ($rc -ge 8) { exit $rc } else { exit 0 }"

if %ERRORLEVEL% NEQ 0 (
  echo.
  echo [ERROR] Update failed. Please download manually from:
  echo https://github.com/tzrahiq/nsu-advising-assistant/releases/latest
  pause
  exit /b 1
)

:done
echo.
echo [SUCCESS] Updated to the latest version!
echo Open chrome://extensions and click Reload on "RDS Advising Assistant".
echo (Your saved credentials, student profiles, and target courses stay intact.)
pause
