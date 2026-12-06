/**
 * RDS Advising Assistant - Final Exam Day Conflict Detector
 *
 * NSU standard class slots (by start time):
 *   1: 08:00 AM - 09:30 AM
 *   2: 09:40 AM - 11:10 AM
 *   3: 11:20 AM - 12:50 PM
 *   4: 01:00 PM - 02:30 PM
 *   5: 02:40 PM - 04:10 PM
 *   6: 04:20 PM - 05:50 PM
 *   7: 06:00 PM - 07:30 PM
 *
 * Alternating slots share the same final exam day:
 *   Group A: slots 1, 3, 5, 7 (08:00, 11:20, 02:40, 06:00)
 *   Group B: slots 2, 4, 6    (09:40, 01:00, 04:20)
 *
 * Labs (course code ending in 'L', via RDSParser.isLabCourse) are exempt.
 */

(function (root) {
  'use strict';

  const ParserRef = (typeof require === 'function' && typeof module !== 'undefined')
    ? require('./parser.js')
    : root.RDSParser;

  /**
   * Explicit lookup config for NSU class slots and final-exam day groups.
   * Edit this single object to adjust slot timings, group assignments, or day-pattern rules.
   */
  const FINAL_EXAM_CONFIG = {
    // Canonical start time in minutes from midnight for slots 1..7
    slotStartMinutes: {
      1: 8 * 60 + 0,   // 08:00 AM
      2: 9 * 60 + 40,  // 09:40 AM
      3: 11 * 60 + 20, // 11:20 AM
      4: 13 * 60 + 0,  // 01:00 PM
      5: 14 * 60 + 40, // 02:40 PM
      6: 16 * 60 + 20, // 04:20 PM
      7: 18 * 60 + 0   // 06:00 PM
    },
    // Slot -> Final Exam Group mapping
    slotToGroup: {
      1: 'A',
      2: 'B',
      3: 'A',
      4: 'B',
      5: 'A',
      6: 'B',
      7: 'A'
    },
    // NSU assigns separate exam dates per class-day cluster (RA, ST, MW) and slot parity
    dayClusterMap: {
      S: 'ST',
      T: 'ST',
      M: 'MW',
      W: 'MW',
      R: 'RA',
      A: 'RA',
      F: 'F'
    },
    considerDayPattern: true
  };

  // Reverse index from start-time minutes -> slot index (built once from FINAL_EXAM_CONFIG)
  const START_MINUTES_TO_SLOT = Object.entries(FINAL_EXAM_CONFIG.slotStartMinutes).reduce((acc, [idx, mins]) => {
    acc[mins] = Number(idx);
    return acc;
  }, {});

  const VALID_DAY_CODES = ['S', 'M', 'T', 'W', 'R', 'A', 'F'];

  /**
   * Normalize start time text (e.g. "8:00 AM", "08:00  AM") into minutes from midnight,
   * or null if no valid time token is found.
   */
  function parseStartMinutes(timeText) {
    if (typeof timeText !== 'string') return null;
    const match = timeText.trim().match(/(\d{1,2})\s*:\s*(\d{2})\s*(AM|PM)/i);
    if (!match) return null;

    let hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    const period = match[3].toUpperCase();

    if (Number.isNaN(hours) || Number.isNaN(minutes) || hours < 1 || hours > 12 || minutes < 0 || minutes > 59) {
      return null;
    }

    if (period === 'PM' && hours < 12) hours += 12;
    if (period === 'AM' && hours === 12) hours = 0;

    return hours * 60 + minutes;
  }

  /**
   * Extract day codes (if present) from the start of a single slot string.
   */
  function extractDaysFromSegment(segment) {
    if (typeof segment !== 'string') return [];
    const m = segment.trim().match(/^([A-Za-z]+)\s+\d/);
    if (!m) return [];
    const days = [];
    for (const ch of m[1].toUpperCase()) {
      if (VALID_DAY_CODES.includes(ch) && !days.includes(ch)) {
        days.push(ch);
      }
    }
    return days;
  }

  /**
   * Map a time string like "ST 08:00 AM - 09:30 AM" or "8:00 AM" to slot 1..7.
   * Returns null and logs a warning for non-empty strings that match no known slot.
   */
  function getSlotIndex(timeText) {
    if (timeText === null || timeText === undefined || typeof timeText !== 'string') {
      return null;
    }
    const trimmed = timeText.trim();
    if (!trimmed) {
      return null;
    }

    const startMin = parseStartMinutes(trimmed);
    if (startMin === null) {
      console.warn('[RDSFinals] Unparseable time slot:', trimmed);
      return null;
    }

    const slotIndex = START_MINUTES_TO_SLOT[startMin];
    if (!slotIndex) {
      console.warn('[RDSFinals] Unknown NSU slot start time:', trimmed);
      return null;
    }

    return slotIndex;
  }

  /**
   * Map slot index (1..7) to its final-exam group ('A' | 'B') using FINAL_EXAM_CONFIG.
   */
  function getFinalGroup(slotIndex) {
    if (slotIndex === null || slotIndex === undefined) return null;
    return FINAL_EXAM_CONFIG.slotToGroup[slotIndex] || null;
  }

  /**
   * Parse single or multi-slot time strings (e.g. "S 08:00 AM - 09:30 AM, T 10:00 AM - 11:30 AM")
   * into an array of { slotIndex, group, days, raw } for all recognized slots.
   */
  function parseFinalsSlots(timeText) {
    if (typeof timeText !== 'string' || !timeText.trim()) {
      return [];
    }

    const segments = timeText.split(/[,;]+/).map(s => s.trim()).filter(Boolean);
    const parsed = [];

    for (const seg of segments) {
      const slotIndex = getSlotIndex(seg);
      if (slotIndex === null) continue;
      const group = getFinalGroup(slotIndex);
      if (!group) continue;
      parsed.push({
        slotIndex,
        group,
        days: extractDaysFromSegment(seg),
        raw: seg
      });
    }

    return parsed;
  }

  /**
   * Canonicalize day pattern into its NSU final-exam day cluster ('ST', 'MW', 'RA', 'F', or sorted codes).
   */
  function normalizeDayKey(days) {
    if (!Array.isArray(days) || days.length === 0) return '';
    const clusters = new Set(days.map(d => FINAL_EXAM_CONFIG.dayClusterMap[d] || d));
    return Array.from(clusters).sort().join('+');
  }

  /**
   * Return true iff neither course is a lab (via RDSParser.isLabCourse) and
   * at least one pair of their time slots share the same final-exam date
   * (same day cluster RA/ST/MW and same slot group A/B).
   *
   * @param {string} courseA
   * @param {string} timeTextA
   * @param {string} courseB
   * @param {string} timeTextB
   * @param {{ considerDayPattern?: boolean }} [options]
   */
  function haveSameDayFinals(courseA, timeTextA, courseB, timeTextB, options = {}) {
    if (!courseA || !courseB) return false;
    if (!ParserRef || typeof ParserRef.isLabCourse !== 'function') {
      throw new Error('RDSParser.isLabCourse is required for RDSFinals.haveSameDayFinals');
    }

    // Lab exemption lives inside this function so no caller can overlook it
    if (ParserRef.isLabCourse(courseA) || ParserRef.isLabCourse(courseB)) {
      return false;
    }

    const slotsA = parseFinalsSlots(timeTextA);
    const slotsB = parseFinalsSlots(timeTextB);
    if (slotsA.length === 0 || slotsB.length === 0) {
      return false;
    }

    const useDayPattern = options && typeof options.considerDayPattern === 'boolean'
      ? options.considerDayPattern
      : FINAL_EXAM_CONFIG.considerDayPattern;

    for (const slotA of slotsA) {
      for (const slotB of slotsB) {
        if (slotA.group === slotB.group) {
          if (useDayPattern) {
            const dayKeyA = normalizeDayKey(slotA.days);
            const dayKeyB = normalizeDayKey(slotB.days);
            if (dayKeyA && dayKeyB && dayKeyA !== dayKeyB) {
              continue;
            }
          }
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Evaluate a candidate section against currently advised items (#advSlip) for final-exam day sharing.
   * Ignores labs and same-course/same-family swaps cleanly.
   */
  function findFinalsConflicts(candidateSection, candidateTimeText, advisedItems = [], ignoreCourses = [], options = {}) {
    if (!candidateSection || !candidateTimeText || !Array.isArray(advisedItems) || advisedItems.length === 0) {
      return { hasConflict: false, conflictingWith: null, conflicts: [] };
    }

    if (ParserRef.isLabCourse(candidateSection)) {
      return { hasConflict: false, conflictingWith: null, conflicts: [] };
    }

    const normCandidate = ParserRef.cleanCode(candidateSection);
    const targetCourse = ParserRef.getCourseOnly(normCandidate);
    const targetBase = ParserRef.getBaseCourse(normCandidate);
    const ignoreSet = new Set((ignoreCourses || []).map(c => ParserRef.getCourseOnly(c)));
    const conflicts = [];

    for (const item of advisedItems) {
      if (!item || !item.fullCode) continue;
      const itemFull = ParserRef.cleanCode(item.fullCode);
      if (itemFull === normCandidate) continue;

      const itemCourse = item.course || ParserRef.getCourseOnly(itemFull);
      const itemBase = item.baseCourse || ParserRef.getBaseCourse(itemFull);
      if (
        itemCourse === targetCourse ||
        itemBase === targetBase ||
        ignoreSet.has(itemCourse) ||
        ignoreSet.has(itemBase)
      ) {
        continue;
      }

      if (item.timeText && haveSameDayFinals(normCandidate, candidateTimeText, itemFull, item.timeText, options)) {
        conflicts.push({
          conflictingWith: itemFull,
          conflictingSlot: item.timeText
        });
      }
    }

    return {
      hasConflict: conflicts.length > 0,
      conflictingWith: conflicts.length > 0 ? conflicts[0].conflictingWith : null,
      conflicts
    };
  }

  const RDSFinals = {
    FINAL_EXAM_CONFIG,
    getSlotIndex,
    getFinalGroup,
    parseFinalsSlots,
    haveSameDayFinals,
    findFinalsConflicts
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RDSFinals;
  } else {
    root.RDSFinals = RDSFinals;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
