/**
 * RDS Advising Assistant - Content Script
 * In-page controller, floating HUD, monitoring engine, and auto-seat grabber.
 */

(function () {
  'use strict';

  // Prevent duplicate execution
  if (window.__RDS_ASSISTANT_CONTENT_LOADED__) return;
  window.__RDS_ASSISTANT_CONTENT_LOADED__ = true;

  console.log('[RDS Assistant] Content script initialized on', window.location.href);

  // Global Controller State
  let isMonitoring = false;
  let monitorTimer = null;
  let settings = {};
  let activeProfile = null;
  let parsedGroups = [];
  let currentLogs = [];
  let bridgeReady = false;
  let refreshCountdownTimer = null;
  let heartbeatTimer = null;
  let backoffFailures = 0;
  let lockReleaseFn = null;
  let activeGrabTracker = null;
  const lastUnparseableLog = {};
  const lastFinalsBlockLog = {};

  const SESSION_REDIRECT_KEY = 'rds_assistant_redirected_advising';
  const SLOW_RESPONSE_MS = 4000;

  // --------------------------------------------------------------------------
  // 1. Initialization & Router
  // --------------------------------------------------------------------------

  async function init() {
    settings = await RDSStorage.getSettings();
    activeProfile = await RDSStorage.getActiveProfile();
    currentLogs = await RDSStorage.getLogs();

    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const isLoginPage = Boolean(
      document.getElementById('UserName') ||
      document.querySelector("input[type='password'], input[name='Password'], input[name='password'], .cf-turnstile, [name='cf-turnstile-response']") ||
      pathname === '/' ||
      pathname.includes('login') ||
      pathname.includes('auth')
    );

    const isAdvisingPage = Boolean(
      pathname.includes('/advising') ||
      document.getElementById('advSlip') ||
      document.getElementById('courseList')
    );
    const isDashboardLanding = !isAdvisingPage && (
      pathname === '/students' ||
      pathname === '/students/index' ||
      pathname === '/students/home'
    );
    const hasLogout = Boolean(document.querySelector("a[href*='logout'], form[action*='logout'], a[href*='signout']"));

    if (isLoginPage && !isAdvisingPage) {
      if (hasLogout && settings.autoRedirectToAdvising && !sessionStorage.getItem(SESSION_REDIRECT_KEY)) {
        sessionStorage.setItem(SESSION_REDIRECT_KEY, '1');
        console.log('[RDS Assistant] Already logged in, auto-redirecting to advising...');
        window.location.href = `${window.location.origin}/students/advising`;
        return;
      }
      setupLoginHelper();
    } else if (isDashboardLanding && settings.autoRedirectToAdvising && !sessionStorage.getItem(SESSION_REDIRECT_KEY)) {
      sessionStorage.setItem(SESSION_REDIRECT_KEY, '1');
      console.log('[RDS Assistant] On student dashboard landing, auto-redirecting to advising...');
      window.location.href = `${window.location.origin}/students/advising`;
      return;
    }

    // Initialize the In-Page HUD ONLY on the advising portal page
    if (isAdvisingPage) {
      setupFloatingHUD();
      setupBridgeListener();
      checkBridgeConnection();
      startSessionHeartbeat();

      // Check if monitoring was active before reload OR autoStartOnAdvising is enabled
      // Only explicit userStopped === true blocks autoStartOnAdvising
      const monState = await RDSStorage.getMonitoringState();
      const shouldAutoStart = RDSStorage.shouldAutoStart(monState, settings, isAdvisingPage);

      if (shouldAutoStart) {
        console.log('[RDS Assistant] Auto-starting monitoring...');
        setTimeout(() => {
          if (!isMonitoring) startMonitoring(true);
        }, 500);
      }
    }

    // Release monitor leader lock cleanly on navigation/unload
    window.addEventListener('pagehide', releaseMonitorLock);

    // Sync monitoring state with extension popup
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  }

  /**
   * Detect whether a fetch response represents an expired session (redirect to login or login form HTML).
   */
  function isSessionExpiredResponse(res, htmlText = '', parsedDoc = null) {
    if (res) {
      try {
        const resUrl = new URL(res.url || '', window.location.origin);
        const path = resUrl.pathname.replace(/\/+$/, '') || '/';
        if (path === '/' || /\/(login|auth)/i.test(path)) {
          return true;
        }
        if (res.redirected && !path.includes('/students')) {
          return true;
        }
      } catch (_) {}
    }

    let doc = parsedDoc;
    if (!doc && htmlText && typeof DOMParser !== 'undefined') {
      try {
        doc = new DOMParser().parseFromString(htmlText, 'text/html');
      } catch (_) {}
    }

    if (doc) {
      const hasLoginForm = Boolean(doc.querySelector(
        "#UserName, input[name='UserName'], input[name='username'], input[type='password'], input[name='Password'], .cf-turnstile, [name='cf-turnstile-response']"
      ));
      const hasAdvisingContent = Boolean(doc.getElementById('advSlip') || doc.getElementById('courseList'));
      if (hasLoginForm && !hasAdvisingContent) {
        return true;
      }
    }

    return false;
  }

  async function handleSessionExpired(source = 'Monitor') {
    console.warn(`[RDS Assistant] Session expired detected by ${source}!`);
    if (isMonitoring) {
      await stopMonitoring({ userStopped: false, reason: 'Session expired' });
    }
    updateHUDStatus('Expired', 'SESSION EXPIRED — Log in again!', 'paused');
    showHudNotice(
      'danger',
      `⚠️ Session expired! Monitoring stopped. <a href="${window.location.origin}/" style="color:#fff;text-decoration:underline;">Log in again</a>`
    );
    addLogEntry('ALERT', `Session expired (${source})! Monitoring stopped. Please log in again.`);
    if (settings.soundEnabled) RDSAudio.playFail(settings.soundVolume);
    notifyExtension('RDS Session Expired', 'Your RDS session expired. Log in again to resume monitoring.');
  }

  function startSessionHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (!settings.sessionHeartbeat) return;

    console.log('[RDS Assistant] Session heartbeat armed (5-min ping)');
    heartbeatTimer = setInterval(async () => {
      try {
        const res = await fetch(`${window.location.origin}/students/`, { cache: 'no-store' });
        if (res.ok) {
          const text = await res.text();
          if (isSessionExpiredResponse(res, text)) {
            await handleSessionExpired('Heartbeat');
          } else {
            console.log('[RDS Assistant] Heartbeat: Session confirmed active.');
          }
        }
      } catch (e) {
        console.warn('[RDS Assistant] Heartbeat ping notice:', e);
      }
    }, 5 * 60 * 1000);
  }

  // --------------------------------------------------------------------------
  // 2. Login Page Helper (with Cloudflare Turnstile & 4-Digit CAPTCHA Support)
  // --------------------------------------------------------------------------

  function setupLoginHelper() {
    const userField = document.querySelector("#UserName, input[name='UserName'], input[name='username']");
    const passField = document.querySelector("input[type='password'], input[name='Password'], input[name='password']");
    const turnstileElem = document.querySelector('.cf-turnstile, [data-sitekey], [name="cf-turnstile-response"]');

    if (!userField && !passField && !turnstileElem) return;

    console.log('[RDS Assistant] Login portal detected');

    const container = (userField && userField.closest('form')) ||
                      (passField && passField.closest('form')) ||
                      document.querySelector('form') ||
                      document.body;

    if (!container || document.getElementById('rds-login-helper-bar')) return;

    const bar = document.createElement('div');
    bar.id = 'rds-login-helper-bar';
    bar.style.cssText = `
      margin: 12px 0;
      padding: 10px 14px;
      background: #0f172a;
      color: #38bdf8;
      border: 1px solid #0284c7;
      border-radius: 8px;
      font-size: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      box-shadow: 0 4px 14px rgba(0,0,0,0.25);
    `;

    const profileName = activeProfile ? (activeProfile.name || activeProfile.studentId) : 'No Profile';
    bar.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px">
        <span>⚡ <strong>RDS Assistant:</strong> Profile <em>${escapeHTML(profileName)}</em></span>
        <span id="rds-login-status-text" style="color:#94a3b8;font-size:11px;">(Ready)</span>
      </div>
      <button type="button" id="rds-quick-fill-btn" style="
        background: #0284c7;
        color: white;
        border: none;
        padding: 5px 12px;
        border-radius: 6px;
        cursor: pointer;
        font-weight: 600;
        font-size: 11.5px;
      ">Auto-Fill & Submit</button>
    `;

    container.insertBefore(bar, container.firstChild);

    document.getElementById('rds-quick-fill-btn').addEventListener('click', () => {
      fillCredentialsAndWatch();
    });

    if (settings.autoFillLogin && activeProfile && activeProfile.studentId) {
      setTimeout(() => {
        fillCredentialsAndWatch();
      }, 300);
    }

    function fillCredentialsAndWatch() {
      if (!activeProfile) return;

      const user = document.querySelector("#UserName, input[name='UserName'], input[name='username']");
      if (user && activeProfile.studentId && !user.value) {
        user.value = activeProfile.studentId;
        user.dispatchEvent(new Event('input', { bubbles: true }));
        user.dispatchEvent(new Event('change', { bubbles: true }));
      }

      const pass = document.querySelector("input[type='password'], input[name='Password'], input[name='password']");
      if (pass && activeProfile.password && !pass.value) {
        pass.value = activeProfile.password;
        pass.dispatchEvent(new Event('input', { bubbles: true }));
        pass.dispatchEvent(new Event('change', { bubbles: true }));
      }

      // If Step 1 only (username entered, no password field visible yet)
      if (user && !pass) {
        const nextBtn = document.querySelector("input[type='submit'], button[type='submit'], input[value*='Next'], button");
        if (nextBtn && settings.autoSubmitCaptcha) {
          console.log('[RDS Assistant] Step 1 filled, advancing...');
          const statusText = document.getElementById('rds-login-status-text');
          if (statusText) statusText.textContent = 'Advancing to Step 2...';
          setTimeout(() => nextBtn.click(), 400);
        }
        return;
      }

      // Watch for Cloudflare Turnstile token or fallback 4-digit CAPTCHA
      watchTurnstileAndCaptcha();
    }

    function watchTurnstileAndCaptcha() {
      let isSubmitted = false;
      const statusText = document.getElementById('rds-login-status-text');

      function triggerSubmit(reason) {
        if (isSubmitted) return;
        isSubmitted = true;
        console.log(`[RDS Assistant] Auto-submitting login (${reason})...`);
        if (statusText) {
          statusText.textContent = '🚀 Submitting login...';
          statusText.style.color = '#34d399';
        }

        setTimeout(() => {
          const submitBtn = document.querySelector("input[value*='Login'], input[type='submit'], #btnLogin, button[type='submit']");
          if (submitBtn) {
            submitBtn.click();
          } else {
            const form = document.querySelector('form');
            if (form) form.submit();
          }
        }, 250);
      }

      // 1. Cloudflare Turnstile Detection & Token Watcher
      let pollCount = 0;
      const turnstilePoll = setInterval(() => {
        if (isSubmitted) {
          clearInterval(turnstilePoll);
          return;
        }

        pollCount++;
        // Check if Cloudflare Turnstile has written a response token
        const turnstileInput = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"], input[name="g-recaptcha-response"]');
        if (turnstileInput && turnstileInput.value && turnstileInput.value.trim().length > 10) {
          clearInterval(turnstilePoll);
          triggerSubmit('Cloudflare Turnstile token verified');
          return;
        }

        // Detect if Turnstile widget is rendering
        const widget = document.querySelector('.cf-turnstile, [data-sitekey], iframe[src*="challenges.cloudflare.com"]');
        if (widget && statusText && !isSubmitted) {
          if (pollCount % 4 === 0) {
            statusText.textContent = '🛡️ Cloudflare Turnstile active...';
            statusText.style.color = '#38bdf8';
          }
        }

        // Stop polling after 90 seconds
        if (pollCount > 360) {
          clearInterval(turnstilePoll);
        }
      }, 250);

      // DOM MutationObserver to detect the Turnstile response value immediately
      const observer = new MutationObserver(() => {
        if (isSubmitted) {
          observer.disconnect();
          return;
        }
        const turnstileInput = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"], input[name="g-recaptcha-response"]');
        if (turnstileInput && turnstileInput.value && turnstileInput.value.trim().length > 10) {
          observer.disconnect();
          clearInterval(turnstilePoll);
          triggerSubmit('Cloudflare Turnstile token detected by observer');
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });

      // 2. Legacy 4-digit CAPTCHA fallback
      const captchaInput = document.querySelector("input[name='captcha']");
      if (captchaInput) {
        captchaInput.focus();
        captchaInput.style.outline = '2px solid #38bdf8';
        captchaInput.addEventListener('input', () => {
          const val = captchaInput.value.trim();
          if (settings.autoSubmitCaptcha && val.length >= 4 && /^\d+$/.test(val)) {
            triggerSubmit('4-digit CAPTCHA entered');
          }
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // 3. Floating HUD Construction
  // --------------------------------------------------------------------------

  function setupFloatingHUD() {
    if (document.getElementById('rds-hud-container')) return;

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
            <button type="button" class="rds-hud-toggle-btn ${settings.autoSave ? 'active' : ''}" id="rds-toggle-autosave">
              💾 Auto-Save
            </button>
            <button type="button" class="rds-hud-toggle-btn ${settings.autoUpgrade ? 'active' : ''}" id="rds-toggle-upgrade">
              ⚡ Upgrade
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
    checkAdvisingWindowStatus();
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
        <span>⬆️ Update <strong>v${escapeHTML(info.latestVersion)}</strong> available</span>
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
    const toggleAutoSave = document.getElementById('rds-toggle-autosave');
    const toggleUpgrade = document.getElementById('rds-toggle-upgrade');
    const intervalSlider = document.getElementById('rds-interval-slider');
    const targetsInput = document.getElementById('rds-targets-input');
    const audioPrompt = document.getElementById('rds-audio-prompt');
    const hud = document.getElementById('rds-hud-container');

    if (audioPrompt) {
      audioPrompt.addEventListener('click', async () => {
        const unlocked = await RDSAudio.unlockAudio();
        if (unlocked) {
          if (isMonitoring && settings.backgroundKeepAlive) {
            RDSAudio.startKeepAlive();
          }
          if (settings.soundEnabled) {
            RDSAudio.playAlert(settings.soundVolume);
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
      if (isMonitoring) {
        stopMonitoring();
      } else {
        startMonitoring();
      }
    });

    btnManualSave.addEventListener('click', () => {
      triggerSaveAdvising('Manual Trigger');
    });

    btnReload.addEventListener('click', () => {
      window.location.reload();
    });

    btnSound.addEventListener('click', async () => {
      settings.soundEnabled = !settings.soundEnabled;
      await RDSStorage.saveSettings({ soundEnabled: settings.soundEnabled });
      btnSound.textContent = settings.soundEnabled ? '🔊' : '🔇';
      if (settings.soundEnabled) {
        RDSAudio.playAlert(settings.soundVolume);
      }
    });

    btnMinimize.addEventListener('click', () => {
      hud.classList.toggle('minimized');
    });

    btnClose.addEventListener('click', () => {
      stopMonitoring();
      hud.remove();
    });

    btnClearLogs.addEventListener('click', async () => {
      await RDSStorage.clearLogs();
      currentLogs = [];
      renderLogs();
    });

    toggleAutoSave.addEventListener('click', async () => {
      settings.autoSave = !settings.autoSave;
      await RDSStorage.saveSettings({ autoSave: settings.autoSave });
      toggleAutoSave.classList.toggle('active', settings.autoSave);
    });

    toggleUpgrade.addEventListener('click', async () => {
      settings.autoUpgrade = !settings.autoUpgrade;
      await RDSStorage.saveSettings({ autoUpgrade: settings.autoUpgrade });
      toggleUpgrade.classList.toggle('active', settings.autoUpgrade);
    });

    intervalSlider.addEventListener('input', async (e) => {
      const val = parseFloat(e.target.value);
      settings.interval = val;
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
      if (activeProfile) {
        activeProfile.sections = val;
        const profiles = await RDSStorage.getProfiles();
        const idx = profiles.findIndex(p => p.id === activeProfile.id);
        if (idx !== -1) {
          profiles[idx].sections = val;
          await RDSStorage.saveProfiles(profiles);
        }
      }
      refreshParsedGroups();
    });
  }

  // --------------------------------------------------------------------------
  // 4. Page Bridge Communication (MAIN World)
  // --------------------------------------------------------------------------

  function classifyRDSAlert(text) {
    const lower = String(text || '').toLowerCase();
    if (/(full|no\s*seat|seat.*not|clash|conflict|error|fail|exceed|limit|credit|prereq|pre-req|cannot|can't|unable|not\s*allowed|over|closed|invalid|maximum|denied)/.test(lower)) {
      return 'failure';
    }
    if (/(success|saved)/.test(lower)) {
      return 'success';
    }
    return 'unknown';
  }

  function setupBridgeListener() {
    window.addEventListener('message', (event) => {
      if (event.source !== window || !event.data || event.data.source !== 'RDS_BRIDGE') {
        return;
      }

      const { type, text, success, error, automated } = event.data;

      if (type === 'PONG') {
        bridgeReady = true;
      }

      if (type === 'ALERT_INTERCEPTED') {
        const classification = classifyRDSAlert(text);
        addLogEntry(classification === 'failure' ? 'ERROR' : 'ALERT', text);

        if (activeGrabTracker) {
          activeGrabTracker.alerts.push({ text, classification, timestamp: Date.now() });
          if (typeof activeGrabTracker.onAlert === 'function') {
            activeGrabTracker.onAlert({ text, classification });
          }
        } else if (!automated) {
          if (classification === 'success') {
            if (settings.soundEnabled) RDSAudio.playSuccess(settings.soundVolume);
            notifyExtension('Advising Saved Successfully', text);
          } else if (classification === 'failure') {
            if (settings.soundEnabled) RDSAudio.playFail(settings.soundVolume);
          }
        }
      }

      if (type === 'SAVE_TRIGGERED') {
        if (activeGrabTracker) {
          activeGrabTracker.saveTriggered = { success, error };
          if (typeof activeGrabTracker.onSaveTriggered === 'function') {
            activeGrabTracker.onSaveTriggered({ success, error });
          }
        }
        if (success) {
          addLogEntry('ALERT', 'saveadvising(0) dispatched, verifying #advSlip...');
        } else {
          addLogEntry('ERROR', error || 'Save execution failed');
        }
      }
    });
  }

  function setBridgeAutomation(active) {
    window.postMessage({
      source: 'RDS_CONTENT_SCRIPT',
      action: 'SET_AUTOMATION',
      payload: { active: Boolean(active) },
      requestId: Date.now()
    }, '*');
  }

  function checkBridgeConnection() {
    window.postMessage({
      source: 'RDS_CONTENT_SCRIPT',
      action: 'PING',
      requestId: Date.now()
    }, '*');
  }

  function triggerSaveAdvising(context = '') {
    window.postMessage({
      source: 'RDS_CONTENT_SCRIPT',
      action: 'EXEC_SAVE',
      payload: { context },
      requestId: Date.now()
    }, '*');
  }

  function triggerExecOnclick(code) {
    window.postMessage({
      source: 'RDS_CONTENT_SCRIPT',
      action: 'EXEC_ONCLICK',
      payload: { code },
      requestId: Date.now()
    }, '*');
  }

  // --------------------------------------------------------------------------
  // 5. Advising Window Detection & DOM Inspection
  // --------------------------------------------------------------------------

  function isAdvisingOpen(docContext = document) {
    const root = docContext || document;
    // 1. Check for "Your Advising Time is over" banner or similar
    const banners = Array.from(root.querySelectorAll('*')).filter(el => {
      return el.children.length === 0 && /advising time is over/i.test(el.textContent || '');
    });
    if (banners.length > 0) return false;

    // 2. Check for presence of course tables
    const advSlip = root.getElementById('advSlip');
    const courseList = root.getElementById('courseList');
    return Boolean(advSlip || courseList);
  }

  function checkAdvisingWindowStatus(docContext = document) {
    const badge = document.getElementById('rds-slot-badge');
    if (!badge) return;

    if (isAdvisingOpen(docContext)) {
      badge.textContent = 'Window Open';
      badge.style.background = 'rgba(16, 185, 129, 0.15)';
      badge.style.color = '#34d399';
      badge.style.borderColor = 'rgba(16, 185, 129, 0.3)';
    } else {
      badge.textContent = 'Window Closed / Waiting';
      badge.style.background = 'rgba(244, 63, 94, 0.15)';
      badge.style.color = '#fb7185';
      badge.style.borderColor = 'rgba(244, 63, 94, 0.3)';
    }
  }

  /**
   * Get all section codes present in the given document context from reliable table cell text.
   */
  function getAvailableSectionsOnPage(docContext = document) {
    const root = docContext || document;
    const sections = new Set();

    // 1. Prefer first cell of course rows (tr[id^='clist'] td) to avoid brittle clist ID regexes
    const clistRows = root.querySelectorAll("tr[id^='clist'], [id^='clist']");
    clistRows.forEach(r => {
      const firstCell = r.querySelector('td');
      const cellText = (firstCell ? firstCell.textContent : r.textContent || '').trim();
      const match = cellText.match(/\b([A-Za-z]{2,5}\d{3}[A-Za-z0-9]*\.\d+)\b/);
      if (match) {
        sections.add(RDSParser.cleanCode(match[1]));
      }
    });

    // 2. Also scan #courseList / td cells for exact section labels
    const cells = root.querySelectorAll('#courseList td, td');
    cells.forEach(c => {
      const text = (c.textContent || '').trim();
      if (/^[A-Za-z]{2,5}\d{3}[A-Za-z0-9]*\.\d+$/.test(text)) {
        sections.add(RDSParser.cleanCode(text));
      }
    });

    return Array.from(sections);
  }

  /**
   * Get list of currently advised course sections and their time slots from #advSlip.
   */
  function getAdvisedList(docContext = document) {
    const root = docContext || document;
    const advised = {
      sections: new Set(),
      courses: new Set(),
      items: [], // Array of { fullCode, course, baseCourse, timeText }
      timeSlots: []
    };

    const slip = root.getElementById('advSlip');
    if (!slip) return advised;

    const rows = slip.querySelectorAll('tr');
    rows.forEach(r => {
      const tds = r.querySelectorAll('td');
      if (tds.length >= 2) {
        const text = r.textContent || '';
        // Match course code pattern e.g. CSE215.3, CSE499A.13, CSE215L.3
        const m = text.match(/([A-Za-z]{2,5}\d{3}[A-Za-z0-9]*\.\d+)/);
        if (m) {
          const fullCode = RDSParser.cleanCode(m[1]);
          const course = RDSParser.getCourseOnly(fullCode);
          const baseCourse = RDSParser.getBaseCourse(fullCode);
          let timeText = '';
          if (tds.length >= 3) {
            timeText = (tds[2].innerText || tds[2].textContent || '').trim();
            if (timeText) advised.timeSlots.push(timeText);
          }
          advised.sections.add(fullCode);
          advised.courses.add(course);
          advised.items.push({
            fullCode,
            course,
            baseCourse,
            timeText
          });
        }
      }
    });

    return advised;
  }

  /**
   * Checks if candidateSection clashes with already advised courses across all time slots,
   * ignoring any courses being swapped (e.g. same course or same lab family).
   */
  function checkScheduleConflict(candidateSection, candidateTimeText, advised, ignoreCourses = []) {
    if (!candidateTimeText) return { hasConflict: false };
    const targetSlots = RDSParser.parseTimeSlots(candidateTimeText);
    if (!targetSlots.length) return { hasConflict: false };

    const targetCourse = RDSParser.getCourseOnly(candidateSection);
    const targetBase = RDSParser.getBaseCourse(candidateSection);

    for (const item of advised.items) {
      // 1. Never clash with exact same section
      if (item.fullCode === candidateSection) continue;

      // 2. Swapping: If item has the same course or base course (e.g. swapping CSE332.23 for CSE332.2),
      // or is in ignoreCourses, we do NOT treat it as a clash because selecting the new section
      // automatically replaces the old section without dropping!
      if (item.course === targetCourse || item.baseCourse === targetBase || ignoreCourses.includes(item.course) || ignoreCourses.includes(item.baseCourse)) {
        continue;
      }

      // 3. Check time overlap across all slots against remaining advised courses
      if (item.timeText && RDSParser.hasTimeConflict(targetSlots, item.timeText)) {
        return {
          hasConflict: true,
          conflictingWith: item.fullCode,
          conflictingSlot: item.timeText
        };
      }
    }

    return { hasConflict: false };
  }

  /**
   * Checks if candidateSection (or paired co-requisite) shares a final-exam day with already advised courses.
   * Labs are exempt inside RDSFinals.haveSameDayFinals and never trigger a warning or block.
   */
  function checkFinalsConflicts(candidateSection, candidateTimeText, advised, ignoreCourses = []) {
    if (typeof RDSFinals === 'undefined' || !advised || !Array.isArray(advised.items)) {
      return { hasConflict: false, conflictingWith: null, conflicts: [] };
    }
    return RDSFinals.findFinalsConflicts(candidateSection, candidateTimeText, advised.items, ignoreCourses);
  }

  /**
   * Fast inspection of a specific section row (supports live document and background server sync document).
   */
  function getSectionRowData(sectionCode, docContext = document) {
    const normCode = sectionCode.replace('.', '').toUpperCase();
    const rowId = 'clist' + normCode;
    const row = docContext.getElementById(rowId);
    if (!row) return null;

    const tds = row.getElementsByTagName('td');
    if (tds.length < 2) return null;

    const seatText = (tds[1].innerText || tds[1].textContent || '').trim();
    const onclickAttr = tds[0].getAttribute('onclick') || '';
    const timeText = (tds.length >= 3 ? (tds[2].innerText || tds[2].textContent || '') : '').trim();

    // Get live on-screen element for interaction and highlighting
    const liveRow = docContext === document ? row : document.getElementById(rowId);
    if (liveRow && docContext !== document) {
      const liveTds = liveRow.getElementsByTagName('td');
      if (liveTds.length >= 2 && liveTds[1].textContent !== seatText) {
        liveTds[1].textContent = seatText;
      }
    }

    return {
      row: liveRow || row,
      tds: liveRow ? liveRow.getElementsByTagName('td') : tds,
      seatText: seatText,
      onclick: onclickAttr,
      timeText: timeText
    };
  }

  // --------------------------------------------------------------------------
  // 6. Monitoring & Seat Grabbing Engine
  // --------------------------------------------------------------------------

  function refreshParsedGroups() {
    const input = document.getElementById('rds-targets-input');
    const raw = input ? input.value : (activeProfile?.sections || '');
    parsedGroups = RDSParser.parseSectionGroups(raw);
    renderTargetChips();
  }

  function releaseMonitorLock() {
    if (lockReleaseFn) {
      try {
        lockReleaseFn();
      } catch (_) {}
      lockReleaseFn = null;
    }
  }

  function acquireMonitorLock() {
    if (!navigator.locks || typeof navigator.locks.request !== 'function') {
      return Promise.resolve(true);
    }
    if (lockReleaseFn) {
      return Promise.resolve(true);
    }

    return new Promise((resolveAcquire) => {
      navigator.locks.request('rds_assistant_monitor_leader', { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolveAcquire(false);
          return Promise.resolve();
        }
        return new Promise((resolveHold) => {
          lockReleaseFn = resolveHold;
          resolveAcquire(true);
        });
      }).catch((err) => {
        console.warn('[RDS Assistant] Lock acquisition warning:', err);
        resolveAcquire(true);
      });
    });
  }

  async function startMonitoring(isResume = false) {
    if (isMonitoring) return true;
    refreshParsedGroups();

    if (parsedGroups.length === 0) {
      if (!isResume) {
        alert('Please enter at least one target section or course.');
      }
      return false;
    }

    // Acquire exclusive cross-tab leader lock so only one RDS tab monitors at a time
    const gotLock = await acquireMonitorLock();
    if (!gotLock) {
      updateHUDStatus('Standby', 'Paused: Another tab is monitoring', 'paused');
      showHudNotice('danger', '🔒 Another RDS tab holds the active monitor lock. Only one tab runs at a time.');
      addLogEntry('ALERT', 'Monitoring skipped: another RDS tab is already monitoring.');
      return false;
    }

    hideHudNotice();
    backoffFailures = 0;
    isMonitoring = true;
    setBridgeAutomation(true);
    await RDSStorage.setMonitoringState({ isRunning: true, userStopped: false });
    updateHUDStatus('Running', 'Monitoring sections...', 'running');

    const btnStart = document.getElementById('rds-btn-start-monitor');
    if (btnStart) {
      btnStart.textContent = '⏹ Stop Monitoring';
      btnStart.className = 'rds-hud-btn rds-hud-btn-stop';
    }

    if (!isResume) {
      addLogEntry('START', `Monitoring started for ${parsedGroups.length} group(s)`);
    }

    // Activate Web Audio anti-throttling keep-alive and check browser autoplay state
    if (settings.backgroundKeepAlive) {
      RDSAudio.startKeepAlive();
    }
    syncAudioPrompt();

    chrome.runtime.sendMessage({ action: 'UPDATE_BADGE', text: 'RUN', color: '#10b981' });

    runMonitorLoop();
    return true;
  }

  async function stopMonitoring(options = {}) {
    const markUserStopped = options.userStopped !== false;
    isMonitoring = false;
    backoffFailures = 0;
    setBridgeAutomation(false);
    releaseMonitorLock();

    await RDSStorage.setMonitoringState({
      isRunning: false,
      userStopped: markUserStopped
    });

    if (monitorTimer) {
      clearTimeout(monitorTimer);
      monitorTimer = null;
    }
    if (refreshCountdownTimer) {
      clearInterval(refreshCountdownTimer);
      refreshCountdownTimer = null;
    }

    // Stop Web Audio keep-alive
    RDSAudio.stopKeepAlive();

    updateHUDStatus('Idle', options.reason || 'Monitoring stopped', 'paused');

    const btnStart = document.getElementById('rds-btn-start-monitor');
    if (btnStart) {
      btnStart.textContent = '▶ Start Monitoring';
      btnStart.className = 'rds-hud-btn rds-hud-btn-start';
    }

    // Reset slot badge if countdown was in progress
    const badge = document.getElementById('rds-slot-badge');
    if (badge && badge.textContent.includes('Reload in')) {
      badge.textContent = isAdvisingOpen() ? 'Window Open' : 'Window Closed (Stopped)';
      badge.style.background = 'rgba(100, 116, 139, 0.15)';
      badge.style.color = '#94a3b8';
      badge.style.borderColor = 'rgba(100, 116, 139, 0.3)';
    }

    addLogEntry('STOP', options.reason || 'Monitoring stopped');
    chrome.runtime.sendMessage({ action: 'UPDATE_BADGE', text: '', color: '' });
  }

  async function runMonitorLoop() {
    if (!isMonitoring) return;

    checkAdvisingWindowStatus();

    // 1. Check if advising window is open
    if (!isAdvisingOpen()) {
      updateHUDStatus('Waiting', 'Advising window is CLOSED', 'paused');
      if (settings.autoRefreshOnClosed && isMonitoring) {
        startClosedCountdown();
        return;
      }
      if (isMonitoring) {
        scheduleNextCheck(15000);
      }
      return;
    }

    try {
      // Background Server Sync: fetch fresh HTML without reloading tab (if not hard reload mode)
      let docContext = document;
      if (settings.reloadMode !== 'hard') {
        const fetchStart = performance.now();
        try {
          const res = await fetch(window.location.href, { cache: 'no-store' });
          if (!isMonitoring) return;
          const elapsed = performance.now() - fetchStart;

          if (res.status === 429 || res.status >= 500 || !res.ok) {
            backoffFailures = Math.min(backoffFailures + 1, 6);
            addLogEntry('ERROR', `Server returned HTTP ${res.status}; backing off (#${backoffFailures})`);
          } else {
            const htmlText = await res.text();
            if (!isMonitoring) return;
            const parser = new DOMParser();
            const parsedDoc = parser.parseFromString(htmlText, 'text/html');

            if (isSessionExpiredResponse(res, htmlText, parsedDoc)) {
              await handleSessionExpired('Background Sync');
              return;
            }

            docContext = parsedDoc;

            if (elapsed > SLOW_RESPONSE_MS) {
              backoffFailures = Math.min(backoffFailures + 1, 6);
              addLogEntry('ALERT', `Slow server response (${Math.round(elapsed)}ms); backing off (#${backoffFailures})`);
            } else {
              backoffFailures = 0;
            }
          }
        } catch (syncErr) {
          if (!isMonitoring) return;
          backoffFailures = Math.min(backoffFailures + 1, 6);
          console.warn('[RDS Assistant] Server background sync error:', syncErr);
          addLogEntry('ERROR', `Network sync failed (${syncErr.message}); backing off (#${backoffFailures})`);
        }
      }

      if (!isMonitoring) return;

      checkAdvisingWindowStatus(docContext);
      if (!isAdvisingOpen(docContext)) {
        updateHUDStatus('Waiting', 'Advising window is CLOSED', 'paused');
        if (settings.autoRefreshOnClosed && isMonitoring) {
          startClosedCountdown();
          return;
        }
        scheduleNextCheck(15000);
        return;
      }

      const available = getAvailableSectionsOnPage(docContext);
      let advised = getAdvisedList(docContext);
      const expandedGroups = RDSParser.expandAllGroups(parsedGroups, available);

      let anyChange = false;

      for (let gIndex = 0; gIndex < expandedGroups.length; gIndex++) {
        if (!isMonitoring) break;
        const group = expandedGroups[gIndex];
        const sections = group.expanded;

        if (group.notFoundOnPage || sections.length === 0) {
          updateGroupCardNotFound(gIndex);
          continue;
        }

        // Derive currently held section directly from #advSlip every cycle (prevents priority downgrade across reloads)
        const { heldSection, heldIndex } = RDSParser.getHeldSectionForGroup(sections, advised.sections);
        group.saved = heldSection;

        // If any section is held and upgrades are disabled (or non-priority single/course group is already satisfied, or top priority held)
        if (heldIndex !== -1 && (!settings.autoUpgrade || group.type !== 'priority' || heldIndex === 0)) {
          const heldData = getSectionRowData(heldSection, docContext);
          const heldSeatInfo = heldData
            ? RDSParser.parseSeats(heldData.seatText)
            : { text: 'Enrolled', isOpen: false, valid: true };
          updateGroupCard(gIndex, heldSection, heldSeatInfo, true, heldSection);
          continue;
        }

        let foundAnyRow = false;

        for (let sIndex = 0; sIndex < sections.length; sIndex++) {
          if (!isMonitoring) break;
          const section = sections[sIndex];

          // Never downgrade: once we reach or pass the currently held priority index, stop searching lower-priority sections
          if (heldIndex !== -1 && sIndex >= heldIndex) {
            const heldData = getSectionRowData(heldSection, docContext);
            const heldSeatInfo = heldData
              ? RDSParser.parseSeats(heldData.seatText)
              : { text: 'Enrolled', isOpen: false, valid: true };
            updateGroupCard(gIndex, heldSection, heldSeatInfo, true, heldSection);
            break;
          }

          const data = getSectionRowData(section, docContext);
          if (!data) continue;
          foundAnyRow = true;

          const seatInfo = RDSParser.parseSeats(data.seatText);
          if (!seatInfo.valid && data.seatText && lastUnparseableLog[section] !== data.seatText) {
            lastUnparseableLog[section] = data.seatText;
            addLogEntry('ALERT', `Unrecognized seat text in ${section}: "${data.seatText}"`);
          }

          // If holding a backup section in a priority chain, keep chip informative without losing held status
          if (!heldSection) {
            updateGroupCard(gIndex, section, seatInfo, false, null);
          } else if (seatInfo.isOpen) {
            updateGroupCard(gIndex, section, seatInfo, false, heldSection);
          }

          // Check if primary seat is available
          if (!seatInfo.isOpen) {
            continue;
          }

          // Theory + Lab Co-requisite Pairing:
          let pairedSection = null;
          let pairedData = null;
          let pairedSeatInfo = null;

          if (settings.autoPairLabs) {
            const isLab = RDSParser.isLabCourse(section);
            const counterpart = isLab ? RDSParser.getTheoryCourse(section) : RDSParser.getLabCourse(section);
            if (available.includes(counterpart)) {
              pairedSection = counterpart;
              pairedData = getSectionRowData(pairedSection, docContext);
              if (pairedData) {
                pairedSeatInfo = RDSParser.parseSeats(pairedData.seatText);
              }
            }
          }

          if (pairedSection) {
            if (!pairedData || !pairedSeatInfo || !pairedSeatInfo.isOpen) {
              const pairedStatus = pairedSeatInfo ? pairedSeatInfo.text : 'Unavailable';
              console.log(`[RDS Assistant] ${section} is open (${seatInfo.text}) but paired co-requisite ${pairedSection} is FULL (${pairedStatus}). Skipping.`);
              continue;
            }
          }

          // Schedule Conflict Evaluation (ignores sections of the same course/family being swapped)
          const ignoreCourses = [
            RDSParser.getCourseOnly(section),
            RDSParser.getBaseCourse(section)
          ];
          if (pairedSection) {
            ignoreCourses.push(RDSParser.getCourseOnly(pairedSection));
            ignoreCourses.push(RDSParser.getBaseCourse(pairedSection));
          }

          const primaryClash = checkScheduleConflict(section, data.timeText, advised, ignoreCourses);
          if (primaryClash.hasConflict) {
            addLogEntry('CLASH', `${section} clashes with ${primaryClash.conflictingWith} (${primaryClash.conflictingSlot})`);
            if (settings.soundEnabled) RDSAudio.playFail(settings.soundVolume);
            continue;
          }

          if (pairedSection && pairedData) {
            const pairedClash = checkScheduleConflict(pairedSection, pairedData.timeText, advised, ignoreCourses);
            if (pairedClash.hasConflict) {
              addLogEntry('CLASH', `Paired ${pairedSection} clashes with ${pairedClash.conflictingWith} (${pairedClash.conflictingSlot})`);
              if (settings.soundEnabled) RDSAudio.playFail(settings.soundVolume);
              continue;
            }

            if (data.timeText && pairedData.timeText && RDSParser.hasTimeConflict(data.timeText, pairedData.timeText)) {
              addLogEntry('CLASH', `${section} clashes with its own paired lab ${pairedSection}`);
              continue;
            }
          }

          // Final Exam Day Check (labs are exempt inside RDSFinals.haveSameDayFinals)
          const finalsEntries = [{ code: section, data }];
          if (pairedSection && pairedData) {
            finalsEntries.push({ code: pairedSection, data: pairedData });
          }
          let finalsBlocked = false;
          for (const fEntry of finalsEntries) {
            const finalsCheck = checkFinalsConflicts(fEntry.code, fEntry.data.timeText, advised, ignoreCourses);
            if (finalsCheck.hasConflict) {
              for (const clash of finalsCheck.conflicts) {
                const msg = `${fEntry.code} and ${clash.conflictingWith} share a final-exam day`;
                if (settings.blockSameDayFinals) {
                  const blockKey = `${fEntry.code}__${clash.conflictingWith}`;
                  if (lastFinalsBlockLog[blockKey] !== msg) {
                    lastFinalsBlockLog[blockKey] = msg;
                    addLogEntry('FINALS', `${msg} (blocked by settings)`);
                    if (settings.soundEnabled) RDSAudio.playFail(settings.soundVolume);
                  }
                  finalsBlocked = true;
                } else {
                  addLogEntry('FINALS', msg);
                }
              }
            }
          }
          if (finalsBlocked) {
            continue;
          }

          if (!isMonitoring) break;

          // All checks passed! Attempt grab and verify in #advSlip
          const isUpgrade = Boolean(heldSection);
          const actionName = isUpgrade ? 'UPGRADE' : 'GRAB';
          const targetDisplay = pairedSection ? `${section} + ${pairedSection}` : section;

          console.log(`[RDS Assistant] Attempting ${actionName}: ${targetDisplay}`);
          if (settings.soundEnabled) RDSAudio.playAlert(settings.soundVolume);

          updateHUDStatus('Grabbing', `${actionName}: Grabbing ${targetDisplay}...`, 'grabbing');
          const grabResult = await grabSeatAndSave(section, data, isUpgrade, pairedSection, pairedData);

          if (grabResult.sessionExpired) {
            await handleSessionExpired('Save Verification');
            return;
          }

          if (grabResult.success) {
            group.saved = section;
            anyChange = true;
            // Refresh advised list immediately for subsequent groups in the same cycle
            if (grabResult.advised) {
              advised = grabResult.advised;
            } else {
              advised = getAdvisedList(grabResult.verifiedDoc || docContext);
            }
            updateGroupCard(gIndex, section, seatInfo, true, section);
            addLogEntry(isUpgrade ? 'UPGRADE' : 'SAVED', `${targetDisplay} (${seatInfo.text}) verified in #advSlip!`);
            if (settings.soundEnabled) RDSAudio.playSuccess(settings.soundVolume);
            notifyExtension(`Course ${actionName}`, `Verified & secured ${targetDisplay}!`);
            break;
          } else {
            addLogEntry('ERROR', `Save failed for ${targetDisplay}: ${grabResult.reason}`);
            if (settings.soundEnabled) RDSAudio.playFail(settings.soundVolume);
            // Keep chasing target (or allow lower-priority fallback in same cycle)
          }
        }

        if (!foundAnyRow && heldIndex === -1) {
          updateGroupCardNotFound(gIndex);
        } else if (heldIndex !== -1 && sections.indexOf(heldSection) >= 0) {
          // Ensure held backup section remains clearly indicated if higher-priority sections were full
          const heldData = getSectionRowData(heldSection, docContext);
          if (heldData) {
            updateGroupCard(gIndex, heldSection, RDSParser.parseSeats(heldData.seatText), true, heldSection);
          }
        }
      }

      if (anyChange) {
        updateHUDStatus('Running', 'Monitoring sections...', 'running');
      }

    } catch (err) {
      backoffFailures = Math.min(backoffFailures + 1, 6);
      console.error('[RDS Assistant] Error in monitor cycle:', err);
      addLogEntry('ERROR', err.message);
    }

    if (!isMonitoring) return;

    syncAudioPrompt();

    // Schedule next iteration with 1s floor, backoff, and jitter
    const delay = RDSStorage.calculatePollDelayMs(settings.interval, settings.jitter, backoffFailures);
    const delaySec = (delay / 1000).toFixed(1);

    if (backoffFailures > 0) {
      updateHUDStatus('Backoff', `Backoff #${backoffFailures} — retry in ${delaySec}s`, 'grabbing');
    } else if (settings.reloadMode === 'hard') {
      updateHUDStatus('Running', `Reloading page in ${delaySec}s...`, 'running');
    } else {
      updateHUDStatus('Running', 'Monitoring sections...', 'running');
    }

    if (settings.reloadMode === 'hard') {
      monitorTimer = setTimeout(() => {
        if (isMonitoring) window.location.reload();
      }, delay);
    } else {
      scheduleNextCheck(delay);
    }
  }

  function scheduleNextCheck(delayMs) {
    if (!isMonitoring) return;
    monitorTimer = setTimeout(() => {
      runMonitorLoop();
    }, delayMs);
  }

  function startClosedCountdown() {
    if (!isMonitoring) return;
    let remaining = settings.refreshDelayOnClosed || 30;
    const badge = document.getElementById('rds-slot-badge');

    if (refreshCountdownTimer) clearInterval(refreshCountdownTimer);
    refreshCountdownTimer = setInterval(() => {
      if (!isMonitoring) {
        clearInterval(refreshCountdownTimer);
        refreshCountdownTimer = null;
        return;
      }
      remaining--;
      if (badge) badge.textContent = `Window Closed (Reload in ${remaining}s)`;
      if (remaining <= 0) {
        clearInterval(refreshCountdownTimer);
        refreshCountdownTimer = null;
        if (isMonitoring) {
          window.location.reload();
        }
      }
    }, 1000);
  }

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Executes course addition and save, detects failure alerts early, and verifies
   * the section actually appears in #advSlip on a fresh server fetch (with bounded retry).
   */
  async function grabSeatAndSave(section, data, isUpgrade, pairedSection = null, pairedData = null) {
    const normPrimary = RDSParser.cleanCode(section);
    const normPaired = pairedSection ? RDSParser.cleanCode(pairedSection) : null;

    let failureAlert = null;
    let successAlert = null;
    let saveAttemptedCount = 0;

    activeGrabTracker = {
      alerts: [],
      saveTriggered: null,
      onAlert: ({ text, classification }) => {
        if (classification === 'failure' && !failureAlert) {
          failureAlert = text;
        } else if (classification === 'success' && !successAlert) {
          successAlert = text;
        }
      },
      onSaveTriggered: null
    };

    try {
      // 1. Highlight & click primary section
      if (data && data.row) data.row.classList.add('rds-assistant-highlight-open');
      if (data && data.onclick) {
        triggerExecOnclick(data.onclick);
      } else if (data && data.tds && data.tds[0]) {
        data.tds[0].click();
      }

      // 2. If paired co-requisite exists, wait 180ms and click paired section unless primary failed
      if (pairedSection && pairedData) {
        await sleepMs(180);
        if (!isMonitoring) return { success: false, reason: 'Monitoring stopped' };
        if (failureAlert) return { success: false, reason: failureAlert };

        if (pairedData.row) pairedData.row.classList.add('rds-assistant-highlight-open');
        if (pairedData.onclick) {
          triggerExecOnclick(pairedData.onclick);
        } else if (pairedData.tds && pairedData.tds[0]) {
          pairedData.tds[0].click();
        }
      }

      // 3. Clear modals after brief settle window
      await sleepMs(300);
      if (!isMonitoring) return { success: false, reason: 'Monitoring stopped' };

      const overlays = document.querySelectorAll('div.boxy-modal-blackout, .modal-backdrop, div.modal-wrapper');
      overlays.forEach(o => o.remove());

      if (failureAlert) {
        return { success: false, reason: failureAlert };
      }

      // 4. If auto-save is off, check live #advSlip
      if (!settings.autoSave) {
        const liveAdvised = getAdvisedList(document);
        const hasBoth = liveAdvised.sections.has(normPrimary) && (!normPaired || liveAdvised.sections.has(normPaired));
        return hasBoth
          ? { success: true, verifiedDoc: document, advised: liveAdvised }
          : { success: false, reason: 'Section not found in live #advSlip (auto-save off)' };
      }

      // 5. Trigger saveadvising(0) with bounded retry (at most 1 retry if bridge dispatch failed or no confirmation yet)
      for (let saveTry = 0; saveTry < 2; saveTry++) {
        saveAttemptedCount++;
        const contextMsg = pairedSection
          ? `Auto-saved pair: ${section} + ${pairedSection}`
          : `Auto-saved: ${section}`;

        activeGrabTracker.saveTriggered = null;
        triggerSaveAdvising(contextMsg);

        // Wait up to 900ms, exiting early on failure or success alert
        for (let step = 0; step < 9; step++) {
          await sleepMs(100);
          if (!isMonitoring) return { success: false, reason: 'Monitoring stopped' };
          if (failureAlert) return { success: false, reason: failureAlert };
          if (successAlert) break;
          if (activeGrabTracker.saveTriggered && activeGrabTracker.saveTriggered.success === false) {
            break;
          }
        }

        if (failureAlert) {
          return { success: false, reason: failureAlert };
        }

        // If SAVE_TRIGGERED failed without a blocking alert, allow bounded retry once
        if (activeGrabTracker.saveTriggered && activeGrabTracker.saveTriggered.success === false && saveTry === 0) {
          await sleepMs(200);
          continue;
        }

        // Verify against fresh server HTML (#advSlip)
        for (let verifyTry = 0; verifyTry < 2; verifyTry++) {
          try {
            const res = await fetch(window.location.href, { cache: 'no-store' });
            if (!isMonitoring) return { success: false, reason: 'Monitoring stopped' };
            if (res.ok) {
              const htmlText = await res.text();
              const parser = new DOMParser();
              const verifyDoc = parser.parseFromString(htmlText, 'text/html');

              if (isSessionExpiredResponse(res, htmlText, verifyDoc)) {
                return { success: false, sessionExpired: true, reason: 'Session expired' };
              }

              const verifyAdvised = getAdvisedList(verifyDoc);
              const hasPrimary = verifyAdvised.sections.has(normPrimary);
              const hasPaired = !normPaired || verifyAdvised.sections.has(normPaired);

              if (hasPrimary && hasPaired) {
                return { success: true, verifiedDoc: verifyDoc, advised: verifyAdvised };
              }
            }
          } catch (verifyErr) {
            console.warn(`[RDS Assistant] Save verification fetch notice (#${verifyTry + 1}):`, verifyErr);
          }

          if (failureAlert) {
            return { success: false, reason: failureAlert };
          }
          if (verifyTry === 0) {
            await sleepMs(400);
          }
        }

        // If server verification didn't show it and we didn't get a failure alert yet, break unless bridge failed
        break;
      }

      return {
        success: false,
        reason: failureAlert || `Not confirmed in #advSlip after ${saveAttemptedCount} save attempt(s)`
      };
    } finally {
      activeGrabTracker = null;
    }
  }

  // --------------------------------------------------------------------------
  // 7. HUD Rendering & State Synchronization
  // --------------------------------------------------------------------------

  function updateHUDStatus(state, text, dotClass = '') {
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

    if (!parsedGroups || parsedGroups.length === 0) {
      container.innerHTML = '<div style="font-size: 11px; color: #64748b; padding: 4px;">No target sections configured.</div>';
      if (countEl) countEl.textContent = '0 targets';
      return;
    }

    let totalTargets = 0;
    container.innerHTML = '';

    parsedGroups.forEach((group, gIdx) => {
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
    const needsAudio = settings.soundEnabled || settings.backgroundKeepAlive;
    const suspended = isMonitoring && needsAudio && RDSAudio.isSuspended();
    prompt.classList.toggle('visible', suspended);
  }

  function updateGroupCard(gIdx, section, seatInfo, isSaved, heldSection = null) {
    const pill = document.getElementById(`rds-seat-pill-${gIdx}`);
    if (!pill) return;

    if (isSaved) {
      pill.className = 'rds-hud-seat-pill saved';
      const label = heldSection && parsedGroups[gIdx]?.type === 'priority' ? `${heldSection} ` : '';
      pill.textContent = `SAVED ${label}(${seatInfo.text})`.trim();
    } else if (seatInfo.isOpen) {
      pill.className = 'rds-hud-seat-pill open';
      pill.textContent = `OPEN (${seatInfo.available} left)`;
    } else {
      pill.className = 'rds-hud-seat-pill full';
      pill.textContent = `FULL (${seatInfo.text})`;
    }
  }

  function updateGroupCardNotFound(gIdx) {
    const pill = document.getElementById(`rds-seat-pill-${gIdx}`);
    if (!pill) return;
    pill.className = 'rds-hud-seat-pill notfound';
    pill.textContent = 'Not found on page';
  }

  function updateTargetCard(section, seatInfo, isSaved) {
    const normSection = RDSParser.cleanCode(section);
    parsedGroups.forEach((g, idx) => {
      if (RDSParser.groupMatchesSection(g, normSection)) {
        updateGroupCard(idx, normSection, seatInfo, isSaved);
      }
    });
  }

  async function addLogEntry(action, details) {
    const entry = await RDSStorage.addLog(null, action, details);
    currentLogs.unshift(entry);
    renderLogs();
  }

  function renderLogs() {
    const box = document.getElementById('rds-log-box');
    if (!box) return;

    if (currentLogs.length === 0) {
      box.innerHTML = '<div style="color: #64748b; font-size: 10.5px;">No logs recorded yet.</div>';
      return;
    }

    box.innerHTML = currentLogs.slice(0, 50).map(l => `
      <div class="rds-hud-log-entry">
        <span class="rds-hud-log-time">${l.timestamp}</span>
        <span class="rds-hud-log-action ${l.action}">${l.action}:</span>
        <span>${escapeHTML(l.details)}</span>
      </div>
    `).join('');
  }

  function notifyExtension(title, message) {
    if (settings.desktopNotifications) {
      chrome.runtime.sendMessage({
        action: 'SHOW_NOTIFICATION',
        title,
        message
      });
    }
  }

  function escapeHTML(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function handleRuntimeMessage(request, sender, sendResponse) {
    if (request.action === 'GET_STATUS') {
      sendResponse({
        isMonitoring,
        settings,
        activeProfile,
        windowOpen: isAdvisingOpen()
      });
    } else if (request.action === 'TOGGLE_MONITOR') {
      if (isMonitoring) {
        stopMonitoring().then(() => sendResponse({ isMonitoring: false }));
      } else {
        startMonitoring().then((started) => sendResponse({ isMonitoring: Boolean(started) }));
      }
      return true;
    }
    return true;
  }

  // Run on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

