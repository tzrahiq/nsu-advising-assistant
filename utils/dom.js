/**
 * RDS Advising Assistant - Shared DOM Utilities
 */

(function (root) {
  'use strict';

  function escapeHTML(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const RDSDom = {
    escapeHTML
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RDSDom;
  } else {
    root.RDSDom = RDSDom;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
