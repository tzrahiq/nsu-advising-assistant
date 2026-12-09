/**
 * RDS Advising Assistant - Monitoring Loop, Locks, Heartbeat & Scheduling
 */

(function (root) {
  'use strict';

  const RDSApp = root.RDSApp;
  const { state, pageUtils, hud, grab, SLOW_RESPONSE_MS } = RDSApp;

  function releaseMonitorLock() {
    if (state.lockReleaseFn) {
      try {
        state.lockReleaseFn();
      } catch (_) {}
      state.lockReleaseFn = null;
    }
  }

  function acquireMonitorLock() {
    if (!navigator.locks || typeof navigator.locks.request !== 'function') {
      return Promise.resolve(true);
    }
    if (state.lockReleaseFn) {
      return Promise.resolve(true);
    }

    return new Promise((resolveAcquire) => {
      navigator.locks.request('rds_assistant_monitor_leader', { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolveAcquire(false);
          return Promise.resolve();
        }
        return new Promise((resolveHold) => {
          state.lockReleaseFn = resolveHold;
          resolveAcquire(true);
        });
      }).catch((err) => {
        console.warn('[RDS Assistant] Lock acquisition warning:', err);
        resolveAcquire(true);
      });
    });
  }

  async function handleSessionExpired(source = 'Monitor') {
    console.warn(`[RDS Assistant] Session expired detected by ${source}!`);
    if (state.isMonitoring) {
      await stopMonitoring({ userStopped: false, reason: 'Session expired' });
    }
    hud.updateHUDStatus('Expired', 'SESSION EXPIRED — Log in again!', 'paused');
    hud.showHudNotice(
      'danger',
      `⚠️ Session expired! Monitoring stopped. <a href="${window.location.origin}/" style="color:#fff;text-decoration:underline;">Log in again</a>`
    );
    hud.addLogEntry('ALERT', `Session expired (${source})! Monitoring stopped. Please log in again.`);
    if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
    pageUtils.notifyExtension('RDS Session Expired', 'Your RDS session expired. Log in again to resume monitoring.');
  }

  function startSessionHeartbeat() {
    if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
    if (!state.settings.sessionHeartbeat) return;

    console.log('[RDS Assistant] Session heartbeat armed (5-min ping)');
    state.heartbeatTimer = setInterval(async () => {
      try {
        const res = await fetch(`${window.location.origin}/students/`, { cache: 'no-store' });
        if (res.ok) {
          const text = await res.text();
          if (pageUtils.isSessionExpiredResponse(res, text)) {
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

  async function startMonitoring(isResume = false) {
    if (state.isMonitoring) return true;

    const targetsInput = document.getElementById('rds-targets-input');
    if (!isResume && targetsInput && state.activeProfile) {
      const cleaned = RDSParser.cleanCode(targetsInput.value);
      targetsInput.value = cleaned;
      if (cleaned !== (state.activeProfile.sections || '')) {
        state.activeProfile.sections = cleaned;
        const profiles = await RDSStorage.getProfiles();
        const idx = profiles.findIndex(p => p.id === state.activeProfile.id);
        if (idx !== -1) {
          profiles[idx].sections = cleaned;
          await RDSStorage.saveProfiles(profiles);
        }
      }
    }

    hud.refreshParsedGroups();

    if (state.parsedGroups.length === 0) {
      if (!isResume) {
        alert('Please enter at least one target section or course.');
      }
      return false;
    }

    let gotLock = await acquireMonitorLock();
    if (!gotLock && isResume) {
      for (let attempt = 0; attempt < 3 && !gotLock; attempt++) {
        await pageUtils.sleepMs(200);
        gotLock = await acquireMonitorLock();
      }
    }
    if (!gotLock) {
      hud.updateHUDStatus('Standby', 'Paused: Another tab is monitoring', 'paused');
      hud.showHudNotice('danger', '🔒 Another RDS tab holds the active monitor lock. Only one tab runs at a time.');
      hud.addLogEntry('ALERT', 'Monitoring skipped: another RDS tab is already monitoring.');
      return false;
    }

    hud.hideHudNotice();
    state.backoffFailures = 0;
    state.isMonitoring = true;
    grab.setBridgeAutomation(true);
    await RDSStorage.setMonitoringState({ isRunning: true, userStopped: false });
    hud.updateHUDStatus('Running', 'Monitoring sections...', 'running');

    const btnStart = document.getElementById('rds-btn-start-monitor');
    if (btnStart) {
      btnStart.textContent = '⏹ Stop Monitoring';
      btnStart.className = 'rds-hud-btn rds-hud-btn-stop';
    }

    if (!isResume) {
      hud.addLogEntry('START', `Monitoring started for ${state.parsedGroups.length} group(s)`);
    }

    if (state.settings.backgroundKeepAlive) {
      RDSAudio.startKeepAlive();
    }
    hud.syncAudioPrompt();

    chrome.runtime.sendMessage({ action: 'UPDATE_BADGE', text: 'RUN', color: '#10b981' });

    runMonitorLoop();
    return true;
  }

  async function stopMonitoring(options = {}) {
    const markUserStopped = options.userStopped !== false;
    state.isMonitoring = false;
    state.backoffFailures = 0;
    grab.setBridgeAutomation(false);
    releaseMonitorLock();

    await RDSStorage.setMonitoringState({
      isRunning: false,
      userStopped: markUserStopped
    });

    if (state.monitorTimer) {
      clearTimeout(state.monitorTimer);
      state.monitorTimer = null;
    }
    if (state.refreshCountdownTimer) {
      clearInterval(state.refreshCountdownTimer);
      state.refreshCountdownTimer = null;
    }

    RDSAudio.stopKeepAlive();

    hud.updateHUDStatus('Idle', options.reason || 'Monitoring stopped', 'paused');

    const btnStart = document.getElementById('rds-btn-start-monitor');
    if (btnStart) {
      btnStart.textContent = '▶ Start Monitoring';
      btnStart.className = 'rds-hud-btn rds-hud-btn-start';
    }

    const badge = document.getElementById('rds-slot-badge');
    if (badge && badge.textContent.includes('Reload in')) {
      badge.textContent = pageUtils.isAdvisingOpen() ? 'Window Open' : 'Window Closed (Stopped)';
      badge.style.background = 'rgba(100, 116, 139, 0.15)';
      badge.style.color = '#94a3b8';
      badge.style.borderColor = 'rgba(100, 116, 139, 0.3)';
    }

    hud.addLogEntry('STOP', options.reason || 'Monitoring stopped');
    chrome.runtime.sendMessage({ action: 'UPDATE_BADGE', text: '', color: '' });
  }

  async function waitForAdvisingTableReady(timeoutMs = 8000) {
    if (pageUtils.isClosedBannerPresent(document)) return { ready: false, closed: true };
    if (pageUtils.hasCourseTableRows(document)) return { ready: true, closed: false };

    hud.updateHUDStatus('Loading', 'Waiting for course table...', 'running');
    const startedAt = Date.now();
    while (state.isMonitoring && (Date.now() - startedAt) < timeoutMs) {
      await pageUtils.sleepMs(200);
      if (!state.isMonitoring) return { ready: false, closed: false };
      if (pageUtils.isClosedBannerPresent(document)) return { ready: false, closed: true };
      if (pageUtils.hasCourseTableRows(document)) return { ready: true, closed: false };
    }
    return {
      ready: pageUtils.hasCourseTableRows(document),
      closed: pageUtils.isClosedBannerPresent(document)
    };
  }

  // Step 1: Fetch fresh HTML (or reuse live document in Full Page Reload mode)
  async function fetchMonitorDocument() {
    let docContext = document;
    if (state.settings.reloadMode === 'hard') {
      return { docContext, aborted: false };
    }

    const fetchStart = performance.now();
    try {
      const res = await fetch(window.location.href, { cache: 'no-store' });
      if (!state.isMonitoring) return { docContext, aborted: true };
      const elapsed = performance.now() - fetchStart;

      if (res.status === 429 || res.status >= 500 || !res.ok) {
        state.backoffFailures = Math.min(state.backoffFailures + 1, 6);
        hud.addLogEntry('ERROR', `Server returned HTTP ${res.status}; backing off (#${state.backoffFailures})`);
        return { docContext, aborted: false };
      }

      const htmlText = await res.text();
      if (!state.isMonitoring) return { docContext, aborted: true };
      const parser = new DOMParser();
      const parsedDoc = parser.parseFromString(htmlText, 'text/html');

      if (pageUtils.isSessionExpiredResponse(res, htmlText, parsedDoc)) {
        await handleSessionExpired('Background Sync');
        return { docContext, aborted: true };
      }

      if (!pageUtils.isClosedBannerPresent(parsedDoc) && !pageUtils.hasCourseTableRows(parsedDoc) && pageUtils.hasCourseTableRows(document)) {
        state.settings.reloadMode = 'hard';
        await RDSStorage.saveSettings({ reloadMode: 'hard' });
        const btnReloadToggle = document.getElementById('rds-toggle-reloadmode');
        if (btnReloadToggle) btnReloadToggle.classList.add('active');
        if (!state.warnedDynamicAjaxSwitch) {
          state.warnedDynamicAjaxSwitch = true;
          hud.addLogEntry('ALERT', 'Course table loads after page load — switched to Full Page Reload for live updates.');
        }
        state.backoffFailures = 0;
      } else {
        docContext = parsedDoc;
        if (elapsed > SLOW_RESPONSE_MS) {
          state.backoffFailures = Math.min(state.backoffFailures + 1, 6);
          hud.addLogEntry('ALERT', `Slow server response (${Math.round(elapsed)}ms); backing off (#${state.backoffFailures})`);
        } else {
          state.backoffFailures = 0;
        }
      }
    } catch (syncErr) {
      if (!state.isMonitoring) return { docContext, aborted: true };
      state.backoffFailures = Math.min(state.backoffFailures + 1, 6);
      console.warn('[RDS Assistant] Server background sync error:', syncErr);
      hud.addLogEntry('ERROR', `Network sync failed (${syncErr.message}); backing off (#${state.backoffFailures})`);
    }

    return { docContext, aborted: false };
  }

  // Step 2: Read seats, advised slip, lab families, expanded groups, and sync stale highlights
  function readPortalState(docContext) {
    const available = pageUtils.getAvailableSectionsOnPage(docContext);
    const advised = pageUtils.getAdvisedList(docContext);

    for (const sec of [...available, ...advised.sections]) {
      const base = RDSParser.getBaseCourse(sec);
      if (!base) continue;
      if (RDSParser.isLabCourse(sec)) {
        state.knownLabBaseCourses.add(base);
      } else {
        state.knownTheoryBaseCourses.add(base);
      }
    }

    const expandedGroups = RDSParser.expandAllGroups(state.parsedGroups, available);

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

    return { available, advised, expandedGroups };
  }

  // Step 4: Execute seat grab & save OR emit alert-only notification
  async function executeOrNotifyTarget({
    gIndex,
    section,
    data,
    seatInfo,
    heldSection,
    pairedSection,
    pairedData,
    advised,
    docContext
  }) {
    const isUpgrade = Boolean(heldSection);
    const actionName = isUpgrade ? 'UPGRADE' : 'GRAB';
    const targetDisplay = pairedSection ? `${section} + ${pairedSection}` : section;

    if (state.settings.autoGrab === false) {
      if (data && data.row) data.row.classList.add('rds-assistant-highlight-open');
      if (pairedData && pairedData.row) pairedData.row.classList.add('rds-assistant-highlight-open');

      if (state.settings.soundEnabled) RDSAudio.playAlert(state.settings.soundVolume);

      const now = Date.now();
      const prev = state.lastNotifyOnlyAlert[targetDisplay];
      const shouldNotify = !prev || prev.available !== seatInfo.available || (now - prev.ts >= 30000);
      if (shouldNotify) {
        state.lastNotifyOnlyAlert[targetDisplay] = { available: seatInfo.available, ts: now };
        hud.addLogEntry('ALERT', `${targetDisplay} OPEN (${seatInfo.text}) — Notify-only mode (auto-grab off)`);
        pageUtils.notifyExtension(
          `Seat Open: ${targetDisplay}`,
          `${targetDisplay} has ${seatInfo.available} seat(s) open (${seatInfo.text}). Auto-grab is OFF.`
        );
      }
      return {
        outcome: 'notify',
        notifyDisplay: `${targetDisplay} (${seatInfo.text})`,
        advised
      };
    }

    console.log(`[RDS Assistant] Attempting ${actionName}: ${targetDisplay}`);
    if (state.settings.soundEnabled) RDSAudio.playAlert(state.settings.soundVolume);

    hud.updateHUDStatus('Grabbing', `${actionName}: Grabbing ${targetDisplay}...`, 'grabbing');
    const grabResult = await grab.grabSeatAndSave(section, data, isUpgrade, pairedSection, pairedData);

    if (grabResult.sessionExpired) {
      await handleSessionExpired('Save Verification');
      return { outcome: 'abort', advised };
    }

    if (grabResult.success) {
      const nextAdvised = grabResult.advised || pageUtils.getAdvisedList(grabResult.verifiedDoc || docContext);
      hud.updateGroupCard(gIndex, section, seatInfo, true, section);
      if (!grabResult.alreadyAdvised) {
        hud.addLogEntry(isUpgrade ? 'UPGRADE' : 'SAVED', `${targetDisplay} (${seatInfo.text}) verified in #advSlip!`);
        if (state.settings.soundEnabled) RDSAudio.playSuccess(state.settings.soundVolume);
        pageUtils.notifyExtension(`Course ${actionName}`, `Verified & secured ${targetDisplay}!`);
        if (grabResult.saved) {
          await stopMonitoring({
            userStopped: true,
            reason: `Saved ${targetDisplay} — monitoring stopped`
          });
          return { outcome: 'stopped_on_save', advised: nextAdvised };
        }
      }
      return { outcome: 'saved', advised: nextAdvised };
    }

    hud.addLogEntry('ERROR', `Save failed for ${targetDisplay}: ${grabResult.reason}`);
    if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
    return { outcome: 'failed', advised };
  }

  // Step 3: Evaluate one target group using pure RDSDecision engine and replay UI/actions
  function collectGroupRowMap(group, docContext) {
    const rowsBySection = {};
    for (const entry of (group.targetEntries || [])) {
      for (const sec of entry.sections) {
        if (!rowsBySection[sec]) {
          const data = pageUtils.getSectionRowData(sec, docContext);
          if (data) rowsBySection[sec] = data;
        }
        if (state.settings.autoPairLabs) {
          const counterpart = RDSParser.isLabCourse(sec)
            ? RDSParser.getTheoryCourse(sec)
            : RDSParser.getLabCourse(sec);
          if (counterpart && !rowsBySection[counterpart]) {
            const cData = pageUtils.getSectionRowData(counterpart, docContext);
            if (cData) rowsBySection[counterpart] = cData;
          }
        }
      }
    }
    return rowsBySection;
  }

  function clearNotifyCooldownForSection(section) {
    for (const key of Object.keys(state.lastNotifyOnlyAlert)) {
      if (key === section || key.startsWith(`${section} + `)) {
        delete state.lastNotifyOnlyAlert[key];
      }
    }
  }

  function replayDecisionEvents(gIndex, events) {
    for (const ev of events) {
      if (ev.type === 'unparseable' && state.lastUnparseableLog[ev.section] !== ev.seatText) {
        state.lastUnparseableLog[ev.section] = ev.seatText;
        hud.addLogEntry('ALERT', `Unrecognized seat text in ${ev.section}: "${ev.seatText}"`);
      } else if (ev.type === 'paired_unavailable') {
        console.log(`[RDS Assistant] ${ev.section} is open (${ev.seatInfo.text}) but paired co-requisite ${ev.pairedSection} is ${ev.pairedStatus}. Skipping.`);
      } else if (ev.type === 'clash') {
        hud.addLogEntry('CLASH', `${ev.section} clashes with ${ev.conflictingWith} (${ev.conflictingSlot})`);
        if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
      } else if (ev.type === 'paired_clash') {
        hud.addLogEntry('CLASH', `Paired ${ev.pairedSection} clashes with ${ev.conflictingWith} (${ev.conflictingSlot})`);
        if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
      } else if (ev.type === 'self_clash') {
        hud.addLogEntry('CLASH', `${ev.section} clashes with its own paired lab ${ev.pairedSection}`);
      } else if (ev.type === 'finals_block') {
        const msg = `${ev.section} and ${ev.conflictingWith} share a final-exam day`;
        const blockKey = `${ev.section}__${ev.conflictingWith}`;
        if (state.lastFinalsBlockLog[blockKey] !== msg) {
          state.lastFinalsBlockLog[blockKey] = msg;
          hud.addLogEntry('FINALS', `${msg} (blocked by settings)`);
          if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
        }
      } else if (ev.type === 'finals_warn') {
        hud.addLogEntry('FINALS', `${ev.section} and ${ev.conflictingWith} share a final-exam day`);
      } else if (ev.type === 'already_taken') {
        hud.updateGroupCard(gIndex, ev.heldSection, ev.seatInfo, true, ev.heldSection);
      }
    }
  }

  async function evaluateGroupTarget(group, gIndex, docContext, available, currentAdvised) {
    let advised = currentAdvised;
    const rowsBySection = collectGroupRowMap(group, docContext);

    const decision = RDSDecision.evaluateGroupDecision({
      group,
      available,
      advised,
      rowsBySection,
      settings: state.settings,
      knownLabBaseCourses: state.knownLabBaseCourses,
      knownTheoryBaseCourses: state.knownTheoryBaseCourses,
      parsedGroups: state.parsedGroups
    });

    group.saved = decision.heldSection || null;

    if (decision.action === 'hold') {
      const heldData = pageUtils.getSectionRowData(decision.heldSection, docContext);
      const heldSeatInfo = heldData
        ? RDSParser.parseSeats(heldData.seatText)
        : { text: 'Enrolled / Full', isOpen: false, valid: true };
      hud.updateGroupCard(gIndex, decision.heldSection, heldSeatInfo, true, decision.heldSection);
      return { advised, anyChange: false, notifyOnlyHit: null, aborted: false };
    }

    for (const sec of (decision.clearedSections || [])) {
      clearNotifyCooldownForSection(sec);
    }

    if (decision.action === 'all_hidden_full' && !decision.foundAnyRow && decision.heldIndex === -1) {
      for (const target of (group.targets || [])) {
        for (const key of Object.keys(state.lastNotifyOnlyAlert)) {
          if (RDSParser.matchesTargetRule(target, key.split(' + ')[0])) {
            delete state.lastNotifyOnlyAlert[key];
          }
        }
      }
      hud.updateGroupCardHiddenFull(gIndex);
      return { advised, anyChange: false, notifyOnlyHit: null, aborted: false };
    }

    replayDecisionEvents(gIndex, decision.events || []);

    if (decision.lastSeenSection && decision.lastSeenSeatInfo) {
      if (!decision.heldSection) {
        hud.updateGroupCard(gIndex, decision.lastSeenSection, decision.lastSeenSeatInfo, false, null);
      } else if (decision.lastSeenSeatInfo.isOpen) {
        hud.updateGroupCard(gIndex, decision.lastSeenSection, decision.lastSeenSeatInfo, false, decision.heldSection);
      }
    }

    let anyChange = false;
    let notifyOnlyHit = null;

    if (decision.action === 'grab' || decision.action === 'upgrade' || decision.action === 'notify') {
      const execResult = await executeOrNotifyTarget({
        gIndex,
        section: decision.section,
        data: decision.data,
        seatInfo: decision.seatInfo,
        heldSection: decision.heldSection,
        pairedSection: decision.pairedSection,
        pairedData: decision.pairedData,
        advised,
        docContext
      });
      advised = execResult.advised;

      if (execResult.outcome === 'abort' || execResult.outcome === 'stopped_on_save') {
        return { advised, anyChange: true, notifyOnlyHit: null, aborted: true };
      }
      if (execResult.outcome === 'notify') {
        notifyOnlyHit = execResult.notifyDisplay;
      } else if (execResult.outcome === 'saved') {
        group.saved = decision.section;
        anyChange = true;
      }
    }

    if (decision.heldIndex !== -1 && !anyChange) {
      const heldData = pageUtils.getSectionRowData(decision.heldSection, docContext);
      const heldSeatInfo = heldData
        ? RDSParser.parseSeats(heldData.seatText)
        : { text: 'Enrolled / Full', isOpen: false, valid: true };
      hud.updateGroupCard(gIndex, decision.heldSection, heldSeatInfo, true, decision.heldSection);
    }

    return { advised, anyChange, notifyOnlyHit, aborted: false };
  }

  // Step 5: Update HUD status, audio prompt, and schedule next poll / reload
  function finalizeMonitorCycle(notifyOnlyHit) {
    if (!state.isMonitoring) return;

    hud.syncAudioPrompt();

    const delay = RDSStorage.calculatePollDelayMs(state.settings.interval, state.settings.jitter, state.backoffFailures);
    const delaySec = (delay / 1000).toFixed(1);

    if (state.backoffFailures > 0) {
      hud.updateHUDStatus('Backoff', `Backoff #${state.backoffFailures} — retry in ${delaySec}s`, 'grabbing');
    } else if (notifyOnlyHit) {
      hud.updateHUDStatus('Open', `OPEN: ${notifyOnlyHit} — Notify Only`, 'grabbing');
    } else if (state.settings.reloadMode === 'hard') {
      hud.updateHUDStatus('Running', `Reloading page in ${delaySec}s...`, 'running');
    } else {
      hud.updateHUDStatus('Running', state.settings.autoGrab === false ? 'Monitoring (Notify Only)...' : 'Monitoring sections...', 'running');
    }

    if (state.settings.reloadMode === 'hard') {
      state.monitorTimer = setTimeout(() => {
        if (state.isMonitoring) window.location.reload();
      }, delay);
    } else {
      scheduleNextCheck(delay);
    }
  }

  async function runMonitorLoop() {
    if (!state.isMonitoring) return;

    await waitForAdvisingTableReady(8000);
    if (!state.isMonitoring) return;

    pageUtils.checkAdvisingWindowStatus();

    if (!pageUtils.isAdvisingOpen()) {
      hud.updateHUDStatus('Waiting', 'Advising window is CLOSED', 'paused');
      if (state.settings.autoRefreshOnClosed && state.isMonitoring) {
        startClosedCountdown();
        return;
      }
      if (state.isMonitoring) {
        scheduleNextCheck(15000);
      }
      return;
    }

    let notifyOnlyHit = null;

    try {
      const fetched = await fetchMonitorDocument();
      if (fetched.aborted || !state.isMonitoring) return;

      const docContext = fetched.docContext;
      pageUtils.checkAdvisingWindowStatus(docContext);
      if (!pageUtils.isAdvisingOpen(docContext)) {
        hud.updateHUDStatus('Waiting', 'Advising window is CLOSED', 'paused');
        if (state.settings.autoRefreshOnClosed && state.isMonitoring) {
          startClosedCountdown();
          return;
        }
        if (state.isMonitoring) {
          scheduleNextCheck(15000);
        }
        return;
      }

      const portal = readPortalState(docContext);
      let advised = portal.advised;
      let anyChange = false;

      for (let gIndex = 0; gIndex < portal.expandedGroups.length; gIndex++) {
        if (!state.isMonitoring) break;
        const evalResult = await evaluateGroupTarget(
          portal.expandedGroups[gIndex],
          gIndex,
          docContext,
          portal.available,
          advised
        );
        advised = evalResult.advised;
        if (evalResult.anyChange) anyChange = true;
        if (!notifyOnlyHit && evalResult.notifyOnlyHit) notifyOnlyHit = evalResult.notifyOnlyHit;
        if (evalResult.aborted) return;
      }

      if (anyChange && state.settings.autoGrab !== false) {
        hud.updateHUDStatus('Running', 'Monitoring sections...', 'running');
      }
    } catch (err) {
      state.backoffFailures = Math.min(state.backoffFailures + 1, 6);
      console.error('[RDS Assistant] Error in monitor cycle:', err);
      hud.addLogEntry('ERROR', err.message);
    }

    finalizeMonitorCycle(notifyOnlyHit);
  }

  function scheduleNextCheck(delayMs) {
    if (!state.isMonitoring) return;
    state.monitorTimer = setTimeout(() => {
      runMonitorLoop();
    }, delayMs);
  }

  function startClosedCountdown() {
    if (!state.isMonitoring) return;
    let remaining = state.settings.refreshDelayOnClosed || 30;
    const badge = document.getElementById('rds-slot-badge');

    if (state.refreshCountdownTimer) clearInterval(state.refreshCountdownTimer);
    state.refreshCountdownTimer = setInterval(() => {
      if (!state.isMonitoring) {
        clearInterval(state.refreshCountdownTimer);
        state.refreshCountdownTimer = null;
        return;
      }
      remaining--;
      if (badge) badge.textContent = `Window Closed (Reload in ${remaining}s)`;
      if (remaining <= 0) {
        clearInterval(state.refreshCountdownTimer);
        state.refreshCountdownTimer = null;
        if (state.isMonitoring) {
          window.location.reload();
        }
      }
    }, 1000);
  }

  RDSApp.monitor = {
    releaseMonitorLock,
    acquireMonitorLock,
    handleSessionExpired,
    startSessionHeartbeat,
    startMonitoring,
    stopMonitoring,
    runMonitorLoop,
    scheduleNextCheck,
    startClosedCountdown
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
