/**
 * RDS Advising Assistant - Storage Management Wrapper
 * Provides structured async access to chrome.storage.local.
 */

(function (root) {
  'use strict';

  const DEFAULT_SETTINGS = {
    interval: 2.0,            // Base seconds between checks
    jitter: true,             // Jitter +/- 0.5s
    soundEnabled: true,       // Audio chimes
    soundVolume: 0.75,        // Volume 0.0 to 1.0
    autoGrab: true,           // Automatically grab & save open seats (false = alert-only: notification + sound)
    autoSave: true,           // Automatically execute saveadvising(0)
    autoUpgrade: true,        // Automatically upgrade if higher priority section opens
    autoRefreshOnClosed: true,// Refresh when advising window is closed
    refreshDelayOnClosed: 30, // Seconds to wait before refresh when window is closed
    desktopNotifications: true,// Browser notifications
    autoFillLogin: true,      // Auto fill student credentials on login page
    reloadMode: 'background', // 'background' (silent background fetch) or 'hard' (full page reload)
    autoStartOnAdvising: false,// Auto-start monitoring when on advising page (default false so Stop is respected)
    autoRedirectToAdvising: true,// Auto-redirect from login/dashboard to advising page
    autoSubmitCaptcha: true,  // Auto-submit login on Turnstile verification or 4 digits
    sessionHeartbeat: true,   // Silent 5-minute ping to keep session alive
    autoPairLabs: true,       // Automatically pair theory with lab (e.g. CSE215 + CSE215L)
    blockSameDayFinals: false,// Block grabbing courses that share a final-exam day (default: warn only)
    backgroundKeepAlive: true,// Audio keep-alive to prevent background tab throttling
    debug: false              // Verbose console logging (default: off)
  };

  const DEFAULT_PROFILES = [
    {
      id: 'default',
      studentId: '1234567',
      name: 'Default Student',
      password: '',
      sections: 'CSE499A.13, CSE332.2 > CSE332.23 > CSE332.12, EEE154'
    }
  ];

  const RDSStorage = {
    async get(key, defaultValue = null) {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        return defaultValue;
      }
      return new Promise((resolve) => {
        chrome.storage.local.get([key], (result) => {
          if (chrome.runtime.lastError) {
            console.error('Storage get error:', chrome.runtime.lastError);
            resolve(defaultValue);
          } else {
            resolve(result[key] !== undefined ? result[key] : defaultValue);
          }
        });
      });
    },

    async set(key, value) {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        return;
      }
      return new Promise((resolve) => {
        chrome.storage.local.set({ [key]: value }, () => {
          if (chrome.runtime.lastError) {
            console.error('Storage set error:', chrome.runtime.lastError);
          }
          resolve();
        });
      });
    },

    async getSettings() {
      const saved = await this.get('rds_settings', {});
      return { ...DEFAULT_SETTINGS, ...saved };
    },

    async saveSettings(newSettings) {
      const current = await this.getSettings();
      const updated = { ...current, ...newSettings };
      await this.set('rds_settings', updated);
      return updated;
    },

    async getProfiles() {
      return await this.get('rds_profiles', DEFAULT_PROFILES);
    },

    async saveProfiles(profiles) {
      await this.set('rds_profiles', profiles);
      return profiles;
    },

    async getActiveProfile() {
      const profiles = await this.getProfiles();
      const activeId = await this.get('rds_active_profile_id', profiles[0]?.id || 'default');
      return profiles.find(p => p.id === activeId) || profiles[0] || null;
    },

    async setActiveProfileId(profileId) {
      await this.set('rds_active_profile_id', profileId);
    },

    async getMonitoringState() {
      return await this.get('rds_monitoring_state', {
        isRunning: false,
        userStopped: false,
        statusText: 'Idle',
        lastUpdated: Date.now()
      });
    },

    /**
     * Determine if monitoring should auto-start on page load.
     * Only an explicit `userStopped === true` blocks autoStartOnAdvising.
     */
    shouldAutoStart(monState, settings, isAdvisingPage) {
      if (monState && monState.userStopped === true) {
        return false;
      }
      if (monState && monState.isRunning === true) {
        return true;
      }
      return Boolean(isAdvisingPage && settings && settings.autoStartOnAdvising);
    },

    /**
     * Compute next polling delay (ms) with a 1000ms hard floor and exponential backoff + jitter.
     */
    calculatePollDelayMs(intervalSec = 2.0, jitterEnabled = true, backoffFailures = 0, randomFn = Math.random) {
      const MIN_POLL_INTERVAL_MS = 1000;
      const MAX_BACKOFF_MS = 60000;
      const parsedInterval = parseFloat(intervalSec);
      const baseMs = Math.max(MIN_POLL_INTERVAL_MS, (Number.isFinite(parsedInterval) ? parsedInterval : 2.0) * 1000);

      if (backoffFailures > 0) {
        const expDelay = Math.min(MAX_BACKOFF_MS, baseMs * Math.pow(2, backoffFailures));
        const jitterFactor = jitterEnabled ? (0.85 + randomFn() * 0.3) : 1.0;
        return Math.max(MIN_POLL_INTERVAL_MS, Math.round(expDelay * jitterFactor));
      }

      if (!jitterEnabled) {
        return Math.round(baseMs);
      }

      const jitterMs = (randomFn() - 0.5) * 1000;
      return Math.max(MIN_POLL_INTERVAL_MS, Math.round(baseMs + jitterMs));
    },

    async setMonitoringState(stateUpdate) {
      const current = await this.getMonitoringState();
      const updated = { ...current, ...stateUpdate, lastUpdated: Date.now() };
      await this.set('rds_monitoring_state', updated);
      return updated;
    },

    async getLogs() {
      return await this.get('rds_logs', []);
    },

    async addLog(section, action, details = '') {
      const logs = await this.getLogs();
      const now = new Date();
      const timestamp = now.toLocaleTimeString();
      const newEntry = {
        id: Date.now() + Math.random().toString(36).substring(2, 6),
        timestamp,
        section: section || 'SYSTEM',
        action,
        details
      };
      // Keep last 150 logs
      const trimmed = [newEntry, ...logs].slice(0, 150);
      await this.set('rds_logs', trimmed);
      return newEntry;
    },

    async clearLogs() {
      await this.set('rds_logs', []);
    },

    /**
     * Classify the current NSU RDS/Advising page for login automation and advising redirect.
     */
    classifyPortalPage({
      pathname = '/',
      referrer = '',
      hasUserField = false,
      hasPasswordField = false,
      hasTurnstile = false,
      hasLogout = false,
      hasAdvisingDom = false,
      isCloudflareChallenge = false
    } = {}) {
      const path = String(pathname || '/').replace(/\/+$/, '') || '/';
      const lowerPath = path.toLowerCase();
      const isAdvisingPage = Boolean(hasAdvisingDom || lowerPath.includes('/advising'));

      // Never let Turnstile/Cloudflare flags block an actual advising or logged-in page
      if (isAdvisingPage) {
        return {
          pageType: 'advising',
          loginStep: null,
          shouldRedirectToAdvising: false,
          shouldResetRedirectFlag: false
        };
      }

      if (isCloudflareChallenge && !hasUserField && !hasPasswordField && !hasLogout) {
        return {
          pageType: 'challenge',
          loginStep: null,
          shouldRedirectToAdvising: false,
          shouldResetRedirectFlag: false
        };
      }

      const hasLoginForm = Boolean(hasUserField || hasPasswordField || hasTurnstile);
      if (hasLoginForm && !hasLogout) {
        const loginStep = hasPasswordField
          ? 'password'
          : (hasUserField ? 'username' : 'challenge_only');
        return {
          pageType: 'login',
          loginStep,
          shouldRedirectToAdvising: false,
          shouldResetRedirectFlag: true
        };
      }

      const landingPaths = [
        '/students',
        '/students/landing',
        '/students/index',
        '/students/home',
        '/students/welcome',
        '/students/dashboard',
        '/home',
        '/common/home'
      ];
      const isLoginUrl = lowerPath === '/' || /\/(login|prelogin|auth|signin)/i.test(lowerPath);
      const isExactLanding = landingPaths.includes(lowerPath) || (hasLogout && isLoginUrl);
      const cameFromLogin = Boolean(
        hasLogout &&
        /\/(login|prelogin|auth|signin)/i.test(String(referrer || '')) &&
        !lowerPath.includes('/grades') &&
        !lowerPath.includes('/payment') &&
        !lowerPath.includes('/account')
      );

      if (isExactLanding || cameFromLogin) {
        return {
          pageType: 'dashboard',
          loginStep: null,
          shouldRedirectToAdvising: true,
          shouldResetRedirectFlag: false
        };
      }

      return {
        pageType: 'other',
        loginStep: null,
        shouldRedirectToAdvising: false,
        shouldResetRedirectFlag: false
      };
    },

    /**
     * Determine whether credentials from a profile should be auto-filled.
     * Prevents auto-submitting the untouched placeholder default ID ('1234567' with empty password).
     */
    shouldAttemptAutoFill(profile, forceOverwrite = false) {
      if (!profile) return false;
      const studentId = String(profile.studentId || '').trim();
      if (!studentId) return false;
      if (forceOverwrite) return true;
      const hasPassword = Boolean(profile.password && String(profile.password).length > 0);
      if (studentId === '1234567' && !hasPassword) {
        return false;
      }
      return true;
    }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RDSStorage;
  } else {
    root.RDSStorage = RDSStorage;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

