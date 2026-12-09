/**
 * RDS Advising Assistant - Main World Page Bridge
 * Runs in the webpage context (MAIN world) to communicate with RDS page functions:
 * addNewCourses(), saveadvising(0), and smoothly intercepts window.alert() calls.
 */

(function () {
  'use strict';

  if (window.__RDS_ASSISTANT_BRIDGE_INSTALLED__) return;
  window.__RDS_ASSISTANT_BRIDGE_INSTALLED__ = true;

  let automationActive = false;
  let bridgeDebug = false;

  function bridgeLog(...args) {
    if (bridgeDebug) {
      console.log('[RDS Assistant Bridge]', ...args);
    }
  }

  // Intercept window.alert without breaking manual page flows
  const originalAlert = window.alert;
  window.alert = function (message) {
    const text = String(message || '');
    bridgeLog('Alert caught:', text);

    // Notify the content script via postMessage
    window.postMessage({
      source: 'RDS_BRIDGE',
      type: 'ALERT_INTERCEPTED',
      text: text,
      automated: automationActive,
      timestamp: Date.now()
    }, '*');

    // Suppress blocking native dialog only while automated monitoring/grabbing is active
    if (automationActive) {
      return;
    }

    return originalAlert.call(window, message);
  };

  // Listen for execution commands from the content script
  window.addEventListener('message', function (event) {
    if (event.source !== window || !event.data || event.data.source !== 'RDS_CONTENT_SCRIPT') {
      return;
    }

    const { action, payload, requestId } = event.data;

    if (action === 'SET_AUTOMATION') {
      automationActive = Boolean(payload && payload.active);
      if (payload && payload.debug !== undefined) {
        bridgeDebug = Boolean(payload.debug);
      }
      return;
    }

    if (action === 'SET_DEBUG') {
      bridgeDebug = Boolean(payload && payload.debug);
      return;
    }

    if (action === 'EXEC_SAVE') {
      try {
        if (typeof window.saveadvising === 'function') {
          window.saveadvising(0);
          window.postMessage({
            source: 'RDS_BRIDGE',
            type: 'SAVE_TRIGGERED',
            success: true,
            requestId
          }, '*');
        } else {
          // Fallback check if there is a save button or form
          const saveBtn = document.querySelector("input[onclick*='saveadvising'], button[onclick*='saveadvising'], #btnSave");
          if (saveBtn) {
            saveBtn.click();
            window.postMessage({
              source: 'RDS_BRIDGE',
              type: 'SAVE_TRIGGERED',
              success: true,
              requestId
            }, '*');
          } else {
            window.postMessage({
              source: 'RDS_BRIDGE',
              type: 'SAVE_TRIGGERED',
              success: false,
              error: 'saveadvising(0) function not found on page',
              requestId
            }, '*');
          }
        }
      } catch (err) {
        window.postMessage({
          source: 'RDS_BRIDGE',
          type: 'SAVE_TRIGGERED',
          success: false,
          error: err.message,
          requestId
        }, '*');
      }
    }

    if (action === 'EXEC_ONCLICK') {
      try {
        const { code } = payload;
        if (code) {
          // Execute the course addition snippet
          const fn = new Function(code);
          fn();
          window.postMessage({
            source: 'RDS_BRIDGE',
            type: 'ONCLICK_EXECUTED',
            success: true,
            requestId
          }, '*');
        }
      } catch (err) {
        window.postMessage({
          source: 'RDS_BRIDGE',
          type: 'ONCLICK_EXECUTED',
          success: false,
          error: err.message,
          requestId
        }, '*');
      }
    }

    if (action === 'PING') {
      if (payload && payload.debug !== undefined) {
        bridgeDebug = Boolean(payload.debug);
      }
      window.postMessage({
        source: 'RDS_BRIDGE',
        type: 'PONG',
        hasSaveFn: typeof window.saveadvising === 'function',
        hasAddFn: typeof window.addNewCourses === 'function',
        requestId
      }, '*');
    }
  });

  bridgeLog('Main world page bridge active.');
})();

