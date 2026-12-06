# Sharing & Update Guide (100% Free Public GitHub Setup)

The repository is public at:
**https://github.com/tzrahiq/nsu-advising-assistant**

Every friend gets automatic update notifications right inside the extension — completely free, with no Chrome Web Store fees!

---

## For Your Friends: How to Install & Update

### 1. First-Time Install (30 seconds)
1. Download **`nsu-advising-assistant.zip`** directly from:
   👉 **https://github.com/tzrahiq/nsu-advising-assistant/releases/latest**
2. Extract the ZIP into a permanent folder on your computer (e.g. `Documents\RDS-Assistant`).
3. Open Chrome / Brave / Edge and go to `chrome://extensions`.
4. Turn **ON** **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select that extracted folder.

*(Or if you have Git installed: `git clone https://github.com/tzrahiq/nsu-advising-assistant.git` and load that folder.)*

### 2. Receiving Future Updates (1-Click!)
The extension checks for updates automatically every 6 hours (or when you click **Check Update** in the popup). Whenever a new version ships, a **`UPD`** badge and **"⬆️ Update Available"** banner appear.

To update without losing any saved Student IDs, passwords, or target courses:
- **Fastest way (Windows)**: Double-click **`update.bat`** inside your extension folder — it downloads & applies the latest release automatically — then click **↻ Reload** in `chrome://extensions`.
- **macOS / Linux**: Run **`./update.sh`** in Terminal, then click **↻ Reload** in `chrome://extensions`.
- **Manual ZIP way**: Click **Download ZIP** on the update banner, extract it over your existing extension folder, and click **↻ Reload** in `chrome://extensions`.

---

## For the Owner (`tzrahiq`): Publishing an Update

Whenever you make changes and want everyone to receive the update, run **1 command**:
```powershell
powershell -File scripts\release.ps1 -Version "1.0.1" -Notes "Short description of what changed"
```
This automatically:
1. Bumps `manifest.json` and `version.json`.
2. Runs unit tests (`test_parser.js`) and JS syntax checks.
3. Commits, tags `v1.0.1`, and pushes to GitHub `main`.
4. GitHub Actions builds and publishes **`nsu-advising-assistant.zip`** to `releases/latest`, and everyone's installed extension pops up the update alert automatically!
