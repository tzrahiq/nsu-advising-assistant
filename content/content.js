/**
 * RDS Advising Assistant - Thin Content Script Entrypoint
 * Wires page-utils, login-helper, hud, grab, and monitor modules together.
 */

(function (root) {
  'use strict';

  if (root.__RDS_ASSISTANT_CONTENT_LOADED__) return;
  root.__RDS_ASSISTANT_CONTENT_LOADED__ = true;

  console.log('[RDS Assistant] Content script initialized on', window.location.href);

  const RDSApp = root.RDSApp;
  const { state, selectors, pageUtils, loginHelper, hud, grab, monitor, SESSION_REDIRECT_KEY } = RDSApp;

  async function init() {
    try {
      state.settings = await RDSStorage.getSettings();
      state.activeProfile = await RDSStorage.getActiveProfile();
      state.currentLogs = await RDSStorage.getLogs();
    } catch (err) {
      console.error('[RDS Assistant] Storage load warning:', err);
      state.settings = state.settings && Object.keys(state.settings).length ? state.settings : {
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
      state.currentLogs = Array.isArray(state.currentLogs) ? state.currentLogs : [];
    }

    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const userField = pageUtils.getVisibleField(selectors.USERNAME);
    const passField = pageUtils.getVisibleField(selectors.PASSWORD);
    const turnstileElem = document.querySelector(selectors.CAPTCHA_WIDGET);
    const hasLogout = Boolean(document.querySelector(selectors.LOGOUT));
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
    state.currentPageType = pageInfo.pageType;

    if (pageInfo.shouldResetRedirectFlag) {
      sessionStorage.removeItem(SESSION_REDIRECT_KEY);
    }

    if (pageInfo.pageType === 'challenge') {
      return;
    }

    if (pageInfo.pageType === 'login') {
      loginHelper.setupLoginHelper();
    } else if (pageInfo.shouldRedirectToAdvising && state.settings.autoRedirectToAdvising && !sessionStorage.getItem(SESSION_REDIRECT_KEY)) {
      sessionStorage.setItem(SESSION_REDIRECT_KEY, '1');
      const targetUrl = pageUtils.getAdvisingTargetUrl();
      console.log('[RDS Assistant] Redirecting to advising window:', targetUrl);
      window.location.href = targetUrl;
      return;
    }

    const isAdvisingPage = pageInfo.pageType === 'advising';

    if (isAdvisingPage) {
      hud.setupFloatingHUD();
      grab.setupBridgeListener();
      grab.checkBridgeConnection();
      monitor.startSessionHeartbeat();

      const monState = await RDSStorage.getMonitoringState();
      const shouldAutoStart = RDSStorage.shouldAutoStart(monState, state.settings, isAdvisingPage);

      if (shouldAutoStart) {
        console.log('[RDS Assistant] Auto-starting monitoring...');
        setTimeout(() => {
          if (!state.isMonitoring) monitor.startMonitoring(true);
        }, 500);
      }
    }
  }

  function handleRuntimeMessage(request, sender, sendResponse) {
    const onAdvisingPage = state.currentPageType === 'advising' ||
      Boolean(document.getElementById('advSlip') || document.getElementById('courseList') || window.location.pathname.toLowerCase().includes('/advising'));
    const reportedPageType = onAdvisingPage ? 'advising' : state.currentPageType;

    if (onAdvisingPage && !document.getElementById('rds-hud-container') && document.body) {
      hud.setupFloatingHUD();
      grab.setupBridgeListener();
      grab.checkBridgeConnection();
    }

    if (request.action === 'GET_STATUS') {
      sendResponse({
        isMonitoring: state.isMonitoring,
        settings: state.settings,
        activeProfile: state.activeProfile,
        windowOpen: onAdvisingPage ? pageUtils.isAdvisingOpen() : false,
        pageType: reportedPageType,
        isAdvisingPage: onAdvisingPage
      });
    } else if (request.action === 'TOGGLE_MONITOR') {
      if (state.isMonitoring) {
        monitor.stopMonitoring().then(() => sendResponse({ isMonitoring: false, pageType: reportedPageType }));
      } else if (!onAdvisingPage) {
        sendResponse({ isMonitoring: false, requiresAdvisingPage: true, pageType: reportedPageType });
      } else {
        monitor.startMonitoring().then((started) => sendResponse({ isMonitoring: Boolean(started), pageType: reportedPageType }));
      }
      return true;
    }
    return true;
  }

  window.addEventListener('pagehide', monitor.releaseMonitorLock);

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.rds_settings && changes.rds_settings.newValue) {
        state.settings = { ...state.settings, ...changes.rds_settings.newValue };
        const slider = document.getElementById('rds-interval-slider');
        if (slider && changes.rds_settings.newValue.interval !== undefined) {
          slider.value = state.settings.interval;
          if (slider.previousElementSibling) {
            slider.previousElementSibling.textContent = `${state.settings.interval}s`;
          }
        }
        const reloadToggle = document.getElementById('rds-toggle-reloadmode');
        if (reloadToggle) {
          reloadToggle.classList.toggle('active', state.settings.reloadMode === 'hard');
        }
      }
      if (changes.rds_profiles || changes.rds_active_profile_id) {
        RDSStorage.getActiveProfile().then((prof) => {
          if (!prof) return;
          state.activeProfile = prof;
          const targetsInput = document.getElementById('rds-targets-input');
          if (targetsInput && document.activeElement !== targetsInput) {
            targetsInput.value = prof.sections || '';
            hud.refreshParsedGroups();
          }
        }).catch(() => {});
      }
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
