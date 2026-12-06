# Chrome Web Store Listing — RDS Advising Assistant

> Last Updated: 2026-09-16

## Store Listing

**Extension Name**
RDS Advising Assistant

**Short Description**
Automates course section monitoring, priority seat grabbing, and time-conflict detection for the North South University RDS portal.

**Detailed Description**
RDS Advising Assistant is an automated course advising companion designed for North South University (NSU) students using the RDS portal.

During advising windows, high-demand course sections fill up in seconds. RDS Advising Assistant eliminates manual refreshing by continuously scanning your target courses in real-time, executing course addition hooks the instant a seat becomes available, and saving your advising slip automatically.

KEY FEATURES:
- In-Page Floating HUD: A draggable, collapsible control panel directly on the advising portal displaying live seat counts and countdowns.
- Flexible Target Syntax: Specify exact sections (e.g. CSE499A.13), course-wide wildcards (e.g. EEE154), section exclusions (e.g. CSE323 except 2,5), or prioritized upgrade chains (e.g. CSE332.2 > CSE332.23 > CSE332.12).
- Priority Auto-Upgrade: Grabs backup sections first, then automatically upgrades if a higher-priority section opens up later.
- Time-Conflict Detection: Verifies section schedules against your existing course slots before grabbing to prevent registration clashes.
- Web Audio Synthesizer: Synthesizes high-fidelity acoustic chimes (Glass chime for seat availability, Ping arpeggio for saved registrations, and Submarine fail tone for clashes) with zero external file dependencies.
- Multi-Student Profile Manager: Store and switch between multiple student accounts and target section presets.
- Dialog Interception: Hooks native alert prompts so automated registration never halts or freezes your browser tab.

HOW TO USE:
1. Open the extension popup or options page and configure your target sections.
2. Log into https://advising.northsouth.edu (or https://rds3.northsouth.edu) and navigate to the advising page.
3. The in-page HUD will appear automatically. Click "Start Monitoring".
4. The assistant will notify you with audio chimes and desktop notifications as seats are secured.

PRIVACY & SECURITY:
All configuration data, student IDs, and target lists are stored 100% locally in your browser (chrome.storage.local). The extension makes no external network requests and transmits no personal data off your device.

**Category**
Productivity

**Single Purpose**
Monitors course availability and automates seat registration on the North South University RDS portal.

**Primary Language**
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|---|---|---|---|
| Store Icon | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 | 1280×800 | ⬜ Recommended | HUD on advising portal |
| Screenshot 2 | 1280×800 | ⬜ Recommended | Extension popup interface |
| Screenshot 3 | 1280×800 | ⬜ Recommended | Options & profile manager |
| Small Promo Tile | 440×280 | ⬜ Recommended | Promo badge |

## Permissions Justification

| Permission | Type | Justification |
|---|---|---|
| `storage` | permissions | Required to locally store student target sections, priority lists, custom settings, and activity logs (`chrome.storage.local`). |
| `notifications` | permissions | Required to send desktop alert notifications when a target course seat is secured or if the portal session expires. |
| `tabs` | permissions | Required to detect whether the user has the NSU RDS advising tab open and switch focus to or open the advising tab. |
| `https://rds3.northsouth.edu/*`, `https://advising.northsouth.edu/*` | host_permissions | Scoped strictly to North South University's RDS student portals to read course table availability and trigger section registration. |

## Privacy & Data Use

### Data Collection
**Does the extension collect user data?** No. All data remains exclusively within the user's local browser instance.

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Distribution
**Visibility**: Unlisted (accessible only via direct Chrome Web Store link shared with friends; Chrome handles automatic updates)
**Regions**: All regions
**Pricing**: Free

## Version History

| Version | Date | Changes | Status |
|---|---|---|---|
| 1.0.0 | 2026-12-06 | Initial release: In-page HUD, advising.northsouth.edu & rds3.northsouth.edu support, verified seat saving, lab pairing, multi-tab lock, backoff, keep-alive. | Ready for Unlisted Upload |
