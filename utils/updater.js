/**
 * RDS Advising Assistant - Public GitHub Update Checker
 * Checks version.json on main and provides direct latest release ZIP link.
 */

(function (root) {
  'use strict';

  const UPDATE_FEED_URL = 'https://raw.githubusercontent.com/tzrahiq/nsu-advising-assistant/main/version.json';
  const DEFAULT_DOWNLOAD_URL = 'https://github.com/tzrahiq/nsu-advising-assistant/releases/latest/download/nsu-advising-assistant.zip';

  const RDSUpdater = {
    UPDATE_FEED_URL,
    DEFAULT_DOWNLOAD_URL,

    /**
     * Compare two semantic version strings (e.g. "1.2.0" vs "1.1.9").
     * Returns 1 if a > b, -1 if a < b, 0 if equal.
     */
    compareVersions(a, b) {
      const normalize = (v) => String(v || '0')
        .trim()
        .replace(/^v/i, '')
        .split('.')
        .map((n) => {
          const parsed = parseInt(n.replace(/\D.*$/, ''), 10);
          return Number.isFinite(parsed) ? parsed : 0;
        });

      const partsA = normalize(a);
      const partsB = normalize(b);
      const len = Math.max(partsA.length, partsB.length);

      for (let i = 0; i < len; i++) {
        const numA = partsA[i] || 0;
        const numB = partsB[i] || 0;
        if (numA > numB) return 1;
        if (numA < numB) return -1;
      }
      return 0;
    },

    /**
     * Fetch remote version metadata and compare against currentVersion.
     */
    async checkForUpdates(currentVersion, fetchFn = (typeof fetch !== 'undefined' ? fetch : null)) {
      if (!fetchFn) {
        return { error: 'fetch unavailable', updateAvailable: false, currentVersion };
      }

      const sep = UPDATE_FEED_URL.includes('?') ? '&' : '?';
      const url = `${UPDATE_FEED_URL}${sep}t=${Date.now()}`;
      const res = await fetchFn(url, { cache: 'no-store' });

      if (!res.ok) {
        throw new Error(`Update check failed (HTTP ${res.status})`);
      }

      const data = await res.json();
      const latestVersion = String(data.version || currentVersion || '0.0.0').trim();
      const updateAvailable = this.compareVersions(latestVersion, currentVersion) > 0;

      return {
        currentVersion,
        latestVersion,
        updateAvailable,
        notes: String(data.notes || ''),
        downloadUrl: String(data.downloadUrl || DEFAULT_DOWNLOAD_URL),
        releasePageUrl: String(data.releasePageUrl || 'https://github.com/tzrahiq/nsu-advising-assistant/releases/latest'),
        releasedAt: String(data.releasedAt || ''),
        checkedAt: Date.now()
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RDSUpdater;
  } else {
    root.RDSUpdater = RDSUpdater;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
