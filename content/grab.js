/**
 * RDS Advising Assistant - Main World Bridge & Seat Grabbing Executor
 */

(function (root) {
  'use strict';

  const RDSApp = root.RDSApp;
  const { state, pageUtils, hud } = RDSApp;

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
        state.bridgeReady = true;
      }

      if (type === 'ALERT_INTERCEPTED') {
        const classification = classifyRDSAlert(text);
        hud.addLogEntry(classification === 'failure' ? 'ERROR' : 'ALERT', text);

        if (state.activeGrabTracker) {
          state.activeGrabTracker.alerts.push({ text, classification, timestamp: Date.now() });
          if (typeof state.activeGrabTracker.onAlert === 'function') {
            state.activeGrabTracker.onAlert({ text, classification });
          }
        } else if (!automated) {
          if (classification === 'success') {
            if (state.settings.soundEnabled) RDSAudio.playSuccess(state.settings.soundVolume);
            pageUtils.notifyExtension('Advising Saved Successfully', text);
          } else if (classification === 'failure') {
            if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
          }
        }
      }

      if (type === 'SAVE_TRIGGERED') {
        if (state.activeGrabTracker) {
          state.activeGrabTracker.saveTriggered = { success, error };
          if (typeof state.activeGrabTracker.onSaveTriggered === 'function') {
            state.activeGrabTracker.onSaveTriggered({ success, error });
          }
        }
        if (success) {
          hud.addLogEntry('ALERT', 'saveadvising(0) dispatched, verifying #advSlip...');
        } else {
          hud.addLogEntry('ERROR', error || 'Save execution failed');
        }
      }
    });
  }

  function setBridgeAutomation(active) {
    window.postMessage({
      source: 'RDS_CONTENT_SCRIPT',
      action: 'SET_AUTOMATION',
      payload: { active: Boolean(active), debug: Boolean(state.settings.debug) },
      requestId: Date.now()
    }, '*');
  }

  function setBridgeDebug(debug) {
    window.postMessage({
      source: 'RDS_CONTENT_SCRIPT',
      action: 'SET_DEBUG',
      payload: { debug: Boolean(debug) },
      requestId: Date.now()
    }, '*');
  }

  function checkBridgeConnection() {
    window.postMessage({
      source: 'RDS_CONTENT_SCRIPT',
      action: 'PING',
      payload: { debug: Boolean(state.settings.debug) },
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

  /**
   * Executes course addition and save, detects failure alerts early, and verifies
   * the section actually appears in #advSlip on a fresh server fetch (with bounded retry).
   */
  async function grabSeatAndSave(section, data, isUpgrade, pairedSection = null, pairedData = null) {
    const normPrimary = RDSParser.normalizeSection(section);
    const normPaired = pairedSection ? RDSParser.normalizeSection(pairedSection) : null;

    // Safety guard: check live #advSlip so we never re-take & re-save an already-enrolled section
    const currentLiveAdvised = pageUtils.getAdvisedList(document);
    if (
      currentLiveAdvised.sections.has(normPrimary) &&
      (!normPaired || currentLiveAdvised.sections.has(normPaired))
    ) {
      return { success: true, verifiedDoc: document, advised: currentLiveAdvised, alreadyAdvised: true };
    }

    let failureAlert = null;
    let successAlert = null;
    let saveAttemptedCount = 0;

    state.activeGrabTracker = {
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
        await pageUtils.sleepMs(180);
        if (!state.isMonitoring) return { success: false, reason: 'Monitoring stopped' };
        if (failureAlert) return { success: false, reason: failureAlert };

        if (pairedData.row) pairedData.row.classList.add('rds-assistant-highlight-open');
        if (pairedData.onclick) {
          triggerExecOnclick(pairedData.onclick);
        } else if (pairedData.tds && pairedData.tds[0]) {
          pairedData.tds[0].click();
        }
      }

      // 3. Clear modals after brief settle window
      await pageUtils.sleepMs(300);
      if (!state.isMonitoring) return { success: false, reason: 'Monitoring stopped' };

      const overlays = document.querySelectorAll('div.boxy-modal-blackout, .modal-backdrop, div.modal-wrapper');
      overlays.forEach(o => o.remove());

      if (failureAlert) {
        return { success: false, reason: failureAlert };
      }

      // 4. If auto-save is off, check live #advSlip
      if (!state.settings.autoSave) {
        const liveAdvised = pageUtils.getAdvisedList(document);
        const hasBoth = liveAdvised.sections.has(normPrimary) && (!normPaired || liveAdvised.sections.has(normPaired));
        return hasBoth
          ? { success: true, verifiedDoc: document, advised: liveAdvised, saved: false }
          : { success: false, reason: 'Section not found in live #advSlip (auto-save off)' };
      }

      // 5. Trigger saveadvising(0) with bounded retry
      for (let saveTry = 0; saveTry < 2; saveTry++) {
        saveAttemptedCount++;
        const contextMsg = pairedSection
          ? `Auto-saved pair: ${section} + ${pairedSection}`
          : `Auto-saved: ${section}`;

        state.activeGrabTracker.saveTriggered = null;
        triggerSaveAdvising(contextMsg);

        for (let step = 0; step < 9; step++) {
          await pageUtils.sleepMs(100);
          if (!state.isMonitoring) return { success: false, reason: 'Monitoring stopped' };
          if (failureAlert) return { success: false, reason: failureAlert };
          if (successAlert) break;
          if (state.activeGrabTracker.saveTriggered && state.activeGrabTracker.saveTriggered.success === false) {
            break;
          }
        }

        if (failureAlert) {
          return { success: false, reason: failureAlert };
        }

        if (state.activeGrabTracker.saveTriggered && state.activeGrabTracker.saveTriggered.success === false && saveTry === 0) {
          await pageUtils.sleepMs(200);
          continue;
        }

        // Verify against fresh server HTML (#advSlip)
        for (let verifyTry = 0; verifyTry < 2; verifyTry++) {
          try {
            const res = await fetch(window.location.href, { cache: 'no-store' });
            if (!state.isMonitoring) return { success: false, reason: 'Monitoring stopped' };
            if (res.ok) {
              const htmlText = await res.text();
              const parser = new DOMParser();
              const verifyDoc = parser.parseFromString(htmlText, 'text/html');

              if (pageUtils.isSessionExpiredResponse(res, htmlText, verifyDoc)) {
                return { success: false, sessionExpired: true, reason: 'Session expired' };
              }

              const verifyAdvised = pageUtils.getAdvisedList(verifyDoc);
              const hasPrimary = verifyAdvised.sections.has(normPrimary);
              const hasPaired = !normPaired || verifyAdvised.sections.has(normPaired);

              if (hasPrimary && hasPaired) {
                return { success: true, verifiedDoc: verifyDoc, advised: verifyAdvised, saved: true };
              }

              if (verifyAdvised.sections.size === 0) {
                const liveCheck = pageUtils.getAdvisedList(document);
                if (liveCheck.sections.has(normPrimary) && (!normPaired || liveCheck.sections.has(normPaired))) {
                  return { success: true, verifiedDoc: document, advised: liveCheck, saved: true };
                }
              }
            }
          } catch (verifyErr) {
            RDSApp.log.warn(`Save verification fetch notice (#${verifyTry + 1}):`, verifyErr);
          }

          if (failureAlert) {
            return { success: false, reason: failureAlert };
          }
          if (verifyTry === 0) {
            await pageUtils.sleepMs(400);
          }
        }

        break;
      }

      return {
        success: false,
        reason: failureAlert || `Not confirmed in #advSlip after ${saveAttemptedCount} save attempt(s)`
      };
    } finally {
      state.activeGrabTracker = null;
    }
  }

  RDSApp.grab = {
    classifyRDSAlert,
    setupBridgeListener,
    setBridgeAutomation,
    setBridgeDebug,
    checkBridgeConnection,
    triggerSaveAdvising,
    triggerExecOnclick,
    grabSeatAndSave
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
