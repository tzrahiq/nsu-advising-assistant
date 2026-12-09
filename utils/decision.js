/**
 * RDS Advising Assistant - Pure Advising Decision & Table Extraction Helpers
 * Keeps seat-selection, swap conflict detection, lab pairing, and HTML table parsing
 * pure and testable in Node without Chrome or a live browser DOM.
 */

(function (root) {
  'use strict';

  const Parser = root.RDSParser || (typeof require === 'function' ? require('./parser.js') : null);
  const Finals = root.RDSFinals || (typeof require === 'function' ? require('./finals.js') : null);

  function decodeHtmlEntities(str) {
    return String(str || '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
  }

  function stripTags(html) {
    return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Parse saved advising table HTML into a minimal queryable structure
   * compatible with getAvailableSections and parseAdvisedSlip in Node tests.
   */
  function parseTableHtmlToRows(htmlText, tableId) {
    const html = String(htmlText || '');
    const tableIdRegex = new RegExp(`<table[^>]*\\bid=["']?${tableId}["']?[^>]*>([\\s\\S]*?)<\\/table>`, 'i');
    const tableMatch = html.match(tableIdRegex);
    let scopeHtml = '';
    if (tableMatch) {
      scopeHtml = tableMatch[1];
    } else {
      const containerRegex = new RegExp(`id=["']?${tableId}["']?[^>]*>[\\s\\S]*?<table[^>]*>([\\s\\S]*?)<\\/table>`, 'i');
      const containerMatch = html.match(containerRegex);
      scopeHtml = containerMatch ? containerMatch[1] : html;
    }
    const rows = [];
    const trRegex = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
    let trMatch;
    while ((trMatch = trRegex.exec(scopeHtml)) !== null) {
      const attrs = trMatch[1] || '';
      const inner = trMatch[2] || '';
      if (/<tr\b/i.test(inner)) continue; // Ignore outer wrapper rows
      const idAttrMatch = attrs.match(/\bid\s*=\s*["']?([^"'\s>]+)/i);
      const cells = [];
      const tdRegex = /<td\b([^>]*)>([\s\S]*?)<\/td>/gi;
      let tdMatch;
      while ((tdMatch = tdRegex.exec(inner)) !== null) {
        const tdAttrs = tdMatch[1] || '';
        const onclickMatch = tdAttrs.match(/\bonclick\s*=\s*("([^"]*)"|'([^']*)')/i);
        cells.push({
          textContent: stripTags(tdMatch[2]),
          onclick: onclickMatch ? (onclickMatch[2] || onclickMatch[3] || '') : ''
        });
      }
      rows.push({
        id: idAttrMatch ? idAttrMatch[1] : '',
        textContent: stripTags(inner),
        cells
      });
    }
    return rows;
  }

  /**
   * Extract normalized offered section codes from either a browser Document/Element
   * or parsed row array from parseTableHtmlToRows.
   */
  function getAvailableSections(rootDoc) {
    const sections = new Set();
    if (!rootDoc) return [];

    if (typeof rootDoc.querySelectorAll === 'function') {
      const clistRows = rootDoc.querySelectorAll("tr[id^='clist'], [id^='clist']");
      clistRows.forEach(r => {
        const firstCell = r.querySelector('td');
        const cellText = (firstCell ? firstCell.textContent : r.textContent || '').trim();
        const match = cellText.match(/\b([A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+)\b/);
        if (match) {
          sections.add(Parser.normalizeSection(match[1]));
        }
      });

      const cells = rootDoc.querySelectorAll('#courseList td, td');
      cells.forEach(c => {
        const text = (c.textContent || '').trim();
        if (/^[A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+$/.test(text)) {
          sections.add(Parser.normalizeSection(text));
        }
      });
      return Array.from(sections);
    }

    if (Array.isArray(rootDoc.rows)) {
      rootDoc.rows.forEach(r => {
        if (r.id && /^clist/i.test(r.id)) {
          const firstCell = r.cells && r.cells[0];
          const cellText = (firstCell ? firstCell.textContent : r.textContent || '').trim();
          const match = cellText.match(/\b([A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+)\b/);
          if (match) {
            sections.add(Parser.normalizeSection(match[1]));
          }
        }
        (r.cells || []).forEach(c => {
          const text = (c.textContent || '').trim();
          if (/^[A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+$/.test(text)) {
            sections.add(Parser.normalizeSection(text));
          }
        });
      });
    }

    return Array.from(sections);
  }

  /**
   * Parse course rows from an HTML fixture string using the exact getAvailableSections logic.
   */
  function getAvailableSectionsFromHtml(htmlText) {
    const rows = parseTableHtmlToRows(htmlText, 'courseList');
    const sections = getAvailableSections({ rows });
    const rowMap = {};
    for (const r of rows) {
      if (!r.cells || r.cells.length < 2) continue;
      const match = (r.cells[0].textContent || '').match(/\b([A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+)\b/);
      if (match) {
        const code = Parser.normalizeSection(match[1]);
        rowMap[code] = {
          seatText: (r.cells[1].textContent || '').trim(),
          onclick: r.cells[0].onclick || '',
          timeText: (r.cells[2] ? r.cells[2].textContent : '').trim()
        };
      }
    }
    return { sections, rowsBySection: rowMap };
  }

  function rowCellMatchesSection(cellText, targetSection) {
    if (!cellText || !targetSection) return false;
    const normTarget = Parser.normalizeSection(targetSection);
    if (!normTarget) return false;
    const matches = String(cellText).match(/\b([A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+)\b/g);
    if (!matches || matches.length === 0) {
      return Parser.normalizeSection(cellText) === normTarget;
    }
    return matches.some((m) => Parser.normalizeSection(m) === normTarget);
  }

  function parseAdvisedSlipFromHtml(htmlText) {
    const rows = parseTableHtmlToRows(htmlText, 'advSlip');
    const result = {
      sections: new Set(),
      courses: new Set(),
      items: [],
      timeSlots: []
    };

    for (const r of rows) {
      if (!r.cells || r.cells.length < 2) continue;
      const matches = (r.textContent || '').match(/([A-Za-z]{2,5}\s*\d{3}[A-Za-z0-9]*\s*\.\s*\d+)/g);
      if (!matches) continue;
      const timeText = r.cells.length >= 3 ? (r.cells[2].textContent || '').trim() : '';
      if (timeText) result.timeSlots.push(timeText);
      for (const rawMatch of matches) {
        const fullCode = Parser.normalizeSection(rawMatch);
        const course = Parser.getCourseOnly(fullCode);
        const baseCourse = Parser.getBaseCourse(fullCode);
        result.sections.add(fullCode);
        result.courses.add(course);
        result.items.push({ fullCode, course, baseCourse, timeText });
      }
    }
    return result;
  }

  /**
   * Checks if candidateSection clashes with already advised courses across all time slots,
   * ignoring any courses being swapped (same course, same lab family, or ignoreCourses).
   */
  function checkScheduleConflict(candidateSection, candidateTimeText, advised, ignoreCourses = []) {
    if (!candidateTimeText) return { hasConflict: false };
    const targetSlots = Parser.parseTimeSlots(candidateTimeText);
    if (!targetSlots.length) return { hasConflict: false };

    const targetCourse = Parser.getCourseOnly(candidateSection);
    const targetBase = Parser.getBaseCourse(candidateSection);
    const items = advised && Array.isArray(advised.items) ? advised.items : [];

    for (const item of items) {
      if (item.fullCode === candidateSection) continue;

      if (
        item.course === targetCourse ||
        item.baseCourse === targetBase ||
        ignoreCourses.includes(item.course) ||
        ignoreCourses.includes(item.baseCourse)
      ) {
        continue;
      }

      if (item.timeText && Parser.hasTimeConflict(targetSlots, item.timeText)) {
        return {
          hasConflict: true,
          conflictingWith: item.fullCode,
          conflictingSlot: item.timeText
        };
      }
    }

    return { hasConflict: false };
  }

  /**
   * Pure decision engine for evaluating a single target group against current portal data.
   * Returns a plain action descriptor without performing DOM mutations or Chrome calls.
   */
  function evaluateGroupDecision({
    group,
    available = [],
    advised = { sections: new Set(), items: [] },
    rowsBySection = {},
    settings = {},
    knownLabBaseCourses = new Set(),
    knownTheoryBaseCourses = new Set(),
    parsedGroups = []
  }) {
    const advisedSections = advised.sections instanceof Set
      ? advised.sections
      : new Set(advised.sections || []);
    const advisedItems = Array.isArray(advised.items) ? advised.items : [];
    const labSet = knownLabBaseCourses instanceof Set
      ? knownLabBaseCourses
      : new Set(knownLabBaseCourses || []);
    const theorySet = knownTheoryBaseCourses instanceof Set
      ? knownTheoryBaseCourses
      : new Set(knownTheoryBaseCourses || []);

    const events = [];
    const clearedSections = [];

    let { heldSection, heldIndex } = Parser.getHeldSectionForGroup(group, advisedSections);

    if (heldIndex === -1 && !settings.autoUpgrade) {
      for (const target of (group.targets || [])) {
        const rule = Parser.parseTargetRule(target);
        if (!rule) continue;
        const existing = Array.from(advisedSections).find(s => Parser.getCourseOnly(s) === rule.course);
        if (existing) {
          heldSection = existing;
          heldIndex = 0;
          break;
        }
      }
    }

    if (heldIndex !== -1 && (!settings.autoUpgrade || group.type !== 'priority' || heldIndex === 0)) {
      return {
        action: 'hold',
        heldSection,
        heldIndex,
        events,
        clearedSections,
        foundAnyRow: Boolean(rowsBySection[heldSection])
      };
    }

    const candidateSections = [];
    for (const entry of (group.targetEntries || [])) {
      if (heldIndex !== -1 && entry.targetIndex >= heldIndex) {
        break;
      }
      candidateSections.push(...entry.sections);
    }

    if (candidateSections.length === 0) {
      return {
        action: 'all_hidden_full',
        heldSection: null,
        heldIndex: -1,
        events,
        clearedSections,
        foundAnyRow: false
      };
    }

    let foundAnyRow = false;
    let lastSeenSection = null;
    let lastSeenSeatInfo = null;

    for (let sIndex = 0; sIndex < candidateSections.length; sIndex++) {
      const section = candidateSections[sIndex];
      const data = rowsBySection[section] || null;
      if (!data) {
        clearedSections.push(section);
        continue;
      }
      foundAnyRow = true;

      const seatInfo = Parser.parseSeats(data.seatText);
      if (!seatInfo.valid && data.seatText) {
        events.push({ type: 'unparseable', section, seatText: data.seatText });
      }

      lastSeenSection = section;
      lastSeenSeatInfo = seatInfo;

      if (!seatInfo.isOpen) {
        clearedSections.push(section);
        continue;
      }

      let pairedSection = null;
      let pairedData = null;
      let pairedSeatInfo = null;

      if (settings.autoPairLabs) {
        const isLab = Parser.isLabCourse(section);
        const baseCourse = Parser.getBaseCourse(section);
        const counterpart = isLab ? Parser.getTheoryCourse(section) : Parser.getLabCourse(section);
        const counterpartCourse = Parser.getCourseOnly(counterpart);

        const counterpartKnown =
          available.includes(counterpart) ||
          available.some(s => Parser.getCourseOnly(s) === counterpartCourse) ||
          Array.from(advisedSections).some(s => Parser.getCourseOnly(s) === counterpartCourse) ||
          (!isLab && labSet.has(baseCourse)) ||
          (isLab && theorySet.has(baseCourse)) ||
          parsedGroups.some(g => (g.targets || []).some(t => Parser.getCourseOnly(t) === counterpartCourse));

        if (counterpartKnown) {
          pairedSection = counterpart;
          pairedData = rowsBySection[pairedSection] || null;
          if (pairedData) {
            pairedSeatInfo = Parser.parseSeats(pairedData.seatText);
          }
        }
      }

      if (pairedSection && (!pairedData || !pairedSeatInfo || !pairedSeatInfo.isOpen)) {
        events.push({
          type: 'paired_unavailable',
          section,
          seatInfo,
          pairedSection,
          pairedStatus: pairedSeatInfo ? pairedSeatInfo.text : 'Full / Hidden'
        });
        continue;
      }

      const ignoreCourses = [
        Parser.getCourseOnly(section),
        Parser.getBaseCourse(section)
      ];
      if (pairedSection) {
        ignoreCourses.push(Parser.getCourseOnly(pairedSection));
        ignoreCourses.push(Parser.getBaseCourse(pairedSection));
      }

      const primaryClash = checkScheduleConflict(section, data.timeText, { items: advisedItems }, ignoreCourses);
      if (primaryClash.hasConflict) {
        events.push({
          type: 'clash',
          section,
          conflictingWith: primaryClash.conflictingWith,
          conflictingSlot: primaryClash.conflictingSlot
        });
        continue;
      }

      if (pairedSection && pairedData) {
        const pairedClash = checkScheduleConflict(pairedSection, pairedData.timeText, { items: advisedItems }, ignoreCourses);
        if (pairedClash.hasConflict) {
          events.push({
            type: 'paired_clash',
            section,
            pairedSection,
            conflictingWith: pairedClash.conflictingWith,
            conflictingSlot: pairedClash.conflictingSlot
          });
          continue;
        }

        if (data.timeText && pairedData.timeText && Parser.hasTimeConflict(data.timeText, pairedData.timeText)) {
          events.push({
            type: 'self_clash',
            section,
            pairedSection
          });
          continue;
        }
      }

      let finalsBlocked = false;
      if (Finals) {
        const finalsEntries = [{ code: section, data }];
        if (pairedSection && pairedData) {
          finalsEntries.push({ code: pairedSection, data: pairedData });
        }
        for (const fEntry of finalsEntries) {
          const finalsCheck = Finals.findFinalsConflicts(fEntry.code, fEntry.data.timeText, advisedItems, ignoreCourses);
          if (finalsCheck.hasConflict) {
            for (const clash of finalsCheck.conflicts) {
              if (settings.blockSameDayFinals) {
                events.push({
                  type: 'finals_block',
                  section: fEntry.code,
                  conflictingWith: clash.conflictingWith
                });
                finalsBlocked = true;
              } else {
                events.push({
                  type: 'finals_warn',
                  section: fEntry.code,
                  conflictingWith: clash.conflictingWith
                });
              }
            }
          }
        }
      }
      if (finalsBlocked) {
        continue;
      }

      const takenCheck = Parser.shouldSkipAlreadyTaken(section, group, advisedSections, settings.autoUpgrade);
      if (takenCheck.skip) {
        events.push({
          type: 'already_taken',
          section,
          heldSection: takenCheck.heldSection || section,
          seatInfo
        });
        continue;
      }

      const action = settings.autoGrab === false
        ? 'notify'
        : (heldSection ? 'upgrade' : 'grab');

      return {
        action,
        section,
        data,
        seatInfo,
        heldSection,
        heldIndex,
        pairedSection,
        pairedData,
        pairedSeatInfo,
        events,
        clearedSections,
        foundAnyRow,
        lastSeenSection,
        lastSeenSeatInfo
      };
    }

    return {
      action: (!foundAnyRow && heldIndex === -1) ? 'all_hidden_full' : 'wait',
      heldSection,
      heldIndex,
      events,
      clearedSections,
      foundAnyRow,
      lastSeenSection,
      lastSeenSeatInfo
    };
  }

  const RDSDecision = {
    rowCellMatchesSection,
    parseTableHtmlToRows,
    getAvailableSections,
    getAvailableSectionsFromHtml,
    parseAdvisedSlipFromHtml,
    checkScheduleConflict,
    evaluateGroupDecision
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RDSDecision;
  } else {
    root.RDSDecision = RDSDecision;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
