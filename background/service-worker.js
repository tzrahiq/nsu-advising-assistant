/**
 * RDS Advising Assistant - Background Service Worker (Manifest V3)
 * Handles notifications, badge updates, portal tab navigation, and update checking.
 */

importScripts('../utils/updater.js');

const UPDATE_ALARM_NAME = 'rds_check_updates';

async function runUpdateCheck(notifyUser = true) {
  try {
    const manifest = chrome.runtime.getManifest();
    const info = await RDSUpdater.checkForUpdates(manifest.version);
    await chrome.storage.local.set({ rds_update_info: info });

    if (info.updateAvailable) {
      const stateRes = await chrome.storage.local.get(['rds_monitoring_state', 'rds_notified_version']);
      const monState = stateRes.rds_monitoring_state;
      if (!monState || !monState.isRunning) {
        await chrome.action.setBadgeText({ text: 'UPD' });
        await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
      }

      if (notifyUser && stateRes.rds_notified_version !== info.latestVersion) {
        await chrome.storage.local.set({ rds_notified_version: info.latestVersion });
        const iconUrl = chrome.runtime.getURL('icons/icon-128.png');
        chrome.notifications.create({
          type: 'basic',
          iconUrl,
          title: `RDS Assistant Update v${info.latestVersion}`,
          message: info.notes || 'A new update is ready. Click the extension popup to download.',
          priority: 1
        });
      }
    }
    return info;
  } catch (err) {
    console.warn('[Service Worker] Update check warning:', err.message);
    return { error: err.message, updateAvailable: false };
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  console.log('[RDS Assistant] Installed/Updated:', details.reason);
  await chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
  chrome.alarms.create(UPDATE_ALARM_NAME, { periodInMinutes: 360 });
  runUpdateCheck(details.reason !== 'install');
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(UPDATE_ALARM_NAME, { periodInMinutes: 360 });
  runUpdateCheck(true);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM_NAME) {
    runUpdateCheck(true);
  }
});

// Handle incoming messages from content scripts and popups
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      if (request.action === 'UPDATE_BADGE') {
        const text = request.text || '';
        await chrome.action.setBadgeText({ text });
        if (request.color) {
          await chrome.action.setBadgeBackgroundColor({ color: request.color });
        }
        sendResponse({ success: true });
        return;
      }

      if (request.action === 'SHOW_NOTIFICATION') {
        const iconUrl = chrome.runtime.getURL('icons/icon-128.png');
        chrome.notifications.create({
          type: 'basic',
          iconUrl: iconUrl,
          title: request.title || 'RDS Advising Assistant',
          message: request.message || 'Seat status updated',
          priority: 2
        });
        sendResponse({ success: true });
        return;
      }

      if (request.action === 'OPEN_SETTINGS') {
        chrome.runtime.openOptionsPage();
        sendResponse({ success: true });
        return;
      }

      if (request.action === 'CHECK_UPDATES') {
        const info = await runUpdateCheck(false);
        sendResponse(info);
        return;
      }

      if (request.action === 'RELOAD_EXTENSION') {
        sendResponse({ reloading: true });
        setTimeout(() => {
          chrome.runtime.reload();
        }, 100);
        return;
      }

      if (request.action === 'OPEN_PORTAL') {
        const defaultUrl = 'https://advising.northsouth.edu/students/advising';
        const tabs = await chrome.tabs.query({
          url: ['https://advising.northsouth.edu/*', 'https://rds3.northsouth.edu/*']
        });
        if (tabs.length > 0) {
          const preferred = tabs.find(t => t.url && t.url.includes('/students/advising')) ||
                            tabs.find(t => t.url && t.url.includes('advising.northsouth.edu')) ||
                            tabs[0];
          const origin = preferred.url ? new URL(preferred.url).origin : 'https://advising.northsouth.edu';
          const targetUrl = `${origin}/students/advising`;
          await chrome.tabs.update(preferred.id, {
            active: true,
            url: preferred.url && preferred.url.includes('/students/advising') ? preferred.url : targetUrl
          });
          if (preferred.windowId) {
            await chrome.windows.update(preferred.windowId, { focused: true });
          }
        } else {
          await chrome.tabs.create({ url: defaultUrl });
        }
        sendResponse({ success: true });
        return;
      }

      sendResponse({ status: 'unknown_action' });
    } catch (err) {
      console.error('[Service Worker] Error handling message:', err);
      sendResponse({ error: err.message });
    }
  })();

  return true; // Keep channel open for async response
});

