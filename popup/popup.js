/**
 * RDS Advising Assistant - Popup Controller
 */

document.addEventListener('DOMContentLoaded', async () => {
  const selectProfile = document.getElementById('select-profile');
  const inputSections = document.getElementById('input-sections');
  const inputStudentId = document.getElementById('input-student-id');
  const inputPassword = document.getElementById('input-password');
  const btnTogglePass = document.getElementById('btn-toggle-pass');
  const btnToggleCredEdit = document.getElementById('btn-toggle-cred-edit');
  const credentialsBox = document.getElementById('credentials-box');
  const btnToggleMonitor = document.getElementById('btn-toggle-monitor');
  const btnOpenPortal = document.getElementById('btn-open-portal');
  const btnOpenOptions = document.getElementById('btn-open-options');
  const linkDocs = document.getElementById('link-docs');
  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const statusDetail = document.getElementById('status-detail');
  const portalBadge = document.getElementById('portal-badge');
  const logBox = document.getElementById('popup-log-box');
  const logCount = document.getElementById('log-count');
  const updateBanner = document.getElementById('update-banner');
  const updateTitle = document.getElementById('update-title');
  const updateNotes = document.getElementById('update-notes');
  const btnDownloadUpdate = document.getElementById('btn-download-update');
  const btnReloadExtension = document.getElementById('btn-reload-extension');
  const linkCheckUpdate = document.getElementById('link-check-update');
  const versionLabel = document.getElementById('popup-version-label');

  if (versionLabel && chrome.runtime.getManifest) {
    versionLabel.textContent = `NSU RDS Helper • v${chrome.runtime.getManifest().version}`;
  }

  let activeTab = null;
  let isRdsTab = false;
  let tabConnected = false;
  let currentPageType = null;
  let isMonitoring = false;
  let profiles = [];
  let currentProfile = null;

  // 1. Load active tab information
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  isRdsTab = Boolean(tab && tab.url && /^https:\/\/(rds3|advising)\.northsouth\.edu\//.test(tab.url));

  // 2. Load profiles & active profile
  profiles = await RDSStorage.getProfiles();
  currentProfile = await RDSStorage.getActiveProfile();

  renderProfilesDropdown();
  updateProfileFields();

  // 3. Load logs & cached update status
  renderLogs();
  loadUpdateBanner();

  // 4. Check portal state on active tab
  if (isRdsTab) {
    portalBadge.textContent = 'Portal Active';
    portalBadge.className = 'badge online';
    statusDetail.textContent = 'RDS Tab connected';

    try {
      const response = await chrome.tabs.sendMessage(activeTab.id, { action: 'GET_STATUS' });
      if (response) {
        tabConnected = true;
        currentPageType = response.pageType || (response.isAdvisingPage ? 'advising' : 'other');
        isMonitoring = response.isMonitoring;
        updateMonitoringUI(isMonitoring);
        if (currentPageType !== 'advising' && !isMonitoring) {
          statusText.textContent = currentPageType === 'login' ? 'On Login Page' : 'Not on Advising Page';
          statusDetail.textContent = currentPageType === 'login'
            ? 'Finish logging in to open Advising'
            : 'Click below to open /students/advising';
          btnToggleMonitor.textContent = currentPageType === 'login'
            ? '🔑 Log In First (Auto-Fill Active)'
            : '🧭 Go to Advising Window';
        } else {
          statusDetail.textContent = response.windowOpen ? 'Advising Window Open' : 'Advising Window Waiting/Closed';
        }
      }
    } catch (e) {
      // Content script disconnected (e.g. extension was reloaded) or page not finished loading
      tabConnected = false;
      statusText.textContent = 'Refresh Needed';
      statusDetail.textContent = 'Reload the RDS tab to reconnect';
      btnToggleMonitor.textContent = '🔄 Refresh RDS Tab to Connect';
    }
  } else {
    portalBadge.textContent = 'Not on RDS';
    portalBadge.className = 'badge';
    statusText.textContent = 'Portal Inactive';
    statusDetail.textContent = 'Open RDS advising page to monitor';
    btnToggleMonitor.disabled = true;
    btnToggleMonitor.style.opacity = '0.6';
  }

  // --------------------------------------------------------------------------
  // Event Handlers
  // --------------------------------------------------------------------------

  function updateProfileFields() {
    if (!currentProfile) return;
    inputSections.value = currentProfile.sections || '';
    inputStudentId.value = currentProfile.studentId || '';
    inputPassword.value = currentProfile.password || '';
  }

  selectProfile.addEventListener('change', async (e) => {
    const selectedId = e.target.value;
    await RDSStorage.setActiveProfileId(selectedId);
    currentProfile = profiles.find(p => p.id === selectedId) || null;
    updateProfileFields();
  });

  async function saveCurrentProfile() {
    if (!currentProfile) return;
    currentProfile.sections = RDSParser.cleanCode(inputSections.value);
    currentProfile.studentId = inputStudentId.value.trim().toUpperCase();
    currentProfile.password = inputPassword.value;
    const idx = profiles.findIndex(p => p.id === currentProfile.id);
    if (idx !== -1) {
      profiles[idx] = { ...currentProfile };
      await RDSStorage.saveProfiles(profiles);
      renderProfilesDropdown();
    }
  }

  inputSections.addEventListener('input', (e) => {
    const start = e.target.selectionStart;
    const end = e.target.selectionEnd;
    e.target.value = e.target.value.toUpperCase();
    e.target.setSelectionRange(start, end);
  });

  inputSections.addEventListener('change', saveCurrentProfile);
  inputStudentId.addEventListener('change', saveCurrentProfile);
  inputPassword.addEventListener('change', saveCurrentProfile);

  btnTogglePass.addEventListener('click', () => {
    const isPass = inputPassword.type === 'password';
    inputPassword.type = isPass ? 'text' : 'password';
    btnTogglePass.textContent = isPass ? '🙈' : '👁️';
  });

  btnToggleCredEdit.addEventListener('click', () => {
    const isHidden = credentialsBox.style.display === 'none';
    credentialsBox.style.display = isHidden ? 'block' : 'none';
    btnToggleCredEdit.textContent = isHidden ? '▲ Hide' : '🔑 Credentials';
  });

  btnToggleMonitor.addEventListener('click', async () => {
    if (!isRdsTab || !activeTab) return;

    if (!tabConnected) {
      await chrome.tabs.reload(activeTab.id);
      window.close();
      return;
    }

    try {
      const response = await chrome.tabs.sendMessage(activeTab.id, { action: 'TOGGLE_MONITOR' });
      if (response && response.requiresAdvisingPage) {
        if (response.pageType === 'login' || response.pageType === 'challenge') {
          statusText.textContent = 'Log In Required';
          statusDetail.textContent = 'Complete login first, then start monitoring on /students/advising';
          return;
        }
        const origin = new URL(activeTab.url).origin;
        await chrome.tabs.update(activeTab.id, { url: `${origin}/students/advising` });
        window.close();
        return;
      }
      if (response) {
        isMonitoring = response.isMonitoring;
        updateMonitoringUI(isMonitoring);
      }
    } catch (err) {
      console.error('Failed to communicate with tab:', err);
      await chrome.tabs.reload(activeTab.id);
      window.close();
    }
  });

  btnOpenPortal.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ action: 'OPEN_PORTAL' });
    window.close();
  });

  btnOpenOptions.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  if (linkDocs) {
    linkDocs.addEventListener('click', (e) => {
      e.preventDefault();
      chrome.runtime.openOptionsPage();
    });
  }

  let latestDownloadUrl = '';

  async function loadUpdateBanner() {
    const info = await RDSStorage.get('rds_update_info', null);
    renderUpdateBanner(info);
  }

  function renderUpdateBanner(info) {
    if (!updateBanner) return;
    if (info && info.updateAvailable && info.latestVersion) {
      updateBanner.style.display = 'flex';
      if (updateTitle) updateTitle.textContent = `⬆️ Update v${info.latestVersion} Available`;
      if (updateNotes) updateNotes.textContent = info.notes || 'Download latest ZIP & click Reload in chrome://extensions.';
      latestDownloadUrl = info.downloadUrl || '';
    } else {
      updateBanner.style.display = 'none';
    }
  }

  if (btnDownloadUpdate) {
    btnDownloadUpdate.addEventListener('click', () => {
      if (latestDownloadUrl) {
        chrome.tabs.create({ url: latestDownloadUrl });
      } else {
        chrome.tabs.create({ url: 'https://github.com/tzrahiq/nsu-advising-assistant/releases/latest' });
      }
    });
  }

  if (btnReloadExtension) {
    btnReloadExtension.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ action: 'RELOAD_EXTENSION' });
    });
  }

  if (linkCheckUpdate) {
    linkCheckUpdate.addEventListener('click', async (e) => {
      e.preventDefault();
      const orig = linkCheckUpdate.textContent;
      linkCheckUpdate.textContent = 'Checking...';
      try {
        const info = await chrome.runtime.sendMessage({ action: 'CHECK_UPDATES' });
        renderUpdateBanner(info);
        linkCheckUpdate.textContent = info && info.updateAvailable
          ? `v${info.latestVersion} Ready!`
          : 'Up to date';
      } catch (err) {
        linkCheckUpdate.textContent = 'Check failed';
      }
      setTimeout(() => {
        linkCheckUpdate.textContent = orig;
      }, 2500);
    });
  }

  // --------------------------------------------------------------------------
  // Helpers
  // --------------------------------------------------------------------------

  function renderProfilesDropdown() {
    selectProfile.innerHTML = '';
    profiles.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name || 'Student'} (${p.studentId || 'ID'})`;
      if (currentProfile && p.id === currentProfile.id) {
        opt.selected = true;
      }
      selectProfile.appendChild(opt);
    });
  }

  function updateMonitoringUI(running) {
    if (running) {
      statusDot.className = 'status-dot active';
      statusText.textContent = 'Monitoring Active';
      btnToggleMonitor.textContent = '⏹ Stop Monitoring';
      btnToggleMonitor.className = 'btn btn-primary stop';
    } else {
      statusDot.className = 'status-dot paused';
      statusText.textContent = 'Monitoring Paused';
      btnToggleMonitor.textContent = '▶ Start Monitoring';
      btnToggleMonitor.className = 'btn btn-primary';
    }
  }

  async function renderLogs() {
    const logs = await RDSStorage.getLogs();
    if (logCount) logCount.textContent = `${logs.length} events`;

    if (!logs || logs.length === 0) {
      logBox.innerHTML = '<div class="log-placeholder">No activity recorded yet.</div>';
      return;
    }

    logBox.innerHTML = logs.slice(0, 10).map(l => `
      <div class="log-item">
        <span class="log-time">${l.timestamp}</span>
        <span class="log-act ${l.action}">${l.action}:</span>
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHTML(l.details)}</span>
      </div>
    `).join('');
  }

  function escapeHTML(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
});

