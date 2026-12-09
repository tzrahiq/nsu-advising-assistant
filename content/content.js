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
  let currentPageType = 'other';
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
  const lastNotifyOnlyAlert = {};
  const knownLabBaseCourses = new Set();
  const knownTheoryBaseCourses = new Set();

  const SESSION_REDIRECT_KEY = 'rds_assistant_redirected_advising';
  const SLOW_RESPONSE_MS = 4000;

  function isElementVisible(el) {
    if (!el) return false;
    if (el.tagName === 'INPUT' && String(el.type).toLowerCase() === 'hidden') return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    return true;
  }

  function getVisibleField(selector) {
    return Array.from(document.querySelectorAll(selector)).find(isElementVisible) || null;
  }

  function getAdvisingTargetUrl() {
    const link = document.querySelector("a[href*='/students/advising' i]");
    if (link && link.href) {
      try {
        const parsed = new URL(link.href, window.location.origin);
        if (parsed.origin === window.location.origin && parsed.pathname.toLowerCase().includes('/advising')) {
          return parsed.href;
        }
      } catch (_) {}
    }
    return `${window.location.origin}/students/advising`;
  }

  // --------------------------------------------------------------------------
  // 1. Initialization & Router
  // --------------------------------------------------------------------------

  async function init() {
    try {
      settings = await RDSStorage.getSettings();
      activeProfile = await RDSStorage.getActiveProfile();
      currentLogs = await RDSStorage.getLogs();
    } catch (err) {
      console.error('[RDS Assistant] Storage load warning:', err);
      settings = settings && Object.keys(settings).length ? settings : {
        interval: 2.0,
        jitter: true,
        soundEnabled: true,
        soundVolume: 0.75,
        autoGrab: true,
        autoSave: true,
        autoUpgrade: true,
        autoRefreshOnClosed: true,
        refreshDelayOnClosed: 30,
        desktopNotifications: true,
        autoFillLogin: true,
        reloadMode: 'background',
        autoStartOnAdvising: false,
        autoRedirectToAdvising: true,
        autoSubmitCaptcha: true,
        sessionHeartbeat: true,
        autoPairLabs: true,
        blockSameDayFinals: false,
        backgroundKeepAlive: true
      };
      currentLogs = Array.isArray(currentLogs) ? currentLogs : [];
    }

    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const userField = getVisibleField("#UserName, input[name='UserName'], input[name='username']");
    const passField = getVisibleField("#password, #Password, input[type='password'], input[name='Password'], input[name='password']");
    const turnstileElem = document.querySelector('.cf-turnstile, [data-sitekey], [name="cf-turnstile-response"], input[name="captcha"]');
    const hasLogout = Boolean(document.querySelector("a[href*='logout' i], form[action*='logout' i], a[href*='signout' i], a[href*='logoff' i]"));
    const hasAdvisingDom = Boolean(document.getElementById('advSlip') || document.getElementById('courseList'));
    const isCloudflareChallenge = !hasAdvisingDom && !hasLogout && !userField && !passField && Boolean(
      document.title === 'Just a moment...' ||
      document.getElementById('challenge-form') ||
      document.getElementById('challenge-running')
    );

    const pageInfo = RDSStorage.classifyPortalPage({
      pathname,
      referrer: document.referrer || '',
      hasUserField: Boolean(userField),
      hasPasswordField: Boolean(passField),
      hasTurnstile: Boolean(turnstileElem),
      hasLogout,
      hasAdvisingDom,
      isCloudflareChallenge
    });
    currentPageType = pageInfo.pageType;

    if (pageInfo.shouldResetRedirectFlag) {
      sessionStorage.removeItem(SESSION_REDIRECT_KEY);
    }

    if (pageInfo.pageType === 'challenge') {
      return;
    }

    if (pageInfo.pageType === 'login') {
      setupLoginHelper();
    } else if (pageInfo.shouldRedirectToAdvising && settings.autoRedirectToAdvising && !sessionStorage.getItem(SESSION_REDIRECT_KEY)) {
      sessionStorage.setItem(SESSION_REDIRECT_KEY, '1');
      const targetUrl = getAdvisingTargetUrl();
      console.log('[RDS Assistant] Redirecting to advising window:', targetUrl);
      window.location.href = targetUrl;
      return;
    }

    const isAdvisingPage = pageInfo.pageType === 'advising';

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

  function setNativeInputValue(input, value) {
    if (!input) return;
    const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function findLoginSubmitButton(form, step = 'username') {
    const scope = form || document;
    const selectorGroups = step === 'username'
      ? [
          "button[type='submit'][name='commit'], input[type='submit'][name='commit']",
          "input[value='Next' i], button[value='Next' i], input[value*='Next' i]",
          "button[data-auth-submit], input[type='submit'], button[type='submit']"
        ]
      : [
          "input[value*='Login' i], button[value*='Login' i], input[value*='Sign In' i], button[value*='Sign In' i]",
          "#btnLogin",
          "button[type='submit'][name='commit'], input[type='submit'][name='commit']",
          "button[data-auth-submit], input[type='submit'], button[type='submit']"
        ];

    for (const selector of selectorGroups) {
      const match = Array.from(scope.querySelectorAll(selector)).find((el) => {
        if (el.closest('#rds-login-helper-bar')) return false;
        if (el.disabled) return false;
        return isElementVisible(el);
      });
      if (match) return match;
    }
    return null;
  }

  function submitLoginForm(form, submitBtn) {
    if (submitBtn && !submitBtn.disabled) {
      submitBtn.click();
      return true;
    }
    if (form) {
      if (typeof form.requestSubmit === 'function') {
        form.requestSubmit();
      } else {
        form.submit();
      }
      return true;
    }
    return false;
  }

  function hasLoginErrorBanner() {
    const selectors = [".alert-danger", ".auth-alert--error", ".error-message", ".text-danger", "[role='alert']"];
    return selectors.some((sel) =>
      Array.from(document.querySelectorAll(sel)).some((el) =>
        !el.closest('#rds-login-helper-bar') &&
        isElementVisible(el) &&
        el.textContent &&
        el.textContent.trim().length > 0
      )
    );
  }

  function setupLoginHelper() {
    const userField = getVisibleField("#UserName, input[name='UserName'], input[name='username']");
    const passField = getVisibleField("#password, #Password, input[type='password'], input[name='Password'], input[name='password']");
    const turnstileElem = document.querySelector('.cf-turnstile, [data-sitekey], [name="cf-turnstile-response"], input[name="captcha"]');

    if (!userField && !passField && !turnstileElem) return;

    console.log('[RDS Assistant] Login portal detected');

    const formContainer = (passField && passField.closest('form')) ||
                          (userField && userField.closest('form')) ||
                          document.querySelector('form');
    const mountTarget = formContainer || document.body;

    if (!mountTarget || document.getElementById('rds-login-helper-bar')) return;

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

    // Mount outside <form> when possible so helper buttons are never inside the portal form DOM
    if (formContainer && formContainer.parentNode) {
      formContainer.parentNode.insertBefore(bar, formContainer);
    } else {
      mountTarget.insertBefore(bar, mountTarget.firstChild);
    }

    let step1Submitted = false;
    let cleanupActiveWatchers = null;

    function setLoginStatus(text, color = '#94a3b8') {
      const statusText = document.getElementById('rds-login-status-text');
      if (statusText) {
        statusText.textContent = text;
        statusText.style.color = color;
      }
    }

    document.getElementById('rds-quick-fill-btn').addEventListener('click', () => {
      fillCredentialsAndWatch(true);
    });

    if (settings.autoFillLogin && RDSStorage.shouldAttemptAutoFill(activeProfile, false)) {
      setTimeout(() => {
        fillCredentialsAndWatch(false);
      }, 250);
    } else if (settings.autoFillLogin && activeProfile && activeProfile.studentId === '1234567' && !activeProfile.password) {
      setLoginStatus('Set your Student ID in extension popup', '#fbbf24');
    }

    function watchForDynamicStep2() {
      let handled = false;
      const step2Observer = new MutationObserver(() => {
        if (handled) return;
        const dynamicPass = getVisibleField("#password, #Password, input[type='password'], input[name='Password'], input[name='password']");
        if (dynamicPass) {
          handled = true;
          step2Observer.disconnect();
          setTimeout(() => fillCredentialsAndWatch(false), 150);
        }
      });
      step2Observer.observe(document.body, { childList: true, subtree: true, attributes: true });
      setTimeout(() => step2Observer.disconnect(), 15000);
    }

    function fillCredentialsAndWatch(isManual = false) {
      if (!RDSStorage.shouldAttemptAutoFill(activeProfile, isManual)) {
        setLoginStatus('Set your Student ID in extension popup', '#fbbf24');
        return;
      }

      if (cleanupActiveWatchers) {
        cleanupActiveWatchers();
        cleanupActiveWatchers = null;
      }

      const user = getVisibleField("#UserName, input[name='UserName'], input[name='username']");
      const pass = getVisibleField("#password, #Password, input[type='password'], input[name='Password'], input[name='password']");
      const activeForm = (pass && pass.closest('form')) ||
                         (user && user.closest('form')) ||
                         formContainer ||
                         document.querySelector('form');

      if (user && activeProfile.studentId && (isManual || !user.value.trim())) {
        setNativeInputValue(user, String(activeProfile.studentId).trim());
      }

      if (pass && activeProfile.password && (isManual || !pass.value)) {
        setNativeInputValue(pass, activeProfile.password);
      }

      // Step 1: Username-only step (unless a Turnstile/CAPTCHA widget also shares Step 1)
      if (user && !pass) {
        const step1Challenge = document.querySelector('.cf-turnstile, [data-sitekey], [name="cf-turnstile-response"], input[name="captcha"]');
        if (step1Challenge) {
          watchTurnstileAndCaptcha(activeForm, null, 'username', isManual);
          return;
        }

        if (!isManual && hasLoginErrorBanner()) {
          setLoginStatus('Login error detected — click Auto-Fill & Submit', '#f87171');
          return;
        }

        if (isManual || (settings.autoFillLogin && !step1Submitted)) {
          const nextBtn = findLoginSubmitButton(activeForm, 'username');
          if (nextBtn || activeForm) {
            step1Submitted = true;
            console.log('[RDS Assistant] Step 1 filled, submitting username...');
            setLoginStatus('Advancing to Step 2...', '#38bdf8');
            watchForDynamicStep2();
            setTimeout(() => submitLoginForm(activeForm, nextBtn), 250);
          } else {
            setLoginStatus('Next button not found on Step 1', '#f87171');
          }
        }
        return;
      }

      // Step 2: Password / Turnstile / CAPTCHA
      watchTurnstileAndCaptcha(activeForm, pass, 'password', isManual);
    }

    function watchTurnstileAndCaptcha(activeForm, passInput, step = 'password', isManual = false) {
      let isSubmitted = false;

      if (!isManual && hasLoginErrorBanner()) {
        setLoginStatus('Login error detected — verify & submit manually', '#f87171');
        if (passInput) passInput.focus();
        return;
      }

      function triggerSubmit(reason) {
        if (isSubmitted) return;
        const currentPass = getVisibleField("#password, #Password, input[type='password'], input[name='Password'], input[name='password']") || passInput;
        if (currentPass && !currentPass.value) {
          setLoginStatus('Verified — enter password to login', '#fbbf24');
          currentPass.focus();
          return;
        }
        isSubmitted = true;
        if (cleanupActiveWatchers) {
          cleanupActiveWatchers();
          cleanupActiveWatchers = null;
        }
        console.log(`[RDS Assistant] Auto-submitting login (${reason})...`);
        setLoginStatus('Submitting login...', '#34d399');

        setTimeout(() => {
          const submitBtn = findLoginSubmitButton(activeForm, step);
          submitLoginForm(activeForm, submitBtn);
        }, 250);
      }

      function checkTurnstileReady() {
        const turnstileInput = Array.from(
          document.querySelectorAll('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"], input[name="g-recaptcha-response"]')
        ).find((el) => el.value && el.value.trim().length > 10);
        if (turnstileInput) {
          if (isManual || settings.autoSubmitCaptcha) {
            triggerSubmit('Turnstile token verified');
          } else {
            setLoginStatus('Turnstile verified — click Login', '#34d399');
          }
          return true;
        }
        return false;
      }

      if (checkTurnstileReady()) return;

      // 1. Cloudflare Turnstile Detection & Token Watcher
      let pollCount = 0;
      const turnstilePoll = setInterval(() => {
        if (isSubmitted) {
          clearInterval(turnstilePoll);
          return;
        }

        pollCount++;
        if (checkTurnstileReady()) {
          clearInterval(turnstilePoll);
          return;
        }

        // Detect if Turnstile widget is rendering
        const widget = document.querySelector('.cf-turnstile, [data-sitekey], iframe[src*="challenges.cloudflare.com"]');
        if (widget && !isSubmitted && pollCount % 4 === 0) {
          const currentPass = getVisibleField("#password, #Password, input[type='password'], input[name='Password'], input[name='password']") || passInput;
          if (currentPass && !currentPass.value) {
            setLoginStatus('Enter password & complete verification', '#fbbf24');
          } else {
            setLoginStatus('Cloudflare Turnstile active...', '#38bdf8');
          }
        }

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
        if (checkTurnstileReady()) {
          observer.disconnect();
          clearInterval(turnstilePoll);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });

      // 2. Legacy 4-digit CAPTCHA fallback
      const captchaInput = document.querySelector("input[name='captcha']");
      let onCaptchaInput = null;
      if (captchaInput) {
        if (!passInput || passInput.value) {
          captchaInput.focus();
        }
        captchaInput.style.outline = '2px solid #38bdf8';
        onCaptchaInput = () => {
          const val = captchaInput.value.trim();
          if ((isManual || settings.autoSubmitCaptcha) && val.length >= 4 && /^\d+$/.test(val)) {
            triggerSubmit('4-digit CAPTCHA entered');
          }
        };
        captchaInput.addEventListener('input', onCaptchaInput);
      }

      cleanupActiveWatchers = () => {
        clearInterval(turnstilePoll);
        observer.disconnect();
        if (captchaInput && onCaptchaInput) {
          captchaInput.removeEventListener('input', onCaptchaInput);
        }
      };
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

    if (toggleAutoGrab) {
      toggleAutoGrab.addEventListener('click', async () => {
        settings.autoGrab = !(settings.autoGrab !== false);
        await RDSStorage.saveSettings({ autoGrab: settings.autoGrab });
        toggleAutoGrab.classList.toggle('active', settings.autoGrab);
        addLogEntry(
          settings.autoGrab ? 'START' : 'ALERT',
          settings.autoGrab
            ? 'Auto-Grab enabled (will click & save open seats).'
            : 'Auto-Grab OFF — Notify & Sound Only mode active.'
        );
        if (isMonitoring) {
          updateHUDStatus(
            'Running',
            settings.autoGrab ? 'Monitoring sections...' : 'Monitoring (Notify Only)...',
            'running'
          );
        }
      });
    }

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

    if (toggleReloadMode) {
      toggleReloadMode.addEventListener('click', async () => {
        settings.reloadMode = settings.reloadMode === 'hard' ? 'background' : 'hard';
        await RDSStorage.saveSettings({ reloadMode: settings.reloadMode });
        toggleReloadMode.classList.toggle('active', settings.reloadMode === 'hard');
        addLogEntry(
          settings.reloadMode === 'hard' ? 'START' : 'ALERT',
          settings.reloadMode === 'hard'
            ? 'Full Page Reload enabled (waits for course table on each reload).'
            : 'Silent Background Sync enabled.'
        );
      });
    }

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
      const match = cellText.match(/\b([A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+)\b/);
      if (match) {
        sections.add(RDSParser.normalizeSection(match[1]));
      }
    });

    // 2. Also scan #courseList / td cells for exact section labels
    const cells = root.querySelectorAll('#courseList td, td');
    cells.forEach(c => {
      const text = (c.textContent || '').trim();
      if (/^[A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+$/.test(text)) {
        sections.add(RDSParser.normalizeSection(text));
      }
    });

    return Array.from(sections);
  }

  /**
   * Get list of currently advised course sections and their time slots from #advSlip.
   * Falls back to live document #advSlip if fetched docContext has an empty JS-populated slip.
   */
  function getAdvisedList(docContext = document) {
    const parseSlip = (root) => {
      const result = {
        sections: new Set(),
        courses: new Set(),
        items: [], // Array of { fullCode, course, baseCourse, timeText }
        timeSlots: []
      };

      const slip = root && root.getElementById ? root.getElementById('advSlip') : null;
      if (!slip) return result;

      const rows = slip.querySelectorAll('tr');
      rows.forEach(r => {
        // Ignore outer layout wrapper rows that contain nested <tr> elements
        if (r.querySelector('tr')) return;
        const tds = r.querySelectorAll('td');
        if (tds.length >= 2) {
          const text = r.textContent || '';
          // Match course code pattern including optional spaces e.g. CSE215.3, CSE 215.3, CSE499A.13
          const matches = text.match(/([A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+)/g);
          if (matches) {
            let timeText = '';
            if (tds.length >= 3) {
              timeText = (tds[2].innerText || tds[2].textContent || '').trim();
              if (timeText) result.timeSlots.push(timeText);
            }
            for (const rawMatch of matches) {
              const fullCode = RDSParser.normalizeSection(rawMatch);
              const course = RDSParser.getCourseOnly(fullCode);
              const baseCourse = RDSParser.getBaseCourse(fullCode);
              result.sections.add(fullCode);
              result.courses.add(course);
              result.items.push({
                fullCode,
                course,
                baseCourse,
                timeText
              });
            }
          }
        }
      });

      return result;
    };

    const primary = parseSlip(docContext || document);
    if (docContext && docContext !== document && primary.sections.size === 0) {
      const liveFallback = parseSlip(document);
      if (liveFallback.sections.size > 0) {
        return liveFallback;
      }
    }
    return primary;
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

    const targetsInput = document.getElementById('rds-targets-input');
    if (!isResume && targetsInput && activeProfile) {
      const cleaned = RDSParser.cleanCode(targetsInput.value);
      targetsInput.value = cleaned;
      if (cleaned !== (activeProfile.sections || '')) {
        activeProfile.sections = cleaned;
        const profiles = await RDSStorage.getProfiles();
        const idx = profiles.findIndex(p => p.id === activeProfile.id);
        if (idx !== -1) {
          profiles[idx].sections = cleaned;
          await RDSStorage.saveProfiles(profiles);
        }
      }
    }

    refreshParsedGroups();

    if (parsedGroups.length === 0) {
      if (!isResume) {
        alert('Please enter at least one target section or course.');
      }
      return false;
    }

    // Acquire exclusive cross-tab leader lock so only one RDS tab monitors at a time
    // Retry briefly when resuming across a full page reload in case the previous unload lock settles slowly
    let gotLock = await acquireMonitorLock();
    if (!gotLock && isResume) {
      for (let attempt = 0; attempt < 3 && !gotLock; attempt++) {
        await sleepMs(200);
        gotLock = await acquireMonitorLock();
      }
    }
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

  function isClosedBannerPresent(docContext = document) {
    const root = docContext || document;
    return Array.from(root.querySelectorAll('*')).some(el =>
      el.children.length === 0 && /advising time is over/i.test(el.textContent || '')
    );
  }

  function hasCourseTableRows(docContext = document) {
    const root = docContext || document;
    return root.querySelectorAll("#courseList tr[id^='clist'], tr[id^='clist']").length > 0;
  }

  async function waitForAdvisingTableReady(timeoutMs = 8000) {
    if (isClosedBannerPresent(document)) return { ready: false, closed: true };
    if (hasCourseTableRows(document)) return { ready: true, closed: false };

    updateHUDStatus('Loading', 'Waiting for course table...', 'running');
    const startedAt = Date.now();
    while (isMonitoring && (Date.now() - startedAt) < timeoutMs) {
      await sleepMs(200);
      if (!isMonitoring) return { ready: false, closed: false };
      if (isClosedBannerPresent(document)) return { ready: false, closed: true };
      if (hasCourseTableRows(document)) return { ready: true, closed: false };
    }
    return { ready: hasCourseTableRows(document), closed: isClosedBannerPresent(document) };
  }

  let warnedDynamicAjaxSwitch = false;

  async function runMonitorLoop() {
    if (!isMonitoring) return;

    // Wait for async/slow #courseList rendering after page load/reload before judging open/closed or rescheduling reload
    await waitForAdvisingTableReady(8000);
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

            // If fetched HTML shell has 0 #courseList rows while the live page DOES have rows,
            // the portal populates #courseList via AJAX after load — switch to Full Page Reload so seat updates are real!
            if (!isClosedBannerPresent(parsedDoc) && !hasCourseTableRows(parsedDoc) && hasCourseTableRows(document)) {
              settings.reloadMode = 'hard';
              await RDSStorage.saveSettings({ reloadMode: 'hard' });
              const btnReloadToggle = document.getElementById('rds-toggle-reloadmode');
              if (btnReloadToggle) btnReloadToggle.classList.add('active');
              if (!warnedDynamicAjaxSwitch) {
                warnedDynamicAjaxSwitch = true;
                addLogEntry('ALERT', 'Course table loads after page load — switched to Full Page Reload for live updates.');
              }
              backoffFailures = 0;
            } else {
              docContext = parsedDoc;

              if (elapsed > SLOW_RESPONSE_MS) {
                backoffFailures = Math.min(backoffFailures + 1, 6);
                addLogEntry('ALERT', `Slow server response (${Math.round(elapsed)}ms); backing off (#${backoffFailures})`);
              } else {
                backoffFailures = 0;
              }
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

      // Track courses known to have labs across cycles so if a paired section vanishes when full,
      // we still know the counterpart exists and refuse to grab half of a pair!
      for (const sec of [...available, ...advised.sections]) {
        const base = RDSParser.getBaseCourse(sec);
        if (!base) continue;
        if (RDSParser.isLabCourse(sec)) {
          knownLabBaseCourses.add(base);
        } else {
          knownTheoryBaseCourses.add(base);
        }
      }

      const expandedGroups = RDSParser.expandAllGroups(parsedGroups, available);

      // Clear stale highlight classes on live DOM for sections that vanished (became full) or are no longer open
      if (docContext !== document) {
        document.querySelectorAll('.rds-assistant-highlight-open').forEach((row) => {
          const code = row.id ? row.id.replace(/^clist/, '') : '';
          const liveDocRow = code ? docContext.getElementById(`clist${code}`) : null;
          if (!liveDocRow) {
            row.classList.remove('rds-assistant-highlight-open');
          } else {
            const tds = liveDocRow.getElementsByTagName('td');
            const seatInfo = tds.length >= 2 ? RDSParser.parseSeats(tds[1].textContent || '') : { isOpen: false };
            if (!seatInfo.isOpen) {
              row.classList.remove('rds-assistant-highlight-open');
            }
          }
        });
      }

      let anyChange = false;
      let notifyOnlyHit = null;

      for (let gIndex = 0; gIndex < expandedGroups.length; gIndex++) {
        if (!isMonitoring) break;
        const group = expandedGroups[gIndex];
        const targetEntries = group.targetEntries || [];

        // Always derive currently held section directly from #advSlip first (even if all sections vanished when full!)
        let { heldSection, heldIndex } = RDSParser.getHeldSectionForGroup(group, advised.sections);
        group.saved = heldSection;

        // If user already holds another section of the same course while autoUpgrade is OFF,
        // treat the course as already taken & saved so we never re-take or overwrite it.
        if (heldIndex === -1 && !settings.autoUpgrade) {
          for (const target of group.targets) {
            const rule = RDSParser.parseTargetRule(target);
            if (!rule) continue;
            const existing = Array.from(advised.sections).find(s => RDSParser.getCourseOnly(s) === rule.course);
            if (existing) {
              heldSection = existing;
              heldIndex = 0;
              group.saved = existing;
              break;
            }
          }
        }

        // If any section is held and upgrades are disabled (or non-priority single/course group is already satisfied, or top priority held)
        if (heldIndex !== -1 && (!settings.autoUpgrade || group.type !== 'priority' || heldIndex === 0)) {
          const heldData = getSectionRowData(heldSection, docContext);
          const heldSeatInfo = heldData
            ? RDSParser.parseSeats(heldData.seatText)
            : { text: 'Enrolled / Full', isOpen: false, valid: true };
          updateGroupCard(gIndex, heldSection, heldSeatInfo, true, heldSection);
          continue;
        }

        // Flatten sections while stopping before any targetIndex >= heldIndex (prevents downgrades)
        const candidateSections = [];
        for (const entry of targetEntries) {
          if (heldIndex !== -1 && entry.targetIndex >= heldIndex) {
            break;
          }
          candidateSections.push(...entry.sections);
        }

        if (candidateSections.length === 0) {
          // On RDS, full sections disappear from #courseList; keep watching every cycle!
          for (const target of group.targets) {
            for (const key of Object.keys(lastNotifyOnlyAlert)) {
              if (RDSParser.matchesTargetRule(target, key.split(' + ')[0])) {
                delete lastNotifyOnlyAlert[key];
              }
            }
          }
          updateGroupCardHiddenFull(gIndex);
          continue;
        }

        let foundAnyRow = false;

        for (let sIndex = 0; sIndex < candidateSections.length; sIndex++) {
          if (!isMonitoring) break;
          const section = candidateSections[sIndex];

          const data = getSectionRowData(section, docContext);
          if (!data) {
            // Section is currently hidden/vanished from #courseList because it is full — clear notify cooldown & keep watching
            for (const key of Object.keys(lastNotifyOnlyAlert)) {
              if (key === section || key.startsWith(`${section} + `)) {
                delete lastNotifyOnlyAlert[key];
              }
            }
            continue;
          }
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
            for (const key of Object.keys(lastNotifyOnlyAlert)) {
              if (key === section || key.startsWith(`${section} + `)) {
                delete lastNotifyOnlyAlert[key];
              }
            }
            continue;
          }

          // Theory + Lab Co-requisite Pairing:
          // Also detects when the counterpart vanished from #courseList because it is full!
          let pairedSection = null;
          let pairedData = null;
          let pairedSeatInfo = null;

          if (settings.autoPairLabs) {
            const isLab = RDSParser.isLabCourse(section);
            const baseCourse = RDSParser.getBaseCourse(section);
            const counterpart = isLab ? RDSParser.getTheoryCourse(section) : RDSParser.getLabCourse(section);
            const counterpartCourse = RDSParser.getCourseOnly(counterpart);

            const counterpartKnown =
              available.includes(counterpart) ||
              available.some(s => RDSParser.getCourseOnly(s) === counterpartCourse) ||
              Array.from(advised.sections).some(s => RDSParser.getCourseOnly(s) === counterpartCourse) ||
              (!isLab && knownLabBaseCourses.has(baseCourse)) ||
              (isLab && knownTheoryBaseCourses.has(baseCourse)) ||
              parsedGroups.some(g => g.targets.some(t => RDSParser.getCourseOnly(t) === counterpartCourse));

            if (counterpartKnown) {
              pairedSection = counterpart;
              pairedData = getSectionRowData(pairedSection, docContext);
              if (pairedData) {
                pairedSeatInfo = RDSParser.parseSeats(pairedData.seatText);
              }
            }
          }

          if (pairedSection) {
            if (!pairedData || !pairedSeatInfo || !pairedSeatInfo.isOpen) {
              const pairedStatus = pairedSeatInfo ? pairedSeatInfo.text : 'Full / Hidden';
              console.log(`[RDS Assistant] ${section} is open (${seatInfo.text}) but paired co-requisite ${pairedSection} is ${pairedStatus}. Skipping.`);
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

          // Final guard: never click or save if the section (or its course when upgrade is off/satisfied) is already in #advSlip
          const takenCheck = RDSParser.shouldSkipAlreadyTaken(section, group, advised.sections, settings.autoUpgrade);
          if (takenCheck.skip) {
            updateGroupCard(gIndex, takenCheck.heldSection || section, seatInfo, true, takenCheck.heldSection || section);
            continue;
          }

          // All checks passed!
          const isUpgrade = Boolean(heldSection);
          const actionName = isUpgrade ? 'UPGRADE' : 'GRAB';
          const targetDisplay = pairedSection ? `${section} + ${pairedSection}` : section;

          // Alert-Only Mode (autoGrab === false): notify + sound only, never click or save
          if (settings.autoGrab === false) {
            if (data && data.row) data.row.classList.add('rds-assistant-highlight-open');
            if (pairedData && pairedData.row) pairedData.row.classList.add('rds-assistant-highlight-open');

            if (settings.soundEnabled) RDSAudio.playAlert(settings.soundVolume);

            const now = Date.now();
            const prev = lastNotifyOnlyAlert[targetDisplay];
            const shouldNotify = !prev || prev.available !== seatInfo.available || (now - prev.ts >= 30000);
            if (shouldNotify) {
              lastNotifyOnlyAlert[targetDisplay] = { available: seatInfo.available, ts: now };
              addLogEntry('ALERT', `${targetDisplay} OPEN (${seatInfo.text}) — Notify-only mode (auto-grab off)`);
              notifyExtension(
                `Seat Open: ${targetDisplay}`,
                `${targetDisplay} has ${seatInfo.available} seat(s) open (${seatInfo.text}). Auto-grab is OFF.`
              );
            }

            if (!notifyOnlyHit) {
              notifyOnlyHit = `${targetDisplay} (${seatInfo.text})`;
            }
            continue;
          }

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
            if (!grabResult.alreadyAdvised) {
              addLogEntry(isUpgrade ? 'UPGRADE' : 'SAVED', `${targetDisplay} (${seatInfo.text}) verified in #advSlip!`);
              if (settings.soundEnabled) RDSAudio.playSuccess(settings.soundVolume);
              notifyExtension(`Course ${actionName}`, `Verified & secured ${targetDisplay}!`);
              if (grabResult.saved) {
                await stopMonitoring({
                  userStopped: true,
                  reason: `Saved ${targetDisplay} — monitoring stopped`
                });
                return;
              }
            }
            break;
          } else {
            addLogEntry('ERROR', `Save failed for ${targetDisplay}: ${grabResult.reason}`);
            if (settings.soundEnabled) RDSAudio.playFail(settings.soundVolume);
            // Keep chasing target (or allow lower-priority fallback in same cycle)
          }
        }

        if (!foundAnyRow && heldIndex === -1) {
          updateGroupCardHiddenFull(gIndex);
        } else if (heldIndex !== -1) {
          // Ensure held backup section remains clearly indicated if higher-priority sections vanished/were full
          const heldData = getSectionRowData(heldSection, docContext);
          const heldSeatInfo = heldData
            ? RDSParser.parseSeats(heldData.seatText)
            : { text: 'Enrolled / Full', isOpen: false, valid: true };
          updateGroupCard(gIndex, heldSection, heldSeatInfo, true, heldSection);
        }
      }

      if (anyChange && settings.autoGrab !== false) {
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
    } else if (notifyOnlyHit) {
      updateHUDStatus('Open', `OPEN: ${notifyOnlyHit} — Notify Only`, 'grabbing');
    } else if (settings.reloadMode === 'hard') {
      updateHUDStatus('Running', `Reloading page in ${delaySec}s...`, 'running');
    } else {
      updateHUDStatus('Running', settings.autoGrab === false ? 'Monitoring (Notify Only)...' : 'Monitoring sections...', 'running');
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
    const normPrimary = RDSParser.normalizeSection(section);
    const normPaired = pairedSection ? RDSParser.normalizeSection(pairedSection) : null;

    // Safety guard: check live #advSlip so we never re-take & re-save an already-enrolled section
    const currentLiveAdvised = getAdvisedList(document);
    if (
      currentLiveAdvised.sections.has(normPrimary) &&
      (!normPaired || currentLiveAdvised.sections.has(normPaired))
    ) {
      return { success: true, verifiedDoc: document, advised: currentLiveAdvised, alreadyAdvised: true };
    }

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
          ? { success: true, verifiedDoc: document, advised: liveAdvised, saved: false }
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
                return { success: true, verifiedDoc: verifyDoc, advised: verifyAdvised, saved: true };
              }

              // Fallback: if RDS loads #advSlip via client-side XHR (so fetch DOM has empty #advSlip),
              // confirm in live DOM #advSlip when a success alert was observed or after settle.
              if (verifyAdvised.sections.size === 0) {
                const liveCheck = getAdvisedList(document);
                if (liveCheck.sections.has(normPrimary) && (!normPaired || liveCheck.sections.has(normPaired))) {
                  return { success: true, verifiedDoc: document, advised: liveCheck, saved: true };
                }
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

  function updateGroupCardHiddenFull(gIdx) {
    const pill = document.getElementById(`rds-seat-pill-${gIdx}`);
    if (!pill) return;
    pill.className = 'rds-hud-seat-pill full';
    pill.textContent = 'FULL / Watching';
  }

  function updateGroupCardNotFound(gIdx) {
    updateGroupCardHiddenFull(gIdx);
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
    const onAdvisingPage = currentPageType === 'advising' ||
      Boolean(document.getElementById('advSlip') || document.getElementById('courseList') || window.location.pathname.toLowerCase().includes('/advising'));
    const reportedPageType = onAdvisingPage ? 'advising' : currentPageType;

    if (onAdvisingPage && !document.getElementById('rds-hud-container') && document.body) {
      setupFloatingHUD();
      setupBridgeListener();
      checkBridgeConnection();
    }

    if (request.action === 'GET_STATUS') {
      sendResponse({
        isMonitoring,
        settings,
        activeProfile,
        windowOpen: onAdvisingPage ? isAdvisingOpen() : false,
        pageType: reportedPageType,
        isAdvisingPage: onAdvisingPage
      });
    } else if (request.action === 'TOGGLE_MONITOR') {
      if (isMonitoring) {
        stopMonitoring().then(() => sendResponse({ isMonitoring: false, pageType: reportedPageType }));
      } else if (!onAdvisingPage) {
        sendResponse({ isMonitoring: false, requiresAdvisingPage: true, pageType: reportedPageType });
      } else {
        startMonitoring().then((started) => sendResponse({ isMonitoring: Boolean(started), pageType: reportedPageType }));
      }
      return true;
    }
    return true;
  }

  // Register lifecycle, storage sync & popup listeners immediately so messages work even before async init finishes
  window.addEventListener('pagehide', releaseMonitorLock);
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.rds_settings && changes.rds_settings.newValue) {
        settings = { ...settings, ...changes.rds_settings.newValue };
        const slider = document.getElementById('rds-interval-slider');
        if (slider && changes.rds_settings.newValue.interval !== undefined) {
          slider.value = settings.interval;
          if (slider.previousElementSibling) {
            slider.previousElementSibling.textContent = `${settings.interval}s`;
          }
        }
        const reloadToggle = document.getElementById('rds-toggle-reloadmode');
        if (reloadToggle) {
          reloadToggle.classList.toggle('active', settings.reloadMode === 'hard');
        }
      }
      if (changes.rds_profiles || changes.rds_active_profile_id) {
        RDSStorage.getActiveProfile().then((prof) => {
          if (!prof) return;
          activeProfile = prof;
          const targetsInput = document.getElementById('rds-targets-input');
          if (targetsInput && document.activeElement !== targetsInput) {
            targetsInput.value = prof.sections || '';
            refreshParsedGroups();
          }
        }).catch(() => {});
      }
    });
  }
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  }

  // Run on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

