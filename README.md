# ⚡ RDS Advising Assistant (Chrome Extension)

A high-performance Manifest V3 browser extension for North South University (NSU) students. Monitors target course sections in real-time, grabs seats the instant they open, auto-saves registrations without dialog freezes, alerts with synthesized Web Audio chimes, and manages priority upgrade chains.

---

## 🚀 Key Advantages Over the Selenium Script

| Feature | Legacy Python / Selenium Bot | RDS Advising Assistant Extension |
|---|---|---|
| **Setup & Dependencies** | Requires Python, Pip, ChromeDriver, Chrome for Testing, Tesseract OCR | **Zero dependencies** — pure browser extension |
| **Authentication** | Headless profile, risk of session loss, CAPTCHA timeouts | **Runs directly in your active browser tab** with your real cookies & session |
| **Operating System** | macOS only (hardcoded `afplay` system sounds) | **Cross-platform** (Windows, macOS, Linux, ChromeOS) |
| **Alert Dialog Handling** | Often hung on modal alerts (`window.alert`) | **Non-blocking interception** via Main World bridge |
| **User Interface** | Terminal output only | **Draggable in-page HUD** + **Popup controller** + **Options Dashboard** |
| **Sound System** | Relied on `/System/Library/Sounds/` AIFF files | **Synthesized Web Audio API** (Glass chime, Ping, Submarine) |
| **Profiles** | Plaintext `users.txt` file | **Multi-student Profile Manager** with backup/restore |

---

## 📦 How to Install & Update (Chrome, Brave, Edge, Opera)

### 1-Click Setup (Windows — Recommended)
1. Download **`Setup_Advising_Assistant.bat`** (from the [`for_friends/`](./for_friends) folder or [Latest Release](https://github.com/tzrahiq/nsu-advising-assistant/releases/latest)) and double-click it.
2. It automatically downloads the extension to **`Desktop\NSU_Advising_Assistant`** and places **`Update_Advising_Assistant.bat`** + **`AutoSync_Advising_Assistant.bat`** both inside that folder and on your Desktop.
3. In Chrome/Edge/Brave (`chrome://extensions`), turn ON **Developer mode**, click **Load unpacked**, and select **`Desktop\NSU_Advising_Assistant`**.

### Manual ZIP / Git Install (Windows, macOS, Linux)
1. Download **`nsu-advising-assistant.zip`** from the [Latest Release](https://github.com/tzrahiq/nsu-advising-assistant/releases/latest) and extract it to a permanent folder (or `git clone https://github.com/tzrahiq/nsu-advising-assistant.git`).
2. Load that folder as an unpacked extension in `chrome://extensions`.

### 🔄 Receiving Updates Automatically
- **Real-Time Auto-Sync (Windows)**: Run **`AutoSync_Advising_Assistant.bat`** (inside `NSU_Advising_Assistant` or on Desktop) and leave it minimized — it syncs new pushes every 30 seconds!
- **1-Click Manual Update**: Double-click **`Update_Advising_Assistant.bat`** (Windows) or run **`./update.sh`** (macOS/Linux), then click **🔄 Reload** on the extension banner or in `chrome://extensions`.
- See [`SHARE_GUIDE.md`](./SHARE_GUIDE.md) for full details.

---

## 🎯 Target Section Syntax

In the extension popup or the in-page HUD, you can configure your targets using flexible syntax:

| Format | Example | What It Does |
|---|---|---|
| **Exact Section** | `CSE499A.13` | Monitors only Section 13. |
| **Course-Wide** | `EEE154` | Monitors all available sections of `EEE154`, grabs the first open seat. |
| **With Exclusions** | `CSE323 except 2,5` | Monitors all sections of `CSE323` except `.2` and `.5`. |
| **Priority Chain** | `CSE332.2 > CSE332.23 > CSE332.12` | Tries `.2` first. If `.23` opens, grabs `.23`. If `.2` opens later, automatically replaces `.23` with `.2`! |
| **Combined Multi-Course** | `CSE499A.13, CSE332.2 > CSE332.23, EEE154 except 2` | Combines multiple course targets with commas. |

---

## 🖥️ Feature Tour

### 1. In-Page Floating HUD
When visiting `https://advising.northsouth.edu/students/advising` or `https://rds3.northsouth.edu/students/advising`:
- A sleek, draggable glassmorphic HUD appears on the screen.
- Shows live seat counts: `[21/23 FULL]` or `[OPEN (2 left)]`.
- **Start / Stop Monitoring** button.
- Live activity logs with timestamps.
- Minimizable into a compact pill so it never blocks course tables.

### 2. Instant Seat Grabbing & Safe Auto-Save
- When an open seat is detected, the extension immediately executes the section's registration hook.
- It then executes `saveadvising(0)` automatically.
- Native alert dialogs are intercepted so the page never freezes.

### 3. Web Audio Synthesizer
- **Glass Chime:** Plays when an open seat is discovered or alert triggers.
- **Success Ping:** Ascending three-tone bell arpeggio (C6-E6-G6) when a course is added and saved.
- **Submarine Fail:** Low resonant tone when a time conflict or error occurs.

### 5. Smart Section Swapping & Lab Co-Requisite Pairing
- **Section Swapping Without Drop:** When upgrading or changing sections of the same course (e.g., swapping `CSE332.23` for `CSE332.2`), the extension selects the new section and saves directly without calling `dropCourse()`. The extension automatically recognizes that the old section will be replaced and bypasses false time-clash errors.
- **Theory + Lab Pairing:** For courses that require a co-requisite lab (e.g. `CSE215` and `CSE215L`), the extension monitors both sections together. It ensures seats are available in both, verifies no time clashes exist, adds both atomically, and commits `saveadvising(0)` in one shot.
- **Strict Uppercase Normalization:** All inputs, profile entries, and table section checks automatically enforce uppercase normalization, eliminating case sensitivity bugs.

### 6. Keep-Alive & Background Anti-Throttling
- **Session Heartbeat:** Silent 5-minute background ping keeps your RDS session alive, preventing sudden portal logouts during long advising waits.
- **Background Tab Keep-Alive:** Uses a sub-audible Web Audio oscillator so Chrome does not throttle or sleep the advising tab when minimized or running in the background.
  > **Browser Autoplay Limitation:** Chromium blocks `AudioContext` startup without a user gesture (for example, after an automatic page reload or auto-start). When suspended, both alert chimes and Web Audio anti-throttling stay paused (Chrome may slow background timers to ~1 check/minute). If you see the amber **"Sound & keep-alive blocked"** prompt in the HUD, click it once to unlock audio & full-speed background polling, or keep the advising window visible/focused.
- **Auto-Fill & Turnstile/CAPTCHA Submit:** Automatically fills credentials and submits the login form once Turnstile verifies (or 4 digits are entered), then redirects once per session to advising.

---

## 🔒 Privacy & Security
- All credentials, student IDs, and target lists are stored **100% locally** in your browser (`chrome.storage.local`).
- No external tracking, no telemetry, and zero network calls to third-party servers.


