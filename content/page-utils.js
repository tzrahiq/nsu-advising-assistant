/**
 * RDS Advising Assistant - Page Utilities, Selectors & Conflict Checkers
 */

(function (root) {
  'use strict';

  const RDSApp = root.RDSApp = root.RDSApp || {
    SESSION_REDIRECT_KEY: 'rds_assistant_redirected_advising',
    SLOW_RESPONSE_MS: 4000,
    state: {
      isMonitoring: false,
      currentPageType: 'other',
      monitorTimer: null,
      refreshCountdownTimer: null,
      heartbeatTimer: null,
      settings: {},
      activeProfile: null,
      parsedGroups: [],
      currentLogs: [],
      bridgeReady: false,
      backoffFailures: 0,
      lockReleaseFn: null,
      activeGrabTracker: null,
      warnedDynamicAjaxSwitch: false,
      lastUnparseableLog: {},
      lastFinalsBlockLog: {},
      lastNotifyOnlyAlert: {},
      knownLabBaseCourses: new Set(),
      knownTheoryBaseCourses: new Set()
    }
  };

  const SEL_USERNAME = "#UserName, input[name='UserName'], input[name='username']";
  const SEL_PASSWORD = "#password, #Password, input[type='password'], input[name='Password'], input[name='password']";
  const SEL_CAPTCHA_WIDGET = ".cf-turnstile, [data-sitekey], [name='cf-turnstile-response'], input[name='captcha']";
  const SEL_TURNSTILE_WIDGET = '.cf-turnstile, [data-sitekey], iframe[src*="challenges.cloudflare.com"]';
  const SEL_TURNSTILE_RESPONSE = 'input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"], input[name="g-recaptcha-response"]';
  const SEL_LOGOUT = "a[href*='logout' i], form[action*='logout' i], a[href*='signout' i], a[href*='logoff' i]";
  const SEL_LOGIN_MARKUP = `${SEL_USERNAME}, ${SEL_PASSWORD}, ${SEL_CAPTCHA_WIDGET}`;

  RDSApp.selectors = {
    USERNAME: SEL_USERNAME,
    PASSWORD: SEL_PASSWORD,
    CAPTCHA_WIDGET: SEL_CAPTCHA_WIDGET,
    TURNSTILE_WIDGET: SEL_TURNSTILE_WIDGET,
    TURNSTILE_RESPONSE: SEL_TURNSTILE_RESPONSE,
    LOGOUT: SEL_LOGOUT,
    LOGIN_MARKUP: SEL_LOGIN_MARKUP
  };

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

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
      const hasLoginForm = Boolean(doc.querySelector(SEL_LOGIN_MARKUP));
      const hasAdvisingContent = Boolean(doc.getElementById('advSlip') || doc.getElementById('courseList'));
      if (hasLoginForm && !hasAdvisingContent) {
        return true;
      }
    }

    return false;
  }

  function isClosedBannerPresent(docContext = document) {
    const rootDoc = docContext || document;
    return Array.from(rootDoc.querySelectorAll('*')).some(el =>
      el.children.length === 0 && /advising time is over/i.test(el.textContent || '')
    );
  }

  function hasCourseTableRows(docContext = document) {
    const rootDoc = docContext || document;
    return rootDoc.querySelectorAll("#courseList tr[id^='clist'], tr[id^='clist']").length > 0;
  }

  function isAdvisingOpen(docContext = document) {
    const rootDoc = docContext || document;
    if (isClosedBannerPresent(rootDoc)) return false;
    const advSlip = rootDoc.getElementById('advSlip');
    const courseList = rootDoc.getElementById('courseList');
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

  function getAvailableSectionsOnPage(docContext = document) {
    const rootDoc = docContext || document;
    const sections = new Set();

    const clistRows = rootDoc.querySelectorAll("tr[id^='clist'], [id^='clist']");
    clistRows.forEach(r => {
      const firstCell = r.querySelector('td');
      const cellText = (firstCell ? firstCell.textContent : r.textContent || '').trim();
      const match = cellText.match(/\b([A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+)\b/);
      if (match) {
        sections.add(RDSParser.normalizeSection(match[1]));
      }
    });

    const cells = rootDoc.querySelectorAll('#courseList td, td');
    cells.forEach(c => {
      const text = (c.textContent || '').trim();
      if (/^[A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+$/.test(text)) {
        sections.add(RDSParser.normalizeSection(text));
      }
    });

    return Array.from(sections);
  }

  function getAdvisedList(docContext = document) {
    const parseSlip = (rootDoc) => {
      const result = {
        sections: new Set(),
        courses: new Set(),
        items: [],
        timeSlots: []
      };

      const slip = rootDoc && rootDoc.getElementById ? rootDoc.getElementById('advSlip') : null;
      if (!slip) return result;

      const rows = slip.querySelectorAll('tr');
      rows.forEach(r => {
        if (r.querySelector('tr')) return;
        const tds = r.querySelectorAll('td');
        if (tds.length >= 2) {
          const text = r.textContent || '';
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

  function checkScheduleConflict(candidateSection, candidateTimeText, advised, ignoreCourses = []) {
    if (!candidateTimeText) return { hasConflict: false };
    const targetSlots = RDSParser.parseTimeSlots(candidateTimeText);
    if (!targetSlots.length) return { hasConflict: false };

    const targetCourse = RDSParser.getCourseOnly(candidateSection);
    const targetBase = RDSParser.getBaseCourse(candidateSection);

    for (const item of advised.items) {
      if (item.fullCode === candidateSection) continue;

      if (item.course === targetCourse || item.baseCourse === targetBase || ignoreCourses.includes(item.course) || ignoreCourses.includes(item.baseCourse)) {
        continue;
      }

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

  function checkFinalsConflicts(candidateSection, candidateTimeText, advised, ignoreCourses = []) {
    if (typeof RDSFinals === 'undefined' || !advised || !Array.isArray(advised.items)) {
      return { hasConflict: false, conflictingWith: null, conflicts: [] };
    }
    return RDSFinals.findFinalsConflicts(candidateSection, candidateTimeText, advised.items, ignoreCourses);
  }

  function getSectionRowData(sectionCode, docContext = document) {
    const cleanCode = RDSParser.cleanCode(sectionCode).replace('.', '');
    const rowId = `clist${cleanCode}`;
    const targetDoc = docContext || document;
    let row = targetDoc.getElementById(rowId);

    if (!row) {
      const rows = targetDoc.querySelectorAll('#courseList tr');
      for (const r of rows) {
        const firstTd = r.querySelector('td');
        const tdText = firstTd ? firstTd.textContent : r.textContent;
        if (tdText && RDSParser.cleanCode(tdText).includes(RDSParser.cleanCode(sectionCode))) {
          row = r;
          break;
        }
      }
    }

    if (!row) return null;

    const tds = row.getElementsByTagName('td');
    if (tds.length < 2) return null;

    const seatText = (tds[1].innerText || tds[1].textContent || '').trim();
    const onclickAttr = tds[0].getAttribute('onclick') || '';
    const timeText = (tds.length >= 3 ? (tds[2].innerText || tds[2].textContent || '') : '').trim();

    const liveRow = targetDoc === document ? row : document.getElementById(rowId);
    if (liveRow && targetDoc !== document) {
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

  function notifyExtension(title, message) {
    if (RDSApp.state.settings.desktopNotifications) {
      chrome.runtime.sendMessage({
        action: 'SHOW_NOTIFICATION',
        title,
        message
      });
    }
  }

  RDSApp.pageUtils = {
    sleepMs,
    isElementVisible,
    getVisibleField,
    getAdvisingTargetUrl,
    isSessionExpiredResponse,
    isClosedBannerPresent,
    hasCourseTableRows,
    isAdvisingOpen,
    checkAdvisingWindowStatus,
    getAvailableSectionsOnPage,
    getAdvisedList,
    checkScheduleConflict,
    checkFinalsConflicts,
    getSectionRowData,
    notifyExtension
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
