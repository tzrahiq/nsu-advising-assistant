/**
 * RDS Advising Assistant - Floating HUD Construction & Rendering
 */

(function (root) {
  'use strict';

  const RDSApp = root.RDSApp;
  const { state, pageUtils } = RDSApp;

  function setupFloatingHUD() {
    if (document.getElementById('rds-hud-container')) return;

    const settings = state.settings;
    const activeProfile = state.activeProfile;
    const initialTargets = activeProfile ? activeProfile.sections : 'CSE499A.13, CSE332.2 > CSE332.23';

    const hud = document.createElement('div');
    hud.id = 'rds-hud-container';
    hud.innerHTML = `
      <div class="rds-hud-header" id="rds-hud-header">
        <div class="rds-hud-title">
          <span class="rds-hud-title-icon">⚡</span>
          <span>Advising Assistant</span>
        </div>
        <div class="rds-hud-controls">
          <button class="rds-hud-btn-icon" id="rds-btn-settings" title="Manage Credentials & Profiles">⚙️</button>
          <button class="rds-hud-btn-icon" id="rds-btn-sound" title="Sound Toggle">${settings.soundEnabled ? '🔊' : '🔇'}</button>
          <button class="rds-hud-btn-icon" id="rds-btn-minimize" title="Minimize/Expand">_</button>
          <button class="rds-hud-btn-icon" id="rds-btn-close" title="Close HUD">&times;</button>
        </div>
      </div>

      <div class="rds-hud-body">
        <!-- Status Banner -->
        <div class="rds-hud-status-banner">
          <div class="rds-hud-status-left">
            <span class="rds-hud-dot" id="rds-status-dot"></span>
            <span class="rds-hud-status-text" id="rds-status-text">Idle - Ready</span>
          </div>
          <span class="rds-hud-badge-slot" id="rds-slot-badge">Checking Slot...</span>
        </div>

        <!-- Alert / Audio Prompts -->
        <div class="rds-hud-notice danger" id="rds-hud-notice-banner"></div>
        <div class="rds-hud-notice warning" id="rds-hud-update-banner" style="display:none;"></div>
        <div class="rds-hud-notice warning" id="rds-audio-prompt" title="Click to enable sound alerts and keep-alive">
          <span>🔇 Sound & keep-alive blocked by browser. Click to enable</span>
          <span>Enable</span>
        </div>

        <!-- Main Action Buttons -->
        <div class="rds-hud-main-actions">
          <button class="rds-hud-btn rds-hud-btn-start" id="rds-btn-start-monitor">
            ▶ Start Monitoring
          </button>
          <button class="rds-hud-btn rds-hud-btn-secondary" id="rds-btn-manual-save" title="Run saveadvising(0) directly">
            💾 Save
          </button>
          <button class="rds-hud-btn rds-hud-btn-secondary" id="rds-btn-reload" title="Refresh Table">
            🔄 Refresh
          </button>
        </div>

        <!-- Target Input Area -->
        <div class="rds-hud-field-group">
          <div class="rds-hud-label">
            <span>Target Sections & Priorities</span>
            <span style="font-size: 10px; opacity: 0.7;">Use '>' for priority</span>
          </div>
          <textarea class="rds-hud-textarea" id="rds-targets-input" placeholder="e.g. CSE499A.13, CSE332.2 > CSE332.23, EEE154 except 2">${initialTargets}</textarea>
        </div>

        <!-- Live Target Status Cards -->
        <div class="rds-hud-field-group">
          <div class="rds-hud-label">
            <span>Live Section Monitor</span>
            <span id="rds-targets-count">0 targets</span>
          </div>
          <div class="rds-hud-target-chips" id="rds-target-chips">
            <div style="font-size: 11px; color: #64748b; padding: 4px;">Click 'Start Monitoring' to scan portal.</div>
          </div>
        </div>

        <!-- Quick Settings Bar -->
        <div class="rds-hud-settings-row">
          <div class="rds-hud-toggles">
            <button type="button" class="rds-hud-toggle-btn ${settings.autoGrab !== false ? 'active' : ''}" id="rds-toggle-autograb" title="When OFF, only sends a notification + sound alert without grabbing or saving">
              🎯 Auto-Grab
            </button>
            <button type="button" class="rds-hud-toggle-btn ${settings.autoSave ? 'active' : ''}" id="rds-toggle-autosave">
              💾 Save
            </button>
            <button type="button" class="rds-hud-toggle-btn ${settings.autoUpgrade ? 'active' : ''}" id="rds-toggle-upgrade">
              ⚡ Upgrade
            </button>
            <button type="button" class="rds-hud-toggle-btn ${settings.reloadMode === 'hard' ? 'active' : ''}" id="rds-toggle-reloadmode" title="ON: Full Page Reload | OFF: Silent Background Sync">
              🔄 Full Reload
            </button>
          </div>
          <div class="rds-hud-slider-group">
            <span>${settings.interval}s</span>
            <input type="range" class="rds-hud-slider" id="rds-interval-slider" min="1" max="8" step="0.5" value="${settings.interval}">
          </div>
        </div>

        <!-- Real-time Activity Log -->
        <div class="rds-hud-field-group" style="margin-bottom: 0;">
          <div class="rds-hud-label">
            <span>Activity Log</span>
            <button type="button" class="rds-hud-btn-icon" id="rds-btn-clear-logs" style="font-size: 10px;">Clear</button>
          </div>
          <div class="rds-hud-log-box" id="rds-log-box"></div>
        </div>
      </div>
    `;

    document.body.appendChild(hud);

    setupDraggable(hud, document.getElementById('rds-hud-header'));
    attachHUDEvents();
    renderLogs();
    pageUtils.checkAdvisingWindowStatus();
    RDSAudio.onStateChange(syncAudioPrompt);
    checkCachedUpdateBanner();
  }

  async function checkCachedUpdateBanner() {
    const info = await RDSStorage.get('rds_update_info', null);
    const banner = document.getElementById('rds-hud-update-banner');
    if (!banner) return;
    if (info && info.updateAvailable && info.latestVersion) {
      banner.style.display = 'flex';
      banner.innerHTML = `
        <span>⬆️ Update <strong>v${RDSDom.escapeHTML(info.latestVersion)}</strong> available</span>
        <span style="display:flex;gap:8px;align-items:center;">
          <a href="#" id="rds-hud-download-update" style="color:inherit;text-decoration:underline;">Get ZIP</a>
          <a href="#" id="rds-hud-reload-ext" style="color:#38bdf8;text-decoration:underline;">🔄 Reload</a>
        </span>
      `;
      const dlLink = document.getElementById('rds-hud-download-update');
      const reloadLink = document.getElementById('rds-hud-reload-ext');
      if (dlLink) {
        dlLink.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          const targetUrl = info.downloadUrl || 'https://github.com/tzrahiq/nsu-advising-assistant/releases/latest';
          window.open(targetUrl, '_blank', 'noopener');
        };
      }
      if (reloadLink) {
        reloadLink.onclick = async (e) => {
          e.preventDefault();
          e.stopPropagation();
          await chrome.runtime.sendMessage({ action: 'RELOAD_EXTENSION' });
        };
      }
    } else {
      banner.style.display = 'none';
    }
  }

  function setupDraggable(panel, handle) {
    let isDragging = false, startX, startY, initialLeft, initialTop;

    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = panel.getBoundingClientRect();
      initialLeft = rect.left;
      initialTop = rect.top;
      panel.style.right = 'auto';
      panel.style.left = initialLeft + 'px';
      panel.style.top = initialTop + 'px';
    });

    window.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const newLeft = Math.max(10, Math.min(window.innerWidth - panel.offsetWidth - 10, initialLeft + dx));
      const newTop = Math.max(10, Math.min(window.innerHeight - panel.offsetHeight - 10, initialTop + dy));
      panel.style.left = newLeft + 'px';
      panel.style.top = newTop + 'px';
    });

    window.addEventListener('mouseup', () => {
      isDragging = false;
    });
  }

  function attachHUDEvents() {
    const btnStart = document.getElementById('rds-btn-start-monitor');
    const btnManualSave = document.getElementById('rds-btn-manual-save');
    const btnReload = document.getElementById('rds-btn-reload');
    const btnSettings = document.getElementById('rds-btn-settings');
    const btnSound = document.getElementById('rds-btn-sound');
    const btnMinimize = document.getElementById('rds-btn-minimize');
    const btnClose = document.getElementById('rds-btn-close');
    const btnClearLogs = document.getElementById('rds-btn-clear-logs');
    const toggleAutoGrab = document.getElementById('rds-toggle-autograb');
    const toggleAutoSave = document.getElementById('rds-toggle-autosave');
    const toggleUpgrade = document.getElementById('rds-toggle-upgrade');
    const toggleReloadMode = document.getElementById('rds-toggle-reloadmode');
    const intervalSlider = document.getElementById('rds-interval-slider');
    const targetsInput = document.getElementById('rds-targets-input');
    const audioPrompt = document.getElementById('rds-audio-prompt');
    const hud = document.getElementById('rds-hud-container');

    if (audioPrompt) {
      audioPrompt.addEventListener('click', async () => {
        const unlocked = await RDSAudio.unlockAudio();
        if (unlocked) {
          if (state.isMonitoring && state.settings.backgroundKeepAlive) {
            RDSAudio.startKeepAlive();
          }
          if (state.settings.soundEnabled) {
            RDSAudio.playAlert(state.settings.soundVolume);
          }
          addLogEntry('START', 'Audio alerts & background keep-alive enabled.');
        }
        syncAudioPrompt();
      });
    }

    if (btnSettings) {
      btnSettings.addEventListener('click', () => {
        chrome.runtime.sendMessage({ action: 'OPEN_SETTINGS' });
      });
    }

    btnStart.addEventListener('click', () => {
      if (state.isMonitoring) {
        RDSApp.monitor.stopMonitoring();
      } else {
        RDSApp.monitor.startMonitoring();
      }
    });

    btnManualSave.addEventListener('click', () => {
      RDSApp.grab.triggerSaveAdvising('Manual Trigger');
    });

    btnReload.addEventListener('click', () => {
      window.location.reload();
    });

    btnSound.addEventListener('click', async () => {
      state.settings.soundEnabled = !state.settings.soundEnabled;
      await RDSStorage.saveSettings({ soundEnabled: state.settings.soundEnabled });
      btnSound.textContent = state.settings.soundEnabled ? '🔊' : '🔇';
      if (state.settings.soundEnabled) {
        RDSAudio.playAlert(state.settings.soundVolume);
      }
    });

    btnMinimize.addEventListener('click', () => {
      hud.classList.toggle('minimized');
    });

    btnClose.addEventListener('click', () => {
      RDSApp.monitor.stopMonitoring();
      hud.remove();
    });

    btnClearLogs.addEventListener('click', async () => {
      await RDSStorage.clearLogs();
      state.currentLogs = [];
      renderLogs();
    });

    if (toggleAutoGrab) {
      toggleAutoGrab.addEventListener('click', async () => {
        state.settings.autoGrab = !(state.settings.autoGrab !== false);
        await RDSStorage.saveSettings({ autoGrab: state.settings.autoGrab });
        toggleAutoGrab.classList.toggle('active', state.settings.autoGrab);
        addLogEntry(
          state.settings.autoGrab ? 'START' : 'ALERT',
          state.settings.autoGrab
            ? 'Auto-Grab enabled (will click & save open seats).'
            : 'Auto-Grab OFF — Notify & Sound Only mode active.'
        );
        if (state.isMonitoring) {
          updateHUDStatus(
            'Running',
            state.settings.autoGrab ? 'Monitoring sections...' : 'Monitoring (Notify Only)...',
            'running'
          );
        }
      });
    }

    toggleAutoSave.addEventListener('click', async () => {
      state.settings.autoSave = !state.settings.autoSave;
      await RDSStorage.saveSettings({ autoSave: state.settings.autoSave });
      toggleAutoSave.classList.toggle('active', state.settings.autoSave);
    });

    toggleUpgrade.addEventListener('click', async () => {
      state.settings.autoUpgrade = !state.settings.autoUpgrade;
      await RDSStorage.saveSettings({ autoUpgrade: state.settings.autoUpgrade });
      toggleUpgrade.classList.toggle('active', state.settings.autoUpgrade);
    });

    if (toggleReloadMode) {
      toggleReloadMode.addEventListener('click', async () => {
        state.settings.reloadMode = state.settings.reloadMode === 'hard' ? 'background' : 'hard';
        await RDSStorage.saveSettings({ reloadMode: state.settings.reloadMode });
        toggleReloadMode.classList.toggle('active', state.settings.reloadMode === 'hard');
        addLogEntry(
          state.settings.reloadMode === 'hard' ? 'START' : 'ALERT',
          state.settings.reloadMode === 'hard'
            ? 'Full Page Reload enabled (waits for course table on each reload).'
            : 'Silent Background Sync enabled.'
        );
      });
    }

    intervalSlider.addEventListener('input', async (e) => {
      const val = parseFloat(e.target.value);
      state.settings.interval = val;
      e.target.previousElementSibling.textContent = `${val}s`;
      await RDSStorage.saveSettings({ interval: val });
    });

    targetsInput.addEventListener('input', (e) => {
      const start = e.target.selectionStart;
      const end = e.target.selectionEnd;
      e.target.value = e.target.value.toUpperCase();
      e.target.setSelectionRange(start, end);
    });

    targetsInput.addEventListener('change', async (e) => {
      const val = RDSParser.cleanCode(e.target.value);
      e.target.value = val;
      if (state.activeProfile) {
        state.activeProfile.sections = val;
        const profiles = await RDSStorage.getProfiles();
        const idx = profiles.findIndex(p => p.id === state.activeProfile.id);
        if (idx !== -1) {
          profiles[idx].sections = val;
          await RDSStorage.saveProfiles(profiles);
        }
      }
      refreshParsedGroups();
    });
  }

  function refreshParsedGroups() {
    const input = document.getElementById('rds-targets-input');
    const raw = input ? input.value : (state.activeProfile?.sections || '');
    state.parsedGroups = RDSParser.parseSectionGroups(raw);
    renderTargetChips();
  }

  function updateHUDStatus(statusState, text, dotClass = '') {
    const dot = document.getElementById('rds-status-dot');
    const txt = document.getElementById('rds-status-text');
    if (txt) txt.textContent = text;
    if (dot) {
      dot.className = 'rds-hud-dot';
      if (dotClass) dot.classList.add(dotClass);
    }
  }

  function renderTargetChips() {
    const container = document.getElementById('rds-target-chips');
    const countEl = document.getElementById('rds-targets-count');
    if (!container) return;

    if (!state.parsedGroups || state.parsedGroups.length === 0) {
      container.innerHTML = '<div style="font-size: 11px; color: #64748b; padding: 4px;">No target sections configured.</div>';
      if (countEl) countEl.textContent = '0 targets';
      return;
    }

    let totalTargets = 0;
    container.innerHTML = '';

    state.parsedGroups.forEach((group, gIdx) => {
      const isPriority = group.type === 'priority';
      const card = document.createElement('div');
      card.className = 'rds-hud-target-card';
      card.id = `rds-group-card-${gIdx}`;

      const title = isPriority ? group.targets.join(' > ') : group.targets[0];
      totalTargets += group.targets.length;

      card.innerHTML = `
        <span class="rds-hud-target-name">${isPriority ? '⚡ ' : ''}${title}</span>
        <span class="rds-hud-seat-pill full" id="rds-seat-pill-${gIdx}">Scanning...</span>
      `;
      container.appendChild(card);
    });

    if (countEl) countEl.textContent = `${totalTargets} targets`;
  }

  function showHudNotice(type, htmlContent) {
    const banner = document.getElementById('rds-hud-notice-banner');
    if (!banner) return;
    banner.className = `rds-hud-notice ${type || 'danger'} visible`;
    banner.innerHTML = htmlContent;
  }

  function hideHudNotice() {
    const banner = document.getElementById('rds-hud-notice-banner');
    if (!banner) return;
    banner.className = 'rds-hud-notice danger';
    banner.innerHTML = '';
  }

  function syncAudioPrompt() {
    const prompt = document.getElementById('rds-audio-prompt');
    if (!prompt) return;
    const needsAudio = state.settings.soundEnabled || state.settings.backgroundKeepAlive;
    const suspended = state.isMonitoring && needsAudio && RDSAudio.isSuspended();
    prompt.classList.toggle('visible', suspended);
  }

  function updateGroupCard(gIdx, section, seatInfo, isSaved, heldSection = null) {
    const pill = document.getElementById(`rds-seat-pill-${gIdx}`);
    if (!pill) return;

    if (isSaved) {
      pill.className = 'rds-hud-seat-pill saved';
      const label = heldSection && state.parsedGroups[gIdx]?.type === 'priority' ? `${heldSection} ` : '';
      pill.textContent = `SAVED ${label}(${seatInfo.text})`.trim();
    } else if (seatInfo.isOpen) {
      pill.className = 'rds-hud-seat-pill open';
      pill.textContent = `OPEN (${seatInfo.available} left)`;
    } else {
      pill.className = 'rds-hud-seat-pill full';
      pill.textContent = `FULL (${seatInfo.text})`;
    }
  }

  function updateGroupCardHiddenFull(gIdx) {
    const pill = document.getElementById(`rds-seat-pill-${gIdx}`);
    if (!pill) return;
    pill.className = 'rds-hud-seat-pill full';
    pill.textContent = 'FULL / Watching';
  }

  async function addLogEntry(action, details) {
    const entry = await RDSStorage.addLog(null, action, details);
    state.currentLogs.unshift(entry);
    renderLogs();
  }

  function renderLogs() {
    const box = document.getElementById('rds-log-box');
    if (!box) return;

    if (state.currentLogs.length === 0) {
      box.innerHTML = '<div style="color: #64748b; font-size: 10.5px;">No logs recorded yet.</div>';
      return;
    }

    box.innerHTML = state.currentLogs.slice(0, 50).map(l => `
      <div class="rds-hud-log-entry">
        <span class="rds-hud-log-time">${l.timestamp}</span>
        <span class="rds-hud-log-action ${l.action}">${l.action}:</span>
        <span>${RDSDom.escapeHTML(l.details)}</span>
      </div>
    `).join('');
  }

  RDSApp.hud = {
    setupFloatingHUD,
    checkCachedUpdateBanner,
    refreshParsedGroups,
    updateHUDStatus,
    renderTargetChips,
    showHudNotice,
    hideHudNotice,
    syncAudioPrompt,
    updateGroupCard,
    updateGroupCardHiddenFull,
    addLogEntry,
    renderLogs
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
