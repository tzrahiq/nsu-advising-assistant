/**
 * RDS Advising Assistant - Options & Profile Management
 */

document.addEventListener('DOMContentLoaded', async () => {
  // Navigation
  const navItems = document.querySelectorAll('.nav-item');
  const tabPanels = document.querySelectorAll('.tab-panel');
  const panelTitle = document.getElementById('panel-title');

  // Top Actions
  const btnSaveAll = document.getElementById('btn-save-all');
  const btnLaunchRds = document.getElementById('btn-launch-rds');

  // Profiles
  const profilesContainer = document.getElementById('profiles-container');
  const btnAddProfile = document.getElementById('btn-add-profile');

  // Automation Settings Elements
  const inputInterval = document.getElementById('setting-interval');
  const inputJitter = document.getElementById('setting-jitter');
  const inputAutoGrab = document.getElementById('setting-autograb');
  const inputAutosave = document.getElementById('setting-autosave');
  const inputAutoupgrade = document.getElementById('setting-autoupgrade');
  const inputAutorefreshClosed = document.getElementById('setting-autorefresh-closed');
  const inputClosedDelay = document.getElementById('setting-closed-delay');
  const inputReloadMode = document.getElementById('setting-reload-mode');
  const inputAutoPairLabs = document.getElementById('setting-autopair-labs');
  const inputBlockFinals = document.getElementById('setting-block-finals');
  const inputAutoStart = document.getElementById('setting-autostart');
  const inputAutoRedirect = document.getElementById('setting-autoredirect');
  const inputAutoSubmitCaptcha = document.getElementById('setting-autosubmit-captcha');
  const inputSessionHeartbeat = document.getElementById('setting-session-heartbeat');
  const inputKeepAlive = document.getElementById('setting-keepalive');
  const inputAutofill = document.getElementById('setting-autofill');
  const inputDebug = document.getElementById('setting-debug');

  // Sound Elements
  const inputSoundEnabled = document.getElementById('setting-sound-enabled');
  const inputSoundVolume = document.getElementById('setting-sound-volume');
  const volumeLabel = document.getElementById('volume-label');
  const btnTestAlert = document.getElementById('btn-test-alert');
  const btnTestSuccess = document.getElementById('btn-test-success');
  const btnTestFail = document.getElementById('btn-test-fail');

  // Logs & Backup Elements
  const logsTableBody = document.getElementById('options-logs-body');
  const btnExportCsv = document.getElementById('btn-export-csv');
  const btnClearAllLogs = document.getElementById('btn-clear-all-logs');
  const btnExportJson = document.getElementById('btn-export-json');
  const btnImportJson = document.getElementById('btn-import-json');
  const fileImportJson = document.getElementById('file-import-json');

  // State
  let settings = {};
  let profiles = [];
  let activeProfileId = 'default';

  // --------------------------------------------------------------------------
  // 1. Tab Navigation
  // --------------------------------------------------------------------------
  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const targetTab = item.getAttribute('data-tab');

      navItems.forEach(nav => nav.classList.remove('active'));
      item.classList.add('active');

      tabPanels.forEach(panel => {
        panel.classList.remove('active');
        if (panel.id === `panel-${targetTab}`) {
          panel.classList.add('active');
        }
      });

      const titleMap = {
        profiles: 'Student Profiles',
        automation: 'Automation & Timing',
        sound: 'Sound Alerts',
        logs: 'Activity Logs & Backup',
        guide: 'Syntax & Advising Guide'
      };
      if (panelTitle) panelTitle.textContent = titleMap[targetTab] || 'Settings';
    });
  });

  // --------------------------------------------------------------------------
  // 2. Load Initial Data
  // --------------------------------------------------------------------------
  async function loadData() {
    settings = await RDSStorage.getSettings();
    profiles = await RDSStorage.getProfiles();
    const activeProf = await RDSStorage.getActiveProfile();
    activeProfileId = activeProf ? activeProf.id : (profiles[0]?.id || 'default');

    // Populate Automation Inputs
    inputInterval.value = settings.interval || 2.0;
    inputJitter.checked = Boolean(settings.jitter);
    if (inputAutoGrab) inputAutoGrab.checked = settings.autoGrab !== false;
    inputAutosave.checked = Boolean(settings.autoSave);
    inputAutoupgrade.checked = Boolean(settings.autoUpgrade);
    inputAutorefreshClosed.checked = Boolean(settings.autoRefreshOnClosed);
    inputClosedDelay.value = settings.refreshDelayOnClosed || 30;
    if (inputReloadMode) inputReloadMode.value = settings.reloadMode || 'background';
    if (inputAutoPairLabs) inputAutoPairLabs.checked = Boolean(settings.autoPairLabs);
    if (inputBlockFinals) inputBlockFinals.checked = Boolean(settings.blockSameDayFinals);
    if (inputAutoStart) inputAutoStart.checked = Boolean(settings.autoStartOnAdvising);
    if (inputAutoRedirect) inputAutoRedirect.checked = Boolean(settings.autoRedirectToAdvising);
    if (inputAutoSubmitCaptcha) inputAutoSubmitCaptcha.checked = Boolean(settings.autoSubmitCaptcha);
    if (inputSessionHeartbeat) inputSessionHeartbeat.checked = Boolean(settings.sessionHeartbeat);
    if (inputKeepAlive) inputKeepAlive.checked = Boolean(settings.backgroundKeepAlive);
    inputAutofill.checked = Boolean(settings.autoFillLogin);
    if (inputDebug) inputDebug.checked = Boolean(settings.debug);

    // Populate Sound Inputs
    inputSoundEnabled.checked = Boolean(settings.soundEnabled);
    inputSoundVolume.value = settings.soundVolume !== undefined ? settings.soundVolume : 0.75;
    volumeLabel.textContent = `${Math.round(inputSoundVolume.value * 100)}%`;

    renderProfiles();
    renderLogs();
  }

  // --------------------------------------------------------------------------
  // 3. Profiles Rendering & Management
  // --------------------------------------------------------------------------
  function renderProfiles() {
    profilesContainer.innerHTML = '';

    profiles.forEach((profile, index) => {
      const isActive = profile.id === activeProfileId;
      const card = document.createElement('div');
      card.className = `profile-card ${isActive ? 'active-profile' : ''}`;
      card.id = `profile-card-${profile.id}`;

      card.innerHTML = `
        <div class="profile-card-top">
          <div class="profile-name-id">
            <strong style="color: #f8fafc; font-size: 13.5px;">${RDSDom.escapeHTML(profile.name || 'Student')}</strong>
            <span style="color: #94a3b8; font-size: 12px;">ID: ${RDSDom.escapeHTML(profile.studentId || 'Not Set')}</span>
            ${isActive ? '<span class="profile-active-tag">Active Account</span>' : ''}
          </div>
          <div style="display: flex; gap: 6px;">
            ${!isActive ? `<button type="button" class="btn btn-secondary btn-activate-profile" data-id="${profile.id}" style="padding: 4px 10px; font-size: 11px;">Set Active</button>` : ''}
            <button type="button" class="btn btn-danger btn-delete-profile" data-index="${index}" style="padding: 4px 8px; font-size: 11px;" ${profiles.length <= 1 ? 'disabled title="At least one profile is required"' : ''}>Delete</button>
          </div>
        </div>

        <div class="profile-inputs-grid">
          <div>
            <label class="profile-field-label">Profile Label</label>
            <input type="text" class="input-text profile-name-input" data-index="${index}" value="${RDSDom.escapeHTML(profile.name || '')}" placeholder="e.g. My Account">
          </div>
          <div>
            <label class="profile-field-label">Student ID</label>
            <input type="text" class="input-text profile-id-input" data-index="${index}" value="${RDSDom.escapeHTML(profile.studentId || '')}" placeholder="e.g. 2110000">
          </div>
          <div>
            <label class="profile-field-label">Password (Optional Autofill)</label>
            <input type="password" class="input-text profile-pass-input" data-index="${index}" value="${RDSDom.escapeHTML(profile.password || '')}" placeholder="RDS Portal Password">
          </div>
        </div>

        <div>
          <label class="profile-field-label">Target Sections & Priorities</label>
          <input type="text" class="input-text profile-sections-input" data-index="${index}" value="${RDSDom.escapeHTML(profile.sections || '')}" placeholder="e.g. CSE499A.13, CSE332.2 > CSE332.23, EEE154">
        </div>
      `;

      profilesContainer.appendChild(card);
    });

    attachProfileCardListeners();
  }

  function attachProfileCardListeners() {
    // Activate profile
    document.querySelectorAll('.btn-activate-profile').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        activeProfileId = id;
        await RDSStorage.setActiveProfileId(id);
        renderProfiles();
      });
    });

    // Delete profile
    document.querySelectorAll('.btn-delete-profile').forEach(btn => {
      btn.addEventListener('click', async () => {
        const idx = parseInt(btn.getAttribute('data-index'), 10);
        if (confirm(`Are you sure you want to delete profile "${profiles[idx].name}"?`)) {
          profiles.splice(idx, 1);
          if (!profiles.some(p => p.id === activeProfileId)) {
            activeProfileId = profiles[0]?.id || 'default';
            await RDSStorage.setActiveProfileId(activeProfileId);
          }
          await RDSStorage.saveProfiles(profiles);
          renderProfiles();
        }
      });
    });

    // Edit listeners
    document.querySelectorAll('.profile-name-input').forEach(input => {
      input.addEventListener('change', (e) => {
        const idx = parseInt(e.target.getAttribute('data-index'), 10);
        profiles[idx].name = e.target.value;
      });
    });

    document.querySelectorAll('.profile-id-input').forEach(input => {
      input.addEventListener('input', (e) => {
        const start = e.target.selectionStart;
        const end = e.target.selectionEnd;
        e.target.value = e.target.value.toUpperCase();
        e.target.setSelectionRange(start, end);
      });
      input.addEventListener('change', (e) => {
        const idx = parseInt(e.target.getAttribute('data-index'), 10);
        profiles[idx].studentId = e.target.value.trim().toUpperCase();
      });
    });

    document.querySelectorAll('.profile-pass-input').forEach(input => {
      input.addEventListener('change', (e) => {
        const idx = parseInt(e.target.getAttribute('data-index'), 10);
        profiles[idx].password = e.target.value;
      });
    });

    document.querySelectorAll('.profile-sections-input').forEach(input => {
      input.addEventListener('input', (e) => {
        const start = e.target.selectionStart;
        const end = e.target.selectionEnd;
        e.target.value = e.target.value.toUpperCase();
        e.target.setSelectionRange(start, end);
      });
      input.addEventListener('change', (e) => {
        const idx = parseInt(e.target.getAttribute('data-index'), 10);
        profiles[idx].sections = RDSParser.cleanCode(e.target.value);
        e.target.value = profiles[idx].sections;
      });
    });
  }

  btnAddProfile.addEventListener('click', () => {
    const newId = 'profile_' + Date.now().toString(36);
    profiles.push({
      id: newId,
      name: `Student ${profiles.length + 1}`,
      studentId: '',
      password: '',
      sections: 'CSE499A.13'
    });
    renderProfiles();
  });

  // --------------------------------------------------------------------------
  // 4. Sound Testing
  // --------------------------------------------------------------------------
  inputSoundVolume.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    volumeLabel.textContent = `${Math.round(val * 100)}%`;
  });

  btnTestAlert.addEventListener('click', () => {
    const vol = parseFloat(inputSoundVolume.value);
    RDSAudio.playAlert(vol);
  });

  btnTestSuccess.addEventListener('click', () => {
    const vol = parseFloat(inputSoundVolume.value);
    RDSAudio.playSuccess(vol);
  });

  btnTestFail.addEventListener('click', () => {
    const vol = parseFloat(inputSoundVolume.value);
    RDSAudio.playFail(vol);
  });

  // --------------------------------------------------------------------------
  // 5. Save All Settings
  // --------------------------------------------------------------------------
  btnSaveAll.addEventListener('click', async () => {
    const updatedSettings = {
      interval: parseFloat(inputInterval.value) || 2.0,
      jitter: inputJitter.checked,
      autoGrab: inputAutoGrab ? inputAutoGrab.checked : true,
      autoSave: inputAutosave.checked,
      autoUpgrade: inputAutoupgrade.checked,
      autoRefreshOnClosed: inputAutorefreshClosed.checked,
      refreshDelayOnClosed: parseInt(inputClosedDelay.value, 10) || 30,
      reloadMode: inputReloadMode ? inputReloadMode.value : 'background',
      autoPairLabs: inputAutoPairLabs ? inputAutoPairLabs.checked : true,
      blockSameDayFinals: inputBlockFinals ? inputBlockFinals.checked : false,
      autoStartOnAdvising: inputAutoStart ? inputAutoStart.checked : false,
      autoRedirectToAdvising: inputAutoRedirect ? inputAutoRedirect.checked : true,
      autoSubmitCaptcha: inputAutoSubmitCaptcha ? inputAutoSubmitCaptcha.checked : true,
      sessionHeartbeat: inputSessionHeartbeat ? inputSessionHeartbeat.checked : true,
      backgroundKeepAlive: inputKeepAlive ? inputKeepAlive.checked : true,
      autoFillLogin: inputAutofill.checked,
      debug: inputDebug ? inputDebug.checked : false,
      soundEnabled: inputSoundEnabled.checked,
      soundVolume: parseFloat(inputSoundVolume.value)
    };

    await RDSStorage.saveSettings(updatedSettings);
    await RDSStorage.saveProfiles(profiles);
    await RDSStorage.setActiveProfileId(activeProfileId);

    btnSaveAll.textContent = '✓ Saved!';
    btnSaveAll.style.background = '#10b981';
    setTimeout(() => {
      btnSaveAll.textContent = '💾 Save Changes';
      btnSaveAll.style.background = '';
    }, 1500);
  });

  btnLaunchRds.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ action: 'OPEN_PORTAL' });
  });

  // --------------------------------------------------------------------------
  // 6. Logs & Backup Export/Import
  // --------------------------------------------------------------------------
  async function renderLogs() {
    const logs = await RDSStorage.getLogs();
    logsTableBody.innerHTML = '';

    if (!logs || logs.length === 0) {
      logsTableBody.innerHTML = '<tr><td colspan="3" style="text-align: center; color: #64748b; padding: 20px;">No activity logs recorded.</td></tr>';
      return;
    }

    logs.forEach(l => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="color: #94a3b8;">${l.timestamp}</td>
        <td><strong style="color: ${getActionColor(l.action)}">${l.action}</strong></td>
        <td>${RDSDom.escapeHTML(l.details || l.section || '')}</td>
      `;
      logsTableBody.appendChild(tr);
    });
  }

  function getActionColor(act) {
    if (act === 'SAVED') return '#34d399';
    if (act === 'UPGRADE') return '#38bdf8';
    if (act === 'ALERT' || act === 'CLASH' || act === 'FINALS') return '#fbbf24';
    if (act === 'ERROR') return '#f87171';
    return '#cbd5e1';
  }

  btnExportCsv.addEventListener('click', async () => {
    const logs = await RDSStorage.getLogs();
    if (!logs || logs.length === 0) {
      alert('No logs to export.');
      return;
    }

    const headers = ['Timestamp', 'Action', 'Details'];
    const rows = logs.map(l => [
      `"${l.timestamp}"`,
      `"${l.action}"`,
      `"${(l.details || '').replace(/"/g, '""')}"`
    ]);

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    downloadFile(csvContent, `rds_assistant_logs_${Date.now()}.csv`, 'text/csv');
  });

  btnClearAllLogs.addEventListener('click', async () => {
    if (confirm('Clear all recorded activity logs?')) {
      await RDSStorage.clearLogs();
      renderLogs();
    }
  });

  btnExportJson.addEventListener('click', async () => {
    const currentProfiles = await RDSStorage.getProfiles();
    const currentSettings = await RDSStorage.getSettings();
    const activeProfId = await RDSStorage.get('rds_active_profile_id', 'default');

    const backup = {
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      activeProfileId: activeProfId,
      profiles: currentProfiles,
      settings: currentSettings
    };

    const jsonStr = JSON.stringify(backup, null, 2);
    downloadFile(jsonStr, `rds_assistant_backup_${Date.now()}.json`, 'application/json');
  });

  btnImportJson.addEventListener('click', () => {
    fileImportJson.click();
  });

  fileImportJson.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const data = JSON.parse(event.target.result);
        if (data.profiles && Array.isArray(data.profiles)) {
          profiles = data.profiles;
          await RDSStorage.saveProfiles(profiles);
        }
        if (data.settings) {
          await RDSStorage.saveSettings(data.settings);
        }
        if (data.activeProfileId) {
          activeProfileId = data.activeProfileId;
          await RDSStorage.setActiveProfileId(activeProfileId);
        }
        await loadData();
        alert('Configuration backup successfully imported!');
      } catch (err) {
        alert('Invalid JSON backup file: ' + err.message);
      }
    };
    reader.readAsText(file);
  });

  function downloadFile(content, fileName, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // Initialize
  await loadData();
});

