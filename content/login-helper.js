/**
 * RDS Advising Assistant - Login Page Auto-Fill & Verification Watcher
 */

(function (root) {
  'use strict';

  const RDSApp = root.RDSApp;
  const { selectors, pageUtils, state } = RDSApp;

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
        return pageUtils.isElementVisible(el);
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
    const errorSelectors = [".alert-danger", ".auth-alert--error", ".error-message", ".text-danger", "[role='alert']"];
    return errorSelectors.some((sel) =>
      Array.from(document.querySelectorAll(sel)).some((el) =>
        !el.closest('#rds-login-helper-bar') &&
        pageUtils.isElementVisible(el) &&
        el.textContent &&
        el.textContent.trim().length > 0
      )
    );
  }

  function setupLoginHelper() {
    const userField = pageUtils.getVisibleField(selectors.USERNAME);
    const passField = pageUtils.getVisibleField(selectors.PASSWORD);
    const turnstileElem = document.querySelector(selectors.CAPTCHA_WIDGET);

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

    const activeProfile = state.activeProfile;
    const settings = state.settings;
    const profileName = activeProfile ? (activeProfile.name || activeProfile.studentId) : 'No Profile';
    bar.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px">
        <span>⚡ <strong>RDS Assistant:</strong> Profile <em>${RDSDom.escapeHTML(profileName)}</em></span>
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
        const dynamicPass = pageUtils.getVisibleField(selectors.PASSWORD);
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
      const profile = state.activeProfile;
      const cfg = state.settings;
      if (!RDSStorage.shouldAttemptAutoFill(profile, isManual)) {
        setLoginStatus('Set your Student ID in extension popup', '#fbbf24');
        return;
      }

      if (cleanupActiveWatchers) {
        cleanupActiveWatchers();
        cleanupActiveWatchers = null;
      }

      const user = pageUtils.getVisibleField(selectors.USERNAME);
      const pass = pageUtils.getVisibleField(selectors.PASSWORD);
      const activeForm = (pass && pass.closest('form')) ||
                         (user && user.closest('form')) ||
                         formContainer ||
                         document.querySelector('form');

      if (user && profile.studentId && (isManual || !user.value.trim())) {
        setNativeInputValue(user, String(profile.studentId).trim());
      }

      if (pass && profile.password && (isManual || !pass.value)) {
        setNativeInputValue(pass, profile.password);
      }

      // Step 1: Username-only step (unless a Turnstile/CAPTCHA widget also shares Step 1)
      if (user && !pass) {
        const step1Challenge = document.querySelector(selectors.CAPTCHA_WIDGET);
        if (step1Challenge) {
          watchTurnstileAndCaptcha(activeForm, null, 'username', isManual);
          return;
        }

        if (!isManual && hasLoginErrorBanner()) {
          setLoginStatus('Login error detected — click Auto-Fill & Submit', '#f87171');
          return;
        }

        if (isManual || (cfg.autoFillLogin && !step1Submitted)) {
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
        const currentPass = pageUtils.getVisibleField(selectors.PASSWORD) || passInput;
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
          document.querySelectorAll(selectors.TURNSTILE_RESPONSE)
        ).find((el) => el.value && el.value.trim().length > 10);
        if (turnstileInput) {
          if (isManual || state.settings.autoSubmitCaptcha) {
            triggerSubmit('Turnstile token verified');
          } else {
            setLoginStatus('Turnstile verified — click Login', '#34d399');
          }
          return true;
        }
        return false;
      }

      if (checkTurnstileReady()) return;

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

        const widget = document.querySelector(selectors.TURNSTILE_WIDGET);
        if (widget && !isSubmitted && pollCount % 4 === 0) {
          const currentPass = pageUtils.getVisibleField(selectors.PASSWORD) || passInput;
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

      const captchaInput = document.querySelector("input[name='captcha']");
      let onCaptchaInput = null;
      if (captchaInput) {
        if (!passInput || passInput.value) {
          captchaInput.focus();
        }
        captchaInput.style.outline = '2px solid #38bdf8';
        onCaptchaInput = () => {
          const val = captchaInput.value.trim();
          if ((isManual || state.settings.autoSubmitCaptcha) && val.length >= 4 && /^\d+$/.test(val)) {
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

  RDSApp.loginHelper = {
    setupLoginHelper
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
