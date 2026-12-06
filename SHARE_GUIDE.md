# Sharing & 1-Click Auto-Update Guide (Free Public GitHub Setup)

Repository: **https://github.com/tzrahiq/nsu-advising-assistant**

Just like `Setup_NSU_Extension.bat` / `Update_NSU_Extension.bat`, friends can install everything from a **single `.bat` file** with no Git or Python required.

---

## For Your Friends: 1-Click Install & Real-Time Updates

### 1. Send Friends `Setup_Advising_Assistant.bat` (or the `for_friends/` folder)
1. Double-click **`Setup_Advising_Assistant.bat`**.
2. It downloads the latest extension from GitHub into **`Desktop\NSU_Advising_Assistant`**, and places **`Update_Advising_Assistant.bat`** + **`AutoSync_Advising_Assistant.bat`** both **inside that folder** and on the Desktop.
3. Chrome opens `chrome://extensions` automatically → turn **ON** **Developer mode** → click **Load unpacked** → select **`Desktop\NSU_Advising_Assistant`**.

### 2. Stay Updated
- **Option A — Automatic Real-Time Sync**: Double-click **`AutoSync_Advising_Assistant.bat`** and keep it minimized; it checks GitHub every 30 seconds and updates files automatically.
- **Option B — 1-Click Manual Update**: Double-click **`Update_Advising_Assistant.bat`** inside `NSU_Advising_Assistant` (or on Desktop) anytime, or run **`./update.sh`** on macOS/Linux.
- Then click **🔄 Reload** on the extension banner / popup (or reload in `chrome://extensions`). Saved Student IDs, passwords, and target lists stay 100% intact.

---

## For the Owner (`tzrahiq`): Publishing Updates

- **Quick push to AutoSync friends anytime**: Double-click **`publish.bat`** (runs unit tests, commits, and pushes to `main`).
- **Full versioned GitHub Release + in-extension version banner (`UPD`)**:
  ```powershell
  powershell -File scripts\release.ps1 -Version "1.0.1" -Notes "Describe what changed"
  ```
