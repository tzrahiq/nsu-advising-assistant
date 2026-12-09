# Sharing & Publishing Guide

Repository: **https://github.com/tzrahiq/nsu-advising-assistant**

Friends can install and update everything with the `.bat` files in [`for_friends/`](./for_friends) (`Setup_Advising_Assistant.bat`, `Update_Advising_Assistant.bat`, and `AutoSync_Advising_Assistant.bat`) — no Git or Python required.

---

## For Your Friends: Install & Update

Send friends **`for_friends/Setup_Advising_Assistant.bat`** (or the [`for_friends/`](./for_friends) folder) and point them to the install/update steps in [`README.md`](./README.md#-how-to-install--update-chrome-brave-edge-opera).

---

## For the Owner (`tzrahiq`): Publishing Updates

- **Quick push to AutoSync friends without bumping version**:
  ```powershell
  powershell -File scripts\release.ps1 -NoBump -Notes "Describe what changed"
  ```
- **Full versioned GitHub Release + in-extension version banner (`UPD`)**:
  ```powershell
  powershell -File scripts\release.ps1 -Version "1.0.1" -Notes "Describe what changed"
  ```
