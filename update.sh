#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
echo "=== Updating NSU RDS Advising Assistant ==="

if [ -d ".git" ]; then
  git pull origin main
else
  TMP_ZIP="/tmp/nsu-advising-assistant.zip"
  echo "Downloading latest release from GitHub..."
  curl -fsSL "https://github.com/tzrahiq/nsu-advising-assistant/releases/latest/download/nsu-advising-assistant.zip" -o "$TMP_ZIP"
  unzip -oq "$TMP_ZIP" -d "."
  rm -f "$TMP_ZIP"
fi

echo ""
echo "[SUCCESS] Updated to the latest version!"
echo "Open chrome://extensions and click Reload on 'RDS Advising Assistant'."
echo "(Your saved credentials, student profiles, and target courses stay intact.)"
