/**
 * RDS Advising Assistant - Target Parser & Schedule Evaluator
 * Supports exact sections, course-wide matching, exclusions, priority chains,
 * and Theory + Lab co-requisite pairing (e.g. CSE215 + CSE215L).
 */

(function (root) {
  'use strict';

  const RDSParser = {
    /**
     * Clean and normalize code string to strict uppercase.
     */
    cleanCode(str) {
      if (!str) return '';
      return str.trim().toUpperCase().replace(/\s+/g, ' ');
    },

    /**
     * Normalize a section code removing any spaces (e.g. "CSE 215.3" -> "CSE215.3").
     */
    normalizeSection(str) {
      if (!str) return '';
      return str.trim().toUpperCase().replace(/\s+/g, '');
    },

    /**
     * Extract only the course part without section dot.
     * e.g. "CSE215.3" -> "CSE215", "CSE215L.3" -> "CSE215L", "MAT120" -> "MAT120"
     */
    getCourseOnly(str) {
      if (!str) return '';
      const clean = this.cleanCode(str);
      return clean.split('.')[0].trim();
    },

    /**
     * Check if a course is a lab course (ends with 'L', e.g. CSE215L, EEE141L).
     */
    isLabCourse(str) {
      if (!str) return false;
      const course = this.getCourseOnly(str);
      // Matches courses like CSE215L, BIO103L, EEE141L, PHY107L (at least 3 letters, digits, ending in L)
      return /^[A-Z]{3,4}\d{3}L$/.test(course);
    },

    /**
     * Get the base theory course name (strips trailing 'L' if it is a lab).
     * e.g. "CSE215L.3" -> "CSE215", "CSE215.3" -> "CSE215"
     */
    getBaseCourse(str) {
      if (!str) return '';
      const course = this.getCourseOnly(str);
      if (this.isLabCourse(course)) {
        return course.slice(0, -1);
      }
      return course;
    },

    /**
     * Get matching Lab course code.
     * e.g. "CSE215.3" -> "CSE215L.3", "CSE215" -> "CSE215L"
     */
    getLabCourse(str) {
      if (!str) return '';
      const clean = this.cleanCode(str);
      if (clean.includes('.')) {
        const [c, s] = clean.split('.');
        const base = this.isLabCourse(c) ? c : `${c}L`;
        return `${base}.${s}`;
      }
      return this.isLabCourse(clean) ? clean : `${clean}L`;
    },

    /**
     * Get matching Theory course code.
     * e.g. "CSE215L.3" -> "CSE215.3", "CSE215L" -> "CSE215"
     */
    getTheoryCourse(str) {
      if (!str) return '';
      const clean = this.cleanCode(str);
      if (clean.includes('.')) {
        const [c, s] = clean.split('.');
        const base = this.isLabCourse(c) ? c.slice(0, -1) : c;
        return `${base}.${s}`;
      }
      return this.isLabCourse(clean) ? clean.slice(0, -1) : clean;
    },

    /**
     * Check if two codes belong to the exact same course (ignoring section).
     * e.g. isSameCourse("CSE332.2", "CSE332.23") -> true
     */
    isSameCourse(codeA, codeB) {
      if (!codeA || !codeB) return false;
      return this.getCourseOnly(codeA) === this.getCourseOnly(codeB);
    },

    /**
     * Check if two codes belong to the same course family (Theory and its matching Lab).
     * e.g. isPairedFamily("CSE215.3", "CSE215L.3") -> true
     */
    isPairedFamily(codeA, codeB) {
      if (!codeA || !codeB) return false;
      return this.getBaseCourse(codeA) === this.getBaseCourse(codeB);
    },

    /**
     * Parse section input string into priority groups with strict uppercase.
     * Example input:
     * "cse499a.13, cse332.2 > cse332.23, eee154 except 2,5, mat120"
     */
    parseSectionGroups(raw) {
      if (!raw || typeof raw !== 'string') return [];
      const lines = raw.split(/[\n,]+/);
      const rawTokens = [];

      for (let token of lines) {
        token = token.trim();
        if (!token || token.startsWith('#')) continue;

        // If this token is just numbers/commas/spaces (e.g. "5" or ".5")
        // and the previous token had "except", it's an extension of the exclusions!
        if (/^[\d\s\.]+$/.test(token) && rawTokens.length > 0 && /except/i.test(rawTokens[rawTokens.length - 1])) {
          rawTokens[rawTokens.length - 1] += `, ${token}`;
        } else {
          rawTokens.push(token);
        }
      }

      const groups = [];
      for (let item of rawTokens) {
        item = this.cleanCode(item);
        if (!item) continue;

        if (item.includes('>')) {
          const parts = item.split('>').map(s => this.cleanCode(s)).filter(Boolean);
          if (parts.length > 0) {
            groups.push({
              type: 'priority',
              raw: item,
              targets: parts,
              expanded: [],
              saved: null,
              activeTarget: null
            });
          }
        } else {
          groups.push({
            type: 'single',
            raw: item,
            targets: [item],
            expanded: [],
            saved: null,
            activeTarget: null
          });
        }
      }

      return groups;
    },

    /**
     * Parse a single target specification.
     * Examples:
     * - "CSE499A.13" -> { isCourse: false, course: "CSE499A", section: "13", fullCode: "CSE499A.13" }
     * - "EEE154" -> { isCourse: true, course: "EEE154", excluded: [] }
     * - "CSE323 EXCEPT 2, 5" -> { isCourse: true, course: "CSE323", excluded: ["2", "5"] }
     */
    parseTargetRule(targetStr) {
      if (!targetStr) return null;
      const clean = this.cleanCode(targetStr);

      if (/ except /i.test(clean)) {
        const parts = clean.split(/ except /i);
        const course = parts[0].trim().toUpperCase();
        const excluded = parts[1]
          .split(/[,;\s]+/)
          .map(s => s.trim().replace(/^\./, ''))
          .filter(Boolean);
        return {
          isCourse: true,
          course: course,
          excluded: excluded,
          raw: clean
        };
      }

      if (clean.includes('.')) {
        const [course, sec] = clean.split('.');
        const normCourse = course.trim().toUpperCase();
        const normSec = sec.trim();
        return {
          isCourse: false,
          course: normCourse,
          section: normSec,
          fullCode: `${normCourse}.${normSec}`,
          raw: clean
        };
      }

      // Plain course code e.g. "EEE154"
      return {
        isCourse: true,
        course: clean.toUpperCase(),
        excluded: [],
        raw: clean
      };
    },

    /**
     * Expand a single target using the list of sections present on the page.
     * @param {string} targetStr - e.g. "EEE154" or "CSE323 except 2,5" or "CSE499A.13"
     * @param {string[]} availableSections - e.g. ["CSE323.1", "CSE323.2", "EEE154.1", "EEE154.2"]
     */
    expandTarget(targetStr, availableSections = []) {
      const rule = this.parseTargetRule(targetStr);
      if (!rule) return [];

      if (!rule.isCourse) {
        return [rule.fullCode];
      }

      const matching = availableSections.filter(secCode => {
        const [c, s] = secCode.split('.');
        if (!c || !s) return false;
        if (c.trim().toUpperCase() !== rule.course) return false;
        if (rule.excluded.length > 0 && rule.excluded.includes(s.trim())) {
          return false;
        }
        return true;
      });

      return Array.from(new Set(matching));
    },

    /**
     * Check if a single target specification matches an exact normalized section code.
     */
    matchesTargetRule(targetStr, sectionCode) {
      const rule = this.parseTargetRule(targetStr);
      const normSection = this.cleanCode(sectionCode);
      if (!rule || !normSection) return false;

      if (!rule.isCourse) {
        return rule.fullCode === normSection;
      }

      const [c, s] = normSection.split('.');
      if (!c || !s) return false;
      if (c.trim() !== rule.course) return false;
      if (rule.excluded.length > 0 && rule.excluded.includes(s.trim())) {
        return false;
      }
      return true;
    },

    /**
     * Check if a parsed group matches an exact section code.
     */
    groupMatchesSection(group, sectionCode) {
      if (!group || !sectionCode) return false;
      const normSection = this.cleanCode(sectionCode);
      if (Array.isArray(group.targets)) {
        return group.targets.some(t => this.matchesTargetRule(t, normSection));
      }
      return false;
    },

    /**
     * Derive currently held section and its priority index from #advSlip sections.
     * Accepts either a parsed group object (matches targets in priority order, even if
     * the held section vanished from #courseList because it is full) or a flat section array.
     * Returns { heldSection: string|null, heldIndex: number }.
     */
    getHeldSectionForGroup(groupOrSections = [], advisedSections = []) {
      const advisedList = Array.from(advisedSections || [], s => this.normalizeSection(s));
      const advisedSet = new Set(advisedList);

      if (Array.isArray(groupOrSections)) {
        for (let i = 0; i < groupOrSections.length; i++) {
          const sec = this.normalizeSection(groupOrSections[i]);
          if (advisedSet.has(sec)) {
            return { heldSection: sec, heldIndex: i };
          }
        }
        return { heldSection: null, heldIndex: -1 };
      }

      const targets = groupOrSections && Array.isArray(groupOrSections.targets)
        ? groupOrSections.targets
        : [];
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        for (const sec of advisedList) {
          if (this.matchesTargetRule(target, sec)) {
            return { heldSection: sec, heldIndex: i };
          }
        }
      }
      return { heldSection: null, heldIndex: -1 };
    },

    /**
     * Check whether a candidate section should be skipped because the exact section
     * or course is already taken & saved in #advSlip.
     */
    shouldSkipAlreadyTaken(candidateSection, group, advisedSections = [], autoUpgrade = true) {
      const normSection = this.normalizeSection(candidateSection);
      if (!normSection) return { skip: false, heldSection: null };

      const advisedList = Array.from(advisedSections || [], s => this.normalizeSection(s));
      const advisedSet = new Set(advisedList);

      // 1. Exact section already taken & saved -> NEVER take or save again
      if (advisedSet.has(normSection)) {
        return { skip: true, reason: 'section_already_taken', heldSection: normSection };
      }

      // 2. Check if another section of the exact same course is already taken & saved
      const targetCourse = this.getCourseOnly(normSection);
      let existingCourseSection = null;
      for (const sec of advisedList) {
        if (this.getCourseOnly(sec) === targetCourse) {
          existingCourseSection = sec;
          break;
        }
      }

      if (existingCourseSection) {
        if (!autoUpgrade) {
          return { skip: true, reason: 'course_already_taken_no_upgrade', heldSection: existingCourseSection };
        }

        if (group && Array.isArray(group.targets)) {
          const { heldSection, heldIndex } = this.getHeldSectionForGroup(group, advisedSet);
          if (heldIndex !== -1) {
            if (group.type !== 'priority') {
              return { skip: true, reason: 'course_already_satisfied', heldSection };
            }
            const candidateTargetIdx = group.targets.findIndex(t => this.matchesTargetRule(t, normSection));
            if (candidateTargetIdx === -1 || candidateTargetIdx >= heldIndex) {
              return { skip: true, reason: 'not_higher_priority', heldSection };
            }
          }
        }
      }

      return { skip: false, heldSection: existingCourseSection };
    },

    /**
     * Expand all groups with available sections found on the portal page.
     * Preserves all groups even when full sections vanish from #courseList.
     */
    expandAllGroups(groups, availableSections = []) {
      const availableSet = new Set(availableSections.map(s => this.cleanCode(s)));
      const result = [];
      for (const group of groups) {
        const expandedSections = [];
        const targetEntries = [];
        const seen = new Set();

        for (let tIndex = 0; tIndex < group.targets.length; tIndex++) {
          const target = group.targets[tIndex];
          const exp = this.expandTarget(target, availableSections);
          const dedupForTarget = [];
          for (const sec of exp) {
            const norm = this.cleanCode(sec);
            if (!seen.has(norm)) {
              seen.add(norm);
              expandedSections.push(norm);
              dedupForTarget.push(norm);
            }
          }
          targetEntries.push({
            target,
            targetIndex: tIndex,
            sections: dedupForTarget
          });
        }

        const hasAnyOnPage = expandedSections.some(sec => availableSet.has(this.cleanCode(sec)));
        result.push({
          ...group,
          expanded: expandedSections,
          targetEntries,
          notFoundOnPage: expandedSections.length === 0 || (availableSet.size > 0 && !hasAnyOnPage)
        });
      }
      return result;
    },

    /**
     * Parse seat availability string.
     * Example: "21(23)" -> { enrolled: 21, total: 23, available: 2, isOpen: true, valid: true }
     */
    parseSeats(seatText) {
      if (!seatText || typeof seatText !== 'string') {
        return { enrolled: 0, total: 0, available: 0, isOpen: false, valid: false, text: '' };
      }
      const cleaned = seatText.trim().replace(/\s+/g, '');
      const match = cleaned.match(/(\d+)\s*\(\s*(\d+)\s*\)/);
      if (match) {
        const enrolled = parseInt(match[1], 10);
        const total = parseInt(match[2], 10);
        const available = Math.max(0, total - enrolled);
        return {
          enrolled,
          total,
          available,
          isOpen: available > 0,
          valid: true,
          text: `${enrolled}/${total}`
        };
      }
      if (seatText.trim()) {
        console.warn('[RDSParser] Unparseable seat text format:', seatText.trim());
      }
      return { enrolled: 0, total: 0, available: 0, isOpen: false, valid: false, text: seatText.trim() };
    },

    /**
     * Convert time string (e.g. "09:40 AM") to minutes from midnight.
     */
    timeToMinutes(timeStr) {
      if (!timeStr) return 0;
      const m = timeStr.trim().match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
      if (!m) return 0;
      let hours = parseInt(m[1], 10);
      const minutes = parseInt(m[2], 10);
      const period = m[3].toUpperCase();

      if (period === 'PM' && hours < 12) hours += 12;
      if (period === 'AM' && hours === 12) hours = 0;

      return hours * 60 + minutes;
    },

    /**
     * Parse all RDS time slots from a schedule string (handles single and multi-slot entries).
     * Example: "S 08:00 AM - 09:30 AM, T 10:00 AM - 11:30 AM"
     * Days at NSU: S=Sunday, M=Monday, T=Tuesday, W=Wednesday, R=Thursday, A=Saturday, F=Friday
     */
    parseTimeSlots(timeStr) {
      if (!timeStr || typeof timeStr !== 'string') {
        return [];
      }

      const validDayCodes = ['S', 'M', 'T', 'W', 'R', 'A', 'F'];
      const slotRegex = /([A-Za-z]+)\s+([0-9]{1,2}:[0-9]{2}\s*(?:AM|PM))\s*-\s*([0-9]{1,2}:[0-9]{2}\s*(?:AM|PM))/gi;
      const slots = [];
      let match;

      while ((match = slotRegex.exec(timeStr)) !== null) {
        const daysStr = match[1].toUpperCase();
        const days = [];
        for (const char of daysStr) {
          if (validDayCodes.includes(char) && !days.includes(char)) {
            days.push(char);
          }
        }
        const startMin = this.timeToMinutes(match[2]);
        const endMin = this.timeToMinutes(match[3]);
        if (days.length > 0 && endMin > startMin) {
          slots.push({
            days,
            daysStr,
            startMin,
            endMin,
            raw: match[0].trim()
          });
        }
      }

      return slots;
    },

    /**
     * Parse RDS time slot string (returns primary slot fields plus `.slots` array for multi-slot strings).
     */
    parseTimeSlot(timeStr) {
      if (!timeStr || typeof timeStr !== 'string') {
        return { days: [], daysStr: '', startMin: 0, endMin: 0, slots: [], raw: '' };
      }

      const slots = this.parseTimeSlots(timeStr);
      if (slots.length === 0) {
        return { days: [], daysStr: '', startMin: 0, endMin: 0, slots: [], raw: timeStr.trim() };
      }

      return {
        ...slots[0],
        slots,
        raw: timeStr.trim()
      };
    },

    /**
     * Check if two time slot specifications overlap across any of their slots.
     */
    hasTimeConflict(slotA, slotB) {
      const toSlotList = (val) => {
        if (!val) return [];
        if (typeof val === 'string') return this.parseTimeSlots(val);
        if (Array.isArray(val)) return val;
        if (Array.isArray(val.slots)) return val.slots;
        return val.days ? [val] : [];
      };

      const slotsA = toSlotList(slotA);
      const slotsB = toSlotList(slotB);

      if (!slotsA.length || !slotsB.length) {
        return false;
      }

      for (const a of slotsA) {
        if (!a.days || !a.days.length) continue;
        for (const b of slotsB) {
          if (!b.days || !b.days.length) continue;
          const commonDay = a.days.some(d => b.days.includes(d));
          if (commonDay && (a.startMin < b.endMin) && (b.startMin < a.endMin)) {
            return true;
          }
        }
      }

      return false;
    }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RDSParser;
  } else {
    root.RDSParser = RDSParser;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
