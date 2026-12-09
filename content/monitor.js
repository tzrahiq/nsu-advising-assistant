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

  // Step 3: Evaluate one target group in priority order
  async function evaluateGroupTarget(group, gIndex, docContext, available, currentAdvised) {
    let advised = currentAdvised;
    const targetEntries = group.targetEntries || [];
    let anyChange = false;
    let notifyOnlyHit = null;

    let { heldSection, heldIndex } = RDSParser.getHeldSectionForGroup(group, advised.sections);
    group.saved = heldSection;

    if (heldIndex === -1 && !state.settings.autoUpgrade) {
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

    if (heldIndex !== -1 && (!state.settings.autoUpgrade || group.type !== 'priority' || heldIndex === 0)) {
      const heldData = pageUtils.getSectionRowData(heldSection, docContext);
      const heldSeatInfo = heldData
        ? RDSParser.parseSeats(heldData.seatText)
        : { text: 'Enrolled / Full', isOpen: false, valid: true };
      hud.updateGroupCard(gIndex, heldSection, heldSeatInfo, true, heldSection);
      return { advised, anyChange, notifyOnlyHit, aborted: false };
    }

    const candidateSections = [];
    for (const entry of targetEntries) {
      if (heldIndex !== -1 && entry.targetIndex >= heldIndex) {
        break;
      }
      candidateSections.push(...entry.sections);
    }

    if (candidateSections.length === 0) {
      for (const target of group.targets) {
        for (const key of Object.keys(state.lastNotifyOnlyAlert)) {
          if (RDSParser.matchesTargetRule(target, key.split(' + ')[0])) {
            delete state.lastNotifyOnlyAlert[key];
          }
        }
      }
      hud.updateGroupCardHiddenFull(gIndex);
      return { advised, anyChange, notifyOnlyHit, aborted: false };
    }

    let foundAnyRow = false;

    for (let sIndex = 0; sIndex < candidateSections.length; sIndex++) {
      if (!state.isMonitoring) break;
      const section = candidateSections[sIndex];

      const data = pageUtils.getSectionRowData(section, docContext);
      if (!data) {
        for (const key of Object.keys(state.lastNotifyOnlyAlert)) {
          if (key === section || key.startsWith(`${section} + `)) {
            delete state.lastNotifyOnlyAlert[key];
          }
        }
        continue;
      }
      foundAnyRow = true;

      const seatInfo = RDSParser.parseSeats(data.seatText);
      if (!seatInfo.valid && data.seatText && state.lastUnparseableLog[section] !== data.seatText) {
        state.lastUnparseableLog[section] = data.seatText;
        hud.addLogEntry('ALERT', `Unrecognized seat text in ${section}: "${data.seatText}"`);
      }

      if (!heldSection) {
        hud.updateGroupCard(gIndex, section, seatInfo, false, null);
      } else if (seatInfo.isOpen) {
        hud.updateGroupCard(gIndex, section, seatInfo, false, heldSection);
      }

      if (!seatInfo.isOpen) {
        for (const key of Object.keys(state.lastNotifyOnlyAlert)) {
          if (key === section || key.startsWith(`${section} + `)) {
            delete state.lastNotifyOnlyAlert[key];
          }
        }
        continue;
      }

      let pairedSection = null;
      let pairedData = null;
      let pairedSeatInfo = null;

      if (state.settings.autoPairLabs) {
        const isLab = RDSParser.isLabCourse(section);
        const baseCourse = RDSParser.getBaseCourse(section);
        const counterpart = isLab ? RDSParser.getTheoryCourse(section) : RDSParser.getLabCourse(section);
        const counterpartCourse = RDSParser.getCourseOnly(counterpart);

        const counterpartKnown =
          available.includes(counterpart) ||
          available.some(s => RDSParser.getCourseOnly(s) === counterpartCourse) ||
          Array.from(advised.sections).some(s => RDSParser.getCourseOnly(s) === counterpartCourse) ||
          (!isLab && state.knownLabBaseCourses.has(baseCourse)) ||
          (isLab && state.knownTheoryBaseCourses.has(baseCourse)) ||
          state.parsedGroups.some(g => g.targets.some(t => RDSParser.getCourseOnly(t) === counterpartCourse));

        if (counterpartKnown) {
          pairedSection = counterpart;
          pairedData = pageUtils.getSectionRowData(pairedSection, docContext);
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

      const ignoreCourses = [
        RDSParser.getCourseOnly(section),
        RDSParser.getBaseCourse(section)
      ];
      if (pairedSection) {
        ignoreCourses.push(RDSParser.getCourseOnly(pairedSection));
        ignoreCourses.push(RDSParser.getBaseCourse(pairedSection));
      }

      const primaryClash = pageUtils.checkScheduleConflict(section, data.timeText, advised, ignoreCourses);
      if (primaryClash.hasConflict) {
        hud.addLogEntry('CLASH', `${section} clashes with ${primaryClash.conflictingWith} (${primaryClash.conflictingSlot})`);
        if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
        continue;
      }

      if (pairedSection && pairedData) {
        const pairedClash = pageUtils.checkScheduleConflict(pairedSection, pairedData.timeText, advised, ignoreCourses);
        if (pairedClash.hasConflict) {
          hud.addLogEntry('CLASH', `Paired ${pairedSection} clashes with ${pairedClash.conflictingWith} (${pairedClash.conflictingSlot})`);
          if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
          continue;
        }

        if (data.timeText && pairedData.timeText && RDSParser.hasTimeConflict(data.timeText, pairedData.timeText)) {
          hud.addLogEntry('CLASH', `${section} clashes with its own paired lab ${pairedSection}`);
          continue;
        }
      }

      const finalsEntries = [{ code: section, data }];
      if (pairedSection && pairedData) {
        finalsEntries.push({ code: pairedSection, data: pairedData });
      }
      let finalsBlocked = false;
      for (const fEntry of finalsEntries) {
        const finalsCheck = pageUtils.checkFinalsConflicts(fEntry.code, fEntry.data.timeText, advised, ignoreCourses);
        if (finalsCheck.hasConflict) {
          for (const clash of finalsCheck.conflicts) {
            const msg = `${fEntry.code} and ${clash.conflictingWith} share a final-exam day`;
            if (state.settings.blockSameDayFinals) {
              const blockKey = `${fEntry.code}__${clash.conflictingWith}`;
              if (state.lastFinalsBlockLog[blockKey] !== msg) {
                state.lastFinalsBlockLog[blockKey] = msg;
                hud.addLogEntry('FINALS', `${msg} (blocked by settings)`);
                if (state.settings.soundEnabled) RDSAudio.playFail(state.settings.soundVolume);
              }
              finalsBlocked = true;
            } else {
              hud.addLogEntry('FINALS', msg);
            }
          }
        }
      }
      if (finalsBlocked) {
        continue;
      }

      if (!state.isMonitoring) break;

      const takenCheck = RDSParser.shouldSkipAlreadyTaken(section, group, advised.sections, state.settings.autoUpgrade);
      if (takenCheck.skip) {
        hud.updateGroupCard(gIndex, takenCheck.heldSection || section, seatInfo, true, takenCheck.heldSection || section);
        continue;
      }

      const execResult = await executeOrNotifyTarget({
        gIndex,
        section,
        data,
        seatInfo,
        heldSection,
        pairedSection,
        pairedData,
        advised,
        docContext
      });
      advised = execResult.advised;

      if (execResult.outcome === 'abort' || execResult.outcome === 'stopped_on_save') {
        return { advised, anyChange: true, notifyOnlyHit, aborted: true };
      }
      if (execResult.outcome === 'notify') {
        if (!notifyOnlyHit) notifyOnlyHit = execResult.notifyDisplay;
        continue;
      }
      if (execResult.outcome === 'saved') {
        group.saved = section;
        anyChange = true;
        break;
      }
    }

    if (!foundAnyRow && heldIndex === -1) {
      hud.updateGroupCardHiddenFull(gIndex);
    } else if (heldIndex !== -1) {
      const heldData = pageUtils.getSectionRowData(heldSection, docContext);
      const heldSeatInfo = heldData
        ? RDSParser.parseSeats(heldData.seatText)
        : { text: 'Enrolled / Full', isOpen: false, valid: true };
      hud.updateGroupCard(gIndex, heldSection, heldSeatInfo, true, heldSection);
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
