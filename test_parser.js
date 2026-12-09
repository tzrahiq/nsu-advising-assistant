const assert = require('assert');
const fs = require('fs');
const path = require('path');
const RDSDom = require('./utils/dom.js');
const RDSParser = require('./utils/parser.js');
const RDSFinals = require('./utils/finals.js');
const RDSStorage = require('./utils/storage.js');
const RDSUpdater = require('./utils/updater.js');
const RDSDecision = require('./utils/decision.js');

console.log('Testing RDSParser...');

// 1. Test parseSectionGroups
const raw = 'CSE499A.13, CSE332.2 > CSE332.23 > CSE332.12, EEE154 except 2,5, MAT120';
const groups = RDSParser.parseSectionGroups(raw);
assert.strictEqual(groups.length, 4, 'Should parse 4 groups');
assert.strictEqual(groups[0].type, 'single');
assert.strictEqual(groups[0].targets[0], 'CSE499A.13');
assert.strictEqual(groups[1].type, 'priority');
assert.deepStrictEqual(groups[1].targets, ['CSE332.2', 'CSE332.23', 'CSE332.12']);
assert.strictEqual(groups[2].targets[0], 'EEE154 EXCEPT 2, 5');

// 2. Test parseTargetRule
const rule1 = RDSParser.parseTargetRule('CSE499A.13');
assert.strictEqual(rule1.isCourse, false);
assert.strictEqual(rule1.course, 'CSE499A');
assert.strictEqual(rule1.section, '13');

const rule2 = RDSParser.parseTargetRule('EEE154');
assert.strictEqual(rule2.isCourse, true);
assert.strictEqual(rule2.course, 'EEE154');
assert.strictEqual(rule2.excluded.length, 0);

const rule3 = RDSParser.parseTargetRule('CSE323 except 2, 5');
assert.strictEqual(rule3.isCourse, true);
assert.strictEqual(rule3.course, 'CSE323');
assert.deepStrictEqual(rule3.excluded, ['2', '5']);

// 3. Test expandTarget
const available = [
  'CSE323.1', 'CSE323.2', 'CSE323.3', 'CSE323.5', 'CSE323.6',
  'EEE154.1', 'EEE154.2',
  'CSE499A.13'
];
const expSingle = RDSParser.expandTarget('CSE499A.13', available);
assert.deepStrictEqual(expSingle, ['CSE499A.13']);

const expCourse = RDSParser.expandTarget('EEE154', available);
assert.deepStrictEqual(expCourse, ['EEE154.1', 'EEE154.2']);

const expExcept = RDSParser.expandTarget('CSE323 except 2, 5', available);
assert.deepStrictEqual(expExcept, ['CSE323.1', 'CSE323.3', 'CSE323.6']);

// 4. Test parseSeats
const s1 = RDSParser.parseSeats('21(23)');
assert.strictEqual(s1.enrolled, 21);
assert.strictEqual(s1.total, 23);
assert.strictEqual(s1.available, 2);
assert.strictEqual(s1.isOpen, true);

const s2 = RDSParser.parseSeats('23(23)');
assert.strictEqual(s2.isOpen, false);
assert.strictEqual(s2.available, 0);

// 5. Test parseTimeSlot & hasTimeConflict
const slotST1 = RDSParser.parseTimeSlot('ST 09:40 AM - 11:10 AM');
assert.deepStrictEqual(slotST1.days, ['S', 'T']);
assert.strictEqual(slotST1.startMin, 9 * 60 + 40);
assert.strictEqual(slotST1.endMin, 11 * 60 + 10);

const slotST2 = RDSParser.parseTimeSlot('ST 10:00 AM - 11:30 AM'); // Overlaps with ST1
assert.strictEqual(RDSParser.hasTimeConflict(slotST1, slotST2), true, 'ST1 and ST2 must conflict');

const slotMW = RDSParser.parseTimeSlot('MW 09:40 AM - 11:10 AM'); // Different days
assert.strictEqual(RDSParser.hasTimeConflict(slotST1, slotMW), false, 'ST and MW should not conflict');

const slotST_later = RDSParser.parseTimeSlot('ST 11:20 AM - 12:50 PM'); // Same days, no overlap
assert.strictEqual(RDSParser.hasTimeConflict(slotST1, slotST_later), false, 'ST1 and later ST should not conflict');

// 6. Test Uppercase Normalization
const lowerRaw = 'cse215.1, cse332.2 > cse332.23, eee154 except 2,5';
const lowerGroups = RDSParser.parseSectionGroups(lowerRaw);
assert.strictEqual(lowerGroups[0].targets[0], 'CSE215.1');
assert.deepStrictEqual(lowerGroups[1].targets, ['CSE332.2', 'CSE332.23']);
assert.strictEqual(lowerGroups[2].targets[0], 'EEE154 EXCEPT 2, 5');

// 7. Test Lab Course Helpers
assert.strictEqual(RDSParser.isLabCourse('CSE215L.3'), true);
assert.strictEqual(RDSParser.isLabCourse('CSE215.3'), false);
assert.strictEqual(RDSParser.isLabCourse('EEE141L'), true);
assert.strictEqual(RDSParser.isLabCourse('EEE141'), false);

assert.strictEqual(RDSParser.getBaseCourse('CSE215L.3'), 'CSE215');
assert.strictEqual(RDSParser.getBaseCourse('CSE215.3'), 'CSE215');
assert.strictEqual(RDSParser.getLabCourse('CSE215.3'), 'CSE215L.3');
assert.strictEqual(RDSParser.getTheoryCourse('CSE215L.3'), 'CSE215.3');

// 8. Test Course Equality and Pairing
assert.strictEqual(RDSParser.isSameCourse('CSE332.2', 'CSE332.23'), true);
assert.strictEqual(RDSParser.isSameCourse('CSE332.2', 'CSE323.2'), false);
assert.strictEqual(RDSParser.isPairedFamily('CSE215.3', 'CSE215L.3'), true);
// 9. Test Schedule Conflict Swapping Logic
function checkScheduleConflict(candidateSection, candidateTimeText, advised, ignoreCourses = []) {
  if (!candidateTimeText) return { hasConflict: false };
  const targetSlot = RDSParser.parseTimeSlot(candidateTimeText);
  if (!targetSlot.days || targetSlot.days.length === 0) return { hasConflict: false };

  const targetCourse = RDSParser.getCourseOnly(candidateSection);
  const targetBase = RDSParser.getBaseCourse(candidateSection);

  for (const item of advised.items) {
    if (item.fullCode === candidateSection) continue;
    if (item.course === targetCourse || item.baseCourse === targetBase || ignoreCourses.includes(item.course) || ignoreCourses.includes(item.baseCourse)) {
      continue;
    }
    if (item.timeText && RDSParser.hasTimeConflict(targetSlot, item.timeText)) {
      return {
        hasConflict: true,
        conflictingWith: item.fullCode,
        conflictingSlot: item.timeText
      };
    }
  }
  return { hasConflict: false };
}

const mockAdvised = {
  items: [
    { fullCode: 'CSE332.23', course: 'CSE332', baseCourse: 'CSE332', timeText: 'ST 09:40 AM - 11:10 AM' },
    { fullCode: 'ENG102.4', course: 'ENG102', baseCourse: 'ENG102', timeText: 'MW 11:20 AM - 12:50 PM' },
    { fullCode: 'CSE215.1', course: 'CSE215', baseCourse: 'CSE215', timeText: 'RA 08:00 AM - 09:30 AM' },
    { fullCode: 'CSE215L.1', course: 'CSE215L', baseCourse: 'CSE215', timeText: 'RA 09:40 AM - 11:10 AM' }
  ]
};

// Candidate CSE332.2 is at ST 09:40 AM - 11:10 AM (same time as current CSE332.23)
// Since it is swapping CSE332, it should NOT conflict with CSE332.23!
const swapCheck = checkScheduleConflict('CSE332.2', 'ST 09:40 AM - 11:10 AM', mockAdvised, ['CSE332']);
assert.strictEqual(swapCheck.hasConflict, false, 'Same-course swap must NOT clash with old section of the same course');

// Candidate MAT120.1 is at ST 09:40 AM - 11:10 AM (clashes with CSE332.23)
const clashCheck = checkScheduleConflict('MAT120.1', 'ST 09:40 AM - 11:10 AM', mockAdvised, ['MAT120']);
assert.strictEqual(clashCheck.hasConflict, true, 'Different course at the same time must clash');
assert.strictEqual(clashCheck.conflictingWith, 'CSE332.23');

// Candidate CSE215.3 swapping out CSE215 and CSE215L
const labFamilyCheck = checkScheduleConflict('CSE215.3', 'RA 08:00 AM - 09:30 AM', mockAdvised, ['CSE215', 'CSE215L']);
assert.strictEqual(labFamilyCheck.hasConflict, false, 'Swapping lab family must ignore existing theory & lab');

// 10. Test Multi-Slot Time Parsing & Conflict Detection (P1.6)
const multiSlotStr = 'S 08:00 AM - 09:30 AM, T 10:00 AM - 11:30 AM';
const parsedMulti = RDSParser.parseTimeSlots(multiSlotStr);
assert.strictEqual(parsedMulti.length, 2, 'Should parse both slots in multi-slot schedule string');
assert.strictEqual(RDSParser.hasTimeConflict(multiSlotStr, 'T 11:00 AM - 12:30 PM'), true, 'Second slot T 10:00-11:30 must clash with T 11:00-12:30');
assert.strictEqual(RDSParser.hasTimeConflict(multiSlotStr, 'M 10:00 AM - 11:30 AM'), false, 'Different day M must not clash with S/T multi-slot');
assert.strictEqual(RDSParser.hasTimeConflict('T 08:00 AM - 09:30 AM, R 02:00 PM - 03:30 PM', 'R 03:00 PM - 04:30 PM'), true, 'Second slot vs second slot must detect clash');

// 11. Test Exact Target Group Matching (CSE332.2 must NOT match CSE332.23) (P1.6)
const [gSingle23] = RDSParser.parseSectionGroups('CSE332.23');
assert.strictEqual(RDSParser.groupMatchesSection(gSingle23, 'CSE332.23'), true);
assert.strictEqual(RDSParser.groupMatchesSection(gSingle23, 'CSE332.2'), false, 'CSE332.23 group must not match CSE332.2');
const [gSingle2] = RDSParser.parseSectionGroups('CSE332.2');
assert.strictEqual(RDSParser.groupMatchesSection(gSingle2, 'CSE332.23'), false, 'CSE332.2 group must not match CSE332.23');
const [gExcept] = RDSParser.parseSectionGroups('CSE323 except 2');
assert.strictEqual(RDSParser.groupMatchesSection(gExcept, 'CSE323.1'), true);
assert.strictEqual(RDSParser.groupMatchesSection(gExcept, 'CSE323.2'), false);

// 12. Test Held Section Derivation & Priority Downgrade Prevention (P1.2)
const priorityExpanded = ['CSE332.2', 'CSE332.23', 'CSE332.12'];
const heldTop = RDSParser.getHeldSectionForGroup(priorityExpanded, new Set(['CSE332.2', 'ENG102.4']));
assert.strictEqual(heldTop.heldSection, 'CSE332.2');
assert.strictEqual(heldTop.heldIndex, 0, 'Holding top priority must yield index 0');
const heldMid = RDSParser.getHeldSectionForGroup(priorityExpanded, new Set(['CSE332.23']));
assert.strictEqual(heldMid.heldSection, 'CSE332.23');
assert.strictEqual(heldMid.heldIndex, 1, 'Holding backup .23 must block .12 (index 2) while chasing .2 (index 0)');
const heldNone = RDSParser.getHeldSectionForGroup(priorityExpanded, new Set(['ENG102.4']));
assert.strictEqual(heldNone.heldSection, null);
assert.strictEqual(heldNone.heldIndex, -1);

// 13. Test expandAllGroups Keeps Missing Targets With notFoundOnPage Flag (P1.6)
const mixedGroups = RDSParser.parseSectionGroups('CSE499A.13, MISSING101, XYZ999.1');
const expandedMixed = RDSParser.expandAllGroups(mixedGroups, ['CSE499A.13', 'EEE154.1']);
assert.strictEqual(expandedMixed.length, 3, 'expandAllGroups must preserve missing target groups for HUD feedback');
assert.strictEqual(expandedMixed[0].notFoundOnPage, false);
assert.strictEqual(expandedMixed[1].notFoundOnPage, true);
assert.strictEqual(expandedMixed[2].notFoundOnPage, true);

// 14. Test parseSeats Warning & Validity Flag (P1.6)
const origWarn = console.warn;
let warned = false;
console.warn = () => { warned = true; };
const badSeat = RDSParser.parseSeats('TBA');
console.warn = origWarn;
assert.strictEqual(badSeat.valid, false);
assert.strictEqual(badSeat.isOpen, false);
assert.strictEqual(warned, true, 'Unparseable non-empty seat text should log a warning');
assert.strictEqual(s1.valid, true);

// 15. Test autoStartOnAdvising Default-State Logic (P1.4)
const defaultMonState = { isRunning: false, statusText: 'Idle' }; // fresh default state (no userStopped)
assert.strictEqual(RDSStorage.shouldAutoStart(defaultMonState, { autoStartOnAdvising: true }, true), true, 'Default isRunning:false must allow autoStartOnAdvising');
assert.strictEqual(RDSStorage.shouldAutoStart(defaultMonState, { autoStartOnAdvising: false }, true), false);
assert.strictEqual(RDSStorage.shouldAutoStart(defaultMonState, { autoStartOnAdvising: true }, false), false, 'Should not auto-start outside advising page');
assert.strictEqual(RDSStorage.shouldAutoStart({ isRunning: false, userStopped: true }, { autoStartOnAdvising: true }, true), false, 'Explicit userStopped:true must block auto-start');
assert.strictEqual(RDSStorage.shouldAutoStart({ isRunning: true, userStopped: false }, { autoStartOnAdvising: false }, true), true, 'Active session before reload should resume');

// 16. Test Minimum 1s Floor & Exponential Backoff Math (P2.8)
assert.strictEqual(RDSStorage.calculatePollDelayMs(0.2, false, 0), 1000, 'Hard 1000ms floor must hold even when configured interval < 1s');
assert.strictEqual(RDSStorage.calculatePollDelayMs(1.0, true, 0, () => 0), 1000, 'Negative jitter must never drop below 1000ms floor');
assert.strictEqual(RDSStorage.calculatePollDelayMs(2.0, false, 1), 4000, 'Backoff #1 doubles 2s base to 4s');
assert.strictEqual(RDSStorage.calculatePollDelayMs(2.0, false, 2), 8000, 'Backoff #2 doubles to 8s');
assert.strictEqual(RDSStorage.calculatePollDelayMs(5.0, false, 6), 60000, 'Backoff must cap at 60000ms');

// 17. Test RDSUpdater Semver Comparison & Public Update Feed Check
assert.strictEqual(RDSUpdater.compareVersions('1.0.1', '1.0.0'), 1);
assert.strictEqual(RDSUpdater.compareVersions('v1.2.0', '1.1.9'), 1);
assert.strictEqual(RDSUpdater.compareVersions('1.0.0', '1.0.0'), 0);
assert.strictEqual(RDSUpdater.compareVersions('1.0.0', '1.0.1'), -1);

// 18. Test Same-Day Final Exam Detection (RDSFinals)
// 18a. Slot index mapping & group lookup table
assert.strictEqual(RDSFinals.getSlotIndex('ST 08:00 AM - 09:30 AM'), 1);
assert.strictEqual(RDSFinals.getSlotIndex('MW 09:40 AM - 11:10 AM'), 2);
assert.strictEqual(RDSFinals.getSlotIndex('RA 11:20 AM - 12:50 PM'), 3);
assert.strictEqual(RDSFinals.getSlotIndex('ST 01:00 PM - 02:30 PM'), 4);
assert.strictEqual(RDSFinals.getSlotIndex('MW 02:40 PM - 04:10 PM'), 5);
assert.strictEqual(RDSFinals.getSlotIndex('RA 04:20 PM - 05:50 PM'), 6);
assert.strictEqual(RDSFinals.getSlotIndex('ST 06:00 PM - 07:30 PM'), 7);

assert.strictEqual(RDSFinals.getFinalGroup(1), 'A');
assert.strictEqual(RDSFinals.getFinalGroup(3), 'A');
assert.strictEqual(RDSFinals.getFinalGroup(5), 'A');
assert.strictEqual(RDSFinals.getFinalGroup(7), 'A');
assert.strictEqual(RDSFinals.getFinalGroup(2), 'B');
assert.strictEqual(RDSFinals.getFinalGroup(4), 'B');
assert.strictEqual(RDSFinals.getFinalGroup(6), 'B');
assert.strictEqual(RDSFinals.getFinalGroup(null), null);
assert.strictEqual(RDSFinals.getFinalGroup(99), null);

// 18b. Same day cluster (ST/MW/RA) + Same Group A, non-adjacent pairs -> true
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'ST 08:00 AM - 09:30 AM', 'EEE141.2', 'ST 11:20 AM - 12:50 PM'), true, 'ST 08:00 & ST 11:20');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'MW 11:20 AM - 12:50 PM', 'EEE141.2', 'MW 02:40 PM - 04:10 PM'), true, 'MW 11:20 & MW 02:40');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'RA 02:40 PM - 04:10 PM', 'EEE141.2', 'RA 06:00 PM - 07:30 PM'), true, 'RA 02:40 & RA 06:00');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'ST 08:00 AM - 09:30 AM', 'EEE141.2', 'ST 06:00 PM - 07:30 PM'), true, 'ST 08:00 & ST 06:00');

// 18c. Same day cluster + Same Group B pairs -> true
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'ST 09:40 AM - 11:10 AM', 'EEE141.2', 'ST 01:00 PM - 02:30 PM'), true, 'ST 09:40 & ST 01:00');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'MW 01:00 PM - 02:30 PM', 'EEE141.2', 'MW 04:20 PM - 05:50 PM'), true, 'MW 01:00 & MW 04:20');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'RA 09:40 AM - 11:10 AM', 'EEE141.2', 'RA 04:20 PM - 05:50 PM'), true, 'RA 09:40 & RA 04:20');

// 18d. All adjacent slot pairs on same day cluster -> false
const slotTimes = [
  'ST 08:00 AM - 09:30 AM', // 1
  'ST 09:40 AM - 11:10 AM', // 2
  'ST 11:20 AM - 12:50 PM', // 3
  'ST 01:00 PM - 02:30 PM', // 4
  'ST 02:40 PM - 04:10 PM', // 5
  'ST 04:20 PM - 05:50 PM', // 6
  'ST 06:00 PM - 07:30 PM'  // 7
];
for (let i = 0; i < slotTimes.length - 1; i++) {
  assert.strictEqual(
    RDSFinals.haveSameDayFinals('CSE215.1', slotTimes[i], 'EEE141.2', slotTimes[i + 1]),
    false,
    `Adjacent slots ${i + 1} & ${i + 2} must NOT share final day`
  );
}

// 18e. Different groups or different day clusters (RA vs ST vs MW) -> false
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'ST 08:00 AM - 09:30 AM', 'EEE141.2', 'ST 01:00 PM - 02:30 PM'), false, 'ST 08:00 & ST 01:00');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'MW 06:00 PM - 07:30 PM', 'EEE141.2', 'MW 04:20 PM - 05:50 PM'), false, 'MW 06:00 & MW 04:20');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'RA 08:00 AM - 09:30 AM', 'EEE141.2', 'ST 08:00 AM - 09:30 AM'), false, 'RA 08:00 (01 Sep) vs ST 08:00 (03 Sep)');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'ST 08:00 AM - 09:30 AM', 'EEE141.2', 'MW 11:20 AM - 12:50 PM'), false, 'ST 08:00 (03 Sep) vs MW 11:20 (06 Sep)');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'RA 09:40 AM - 11:10 AM', 'EEE141.2', 'MW 01:00 PM - 02:30 PM'), false, 'RA 09:40 (02 Sep) vs MW 01:00 (07 Sep)');

// 18f. Same slot & same day cluster, both theory -> true
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'ST 08:00 AM - 09:30 AM', 'EEE141.2', 'ST 08:00 AM - 09:30 AM'), true, 'Same slot & day cluster both theory -> true');

// 18g. Labs exempt (with theory in same group, own theory, two labs, findFinalsConflicts)
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215L.1', 'ST 08:00 AM - 09:30 AM', 'EEE154.1', 'ST 11:20 AM - 12:50 PM'), false, 'Lab + theory same group -> false');
assert.strictEqual(RDSFinals.haveSameDayFinals('EEE154.1', 'ST 11:20 AM - 12:50 PM', 'CSE215L.1', 'ST 08:00 AM - 09:30 AM'), false, 'Theory + lab same group -> false');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'ST 08:00 AM - 09:30 AM', 'CSE215L.1', 'ST 11:20 AM - 12:50 PM'), false, 'Theory + own lab same group -> false');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215L.1', 'ST 08:00 AM - 09:30 AM', 'EEE141L.1', 'MW 11:20 AM - 12:50 PM'), false, 'Two labs same group -> false');

const labFinalsCheck = RDSFinals.findFinalsConflicts('CSE215L.1', 'ST 08:00 AM - 09:30 AM', [
  { fullCode: 'EEE154.1', course: 'EEE154', baseCourse: 'EEE154', timeText: 'ST 11:20 AM - 12:50 PM' }
]);
assert.strictEqual(labFinalsCheck.hasConflict, false, 'Lab must never trigger finals warning or block');

// 18h. Time format variants & unknown/null times (logs warning, zero false positives)
assert.strictEqual(RDSFinals.getSlotIndex('ST   8:00 AM - 9:30 AM'), 1, 'No leading zero + extra spaces');
assert.strictEqual(RDSFinals.getSlotIndex(' 8:00  am '), 1, 'Start time only + lowercase + whitespace');
assert.strictEqual(RDSFinals.getSlotIndex('MW 1:00 PM - 2:30 PM'), 4, '1:00 PM without leading zero');
assert.strictEqual(RDSFinals.getSlotIndex(null), null, 'null time safely returns null');
assert.strictEqual(RDSFinals.getSlotIndex(''), null, 'empty time safely returns null');

const origFinalsWarn = console.warn;
let finalsWarned = false;
console.warn = () => { finalsWarned = true; };
assert.strictEqual(RDSFinals.getSlotIndex('ST 10:00 AM - 11:30 AM'), null, 'Non-standard slot returns null');
assert.strictEqual(RDSFinals.getSlotIndex('TBA'), null, 'TBA returns null');
console.warn = origFinalsWarn;
assert.strictEqual(finalsWarned, true, 'Unknown non-empty slot text should log a warning');

assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', 'TBA', 'EEE141.2', 'ST 08:00 AM - 09:30 AM'), false, 'Unknown time produces no clash');
assert.strictEqual(RDSFinals.haveSameDayFinals('CSE215.1', null, 'EEE141.2', 'ST 08:00 AM - 09:30 AM'), false, 'Null time produces no clash');

// 18i. Multi-slot courses (including S/T -> ST cluster matching)
const origWarnMulti = console.warn;
console.warn = () => {};
assert.strictEqual(
  RDSFinals.haveSameDayFinals('CSE215.1', 'S 08:00 AM - 09:30 AM, T 10:00 AM - 11:30 AM', 'EEE141.2', 'ST 11:20 AM - 12:50 PM'),
  true,
  'Multi-slot first slot S matches ST Group A'
);
assert.strictEqual(
  RDSFinals.haveSameDayFinals('CSE215.1', 'S 10:00 AM - 11:30 AM, T 09:40 AM - 11:10 AM', 'EEE141.2', 'ST 04:20 PM - 05:50 PM'),
  true,
  'Multi-slot second slot T matches ST Group B'
);
assert.strictEqual(
  RDSFinals.haveSameDayFinals('CSE215.1', 'S 10:00 AM - 11:30 AM, T 09:40 AM - 11:10 AM', 'EEE141.2', 'MW 04:20 PM - 05:50 PM'),
  false,
  'Multi-slot S/T Group B vs MW Group B -> false (separate day clusters)'
);
assert.strictEqual(
  RDSFinals.haveSameDayFinals('CSE215.1', 'S 10:00 AM - 11:30 AM, T 09:40 AM - 11:10 AM', 'EEE141.2', 'ST 08:00 AM - 09:30 AM'),
  false,
  'Multi-slot Group B vs Group A -> false'
);
console.warn = origWarnMulti;

// 18j. Optional slot-only mode override ({ considerDayPattern: false }) & bare times
assert.strictEqual(
  RDSFinals.haveSameDayFinals('CSE215.1', 'ST 08:00 AM - 09:30 AM', 'EEE141.2', 'MW 11:20 AM - 12:50 PM', { considerDayPattern: false }),
  true,
  'With considerDayPattern:false, different day patterns in Group A match by slot'
);
assert.strictEqual(
  RDSFinals.haveSameDayFinals('CSE215.1', '08:00 AM - 09:30 AM', 'EEE141.2', '11:20 AM - 12:50 PM'),
  true,
  'Bare times without day pattern fall back to slot group comparison'
);

// 18k. findFinalsConflicts swap-ignore & storage default blockSameDayFinals === false
const finalsConflictRes = RDSFinals.findFinalsConflicts(
  'CSE215.3',
  'ST 08:00 AM - 09:30 AM',
  [
    { fullCode: 'CSE215.1', course: 'CSE215', baseCourse: 'CSE215', timeText: 'ST 11:20 AM - 12:50 PM' }, // Same course being swapped -> ignore
    { fullCode: 'EEE141.2', course: 'EEE141', baseCourse: 'EEE141', timeText: 'ST 11:20 AM - 12:50 PM' }, // ST + Group A -> clash!
    { fullCode: 'MAT120.4', course: 'MAT120', baseCourse: 'MAT120', timeText: 'MW 11:20 AM - 12:50 PM' }, // MW (diff day cluster) -> no clash!
    { fullCode: 'PHY107L.1', course: 'PHY107L', baseCourse: 'PHY107', timeText: 'ST 02:40 PM - 04:10 PM' } // Lab -> exempt!
  ],
  ['CSE215', 'CSE215L']
);
assert.strictEqual(finalsConflictRes.hasConflict, true);
assert.strictEqual(finalsConflictRes.conflicts.length, 1);
assert.strictEqual(finalsConflictRes.conflictingWith, 'EEE141.2');

(async () => {
  const defaultSettings = await RDSStorage.getSettings();
  assert.strictEqual(defaultSettings.blockSameDayFinals, false, 'blockSameDayFinals must default to false');
  assert.strictEqual(defaultSettings.autoGrab, true, 'autoGrab must default to true');

  // 19. Test Vanishing Full Sections & Course-Wide Held Detection
  const courseWideGroups = RDSParser.parseSectionGroups('EEE154, CSE332.2 > CSE332.23');
  // Even when EEE154.2 vanished from #courseList because it is full, holding EEE154.2 in #advSlip must still match!
  const heldCourseWide = RDSParser.getHeldSectionForGroup(courseWideGroups[0], new Set(['EEE154.2']));
  assert.strictEqual(heldCourseWide.heldSection, 'EEE154.2');
  assert.strictEqual(heldCourseWide.heldIndex, 0, 'Course-wide target must detect held section even when full & vanished from page');

  // Holding CSE332.23 (index 1) even when CSE332.23 vanished from #courseList must keep heldIndex === 1 so .2 is chased & .23 isn't downgraded
  const heldPriorityVanished = RDSParser.getHeldSectionForGroup(courseWideGroups[1], new Set(['CSE332.23']));
  assert.strictEqual(heldPriorityVanished.heldSection, 'CSE332.23');
  assert.strictEqual(heldPriorityVanished.heldIndex, 1);

  const expandedCourseWide = RDSParser.expandAllGroups(courseWideGroups, ['EEE154.5']);
  assert.strictEqual(expandedCourseWide[0].targetEntries[0].sections[0], 'EEE154.5');
  assert.strictEqual(expandedCourseWide[1].notFoundOnPage, true, 'All CSE332 targets full & vanished');

  // 20. Test Skipping Already-Taken & Saved Courses
  assert.strictEqual(
    RDSParser.normalizeSection('cse 215 . 3'),
    'CSE215.3',
    'normalizeSection must strip inner spaces and uppercase'
  );
  const singleGroup = RDSParser.parseSectionGroups('CSE215.3')[0];
  const exactTaken = RDSParser.shouldSkipAlreadyTaken('CSE215.3', singleGroup, new Set(['CSE215.3']), true);
  assert.strictEqual(exactTaken.skip, true, 'Exact section already in #advSlip must ALWAYS be skipped');
  assert.strictEqual(exactTaken.reason, 'section_already_taken');

  const courseTakenNoUpgrade = RDSParser.shouldSkipAlreadyTaken('CSE332.2', courseWideGroups[1], new Set(['CSE332.5']), false);
  assert.strictEqual(courseTakenNoUpgrade.skip, true, 'Course already taken with autoUpgrade:false must be skipped');

  const priorityAlreadySatisfied = RDSParser.shouldSkipAlreadyTaken('CSE332.23', courseWideGroups[1], new Set(['CSE332.2']), true);
  assert.strictEqual(priorityAlreadySatisfied.skip, true, 'Lower priority when higher priority held must be skipped');

  const priorityUpgradeAllowed = RDSParser.shouldSkipAlreadyTaken('CSE332.2', courseWideGroups[1], new Set(['CSE332.23']), true);
  assert.strictEqual(priorityUpgradeAllowed.skip, false, 'Higher priority upgrade in chain must still be allowed when autoUpgrade:true');
  const mockFetchNew = async () => ({
    ok: true,
    json: async () => ({
      version: '1.1.0',
      notes: 'New public release',
      downloadUrl: 'https://github.com/tzrahiq/nsu-advising-assistant/releases/latest/download/nsu-advising-assistant.zip'
    })
  });
  const updYes = await RDSUpdater.checkForUpdates('1.0.0', mockFetchNew);
  assert.strictEqual(updYes.updateAvailable, true);
  assert.strictEqual(updYes.latestVersion, '1.1.0');
  assert.ok(updYes.downloadUrl.endsWith('nsu-advising-assistant.zip'));

  const mockFetchSame = async () => ({
    ok: true,
    json: async () => ({ version: '1.0.0', notes: 'Current' })
  });
  const updNo = await RDSUpdater.checkForUpdates('1.0.0', mockFetchSame);
  assert.strictEqual(updNo.updateAvailable, false);
  assert.strictEqual(updNo.downloadUrl, RDSUpdater.DEFAULT_DOWNLOAD_URL);

  // 21. Test Portal Page Classification & Login Auto-Fill Guard
  const challengePage = RDSStorage.classifyPortalPage({
    pathname: '/',
    hasTurnstile: true,
    isCloudflareChallenge: true
  });
  assert.strictEqual(challengePage.pageType, 'challenge');
  assert.strictEqual(challengePage.shouldRedirectToAdvising, false);

  const step1Page = RDSStorage.classifyPortalPage({
    pathname: '/',
    hasUserField: true,
    hasPasswordField: false,
    hasLogout: false
  });
  assert.strictEqual(step1Page.pageType, 'login');
  assert.strictEqual(step1Page.loginStep, 'username');
  assert.strictEqual(step1Page.shouldResetRedirectFlag, true);
  assert.strictEqual(step1Page.shouldRedirectToAdvising, false);

  const step2Page = RDSStorage.classifyPortalPage({
    pathname: '/common/login/preLogin',
    hasUserField: false,
    hasPasswordField: true,
    hasTurnstile: true,
    hasLogout: false
  });
  assert.strictEqual(step2Page.pageType, 'login');
  assert.strictEqual(step2Page.loginStep, 'password');
  assert.strictEqual(step2Page.shouldResetRedirectFlag, true);

  const dashboardPage = RDSStorage.classifyPortalPage({
    pathname: '/students/home',
    hasLogout: true
  });
  assert.strictEqual(dashboardPage.pageType, 'dashboard');
  assert.strictEqual(dashboardPage.shouldRedirectToAdvising, true);

  const studentsLandingPage = RDSStorage.classifyPortalPage({
    pathname: '/students/landing',
    hasLogout: true
  });
  assert.strictEqual(studentsLandingPage.pageType, 'dashboard');
  assert.strictEqual(studentsLandingPage.shouldRedirectToAdvising, true);

  const loggedInRoot = RDSStorage.classifyPortalPage({
    pathname: '/',
    hasLogout: true
  });
  assert.strictEqual(loggedInRoot.pageType, 'dashboard');
  assert.strictEqual(loggedInRoot.shouldRedirectToAdvising, true);

  const postLoginLanding = RDSStorage.classifyPortalPage({
    pathname: '/students/welcome_notice',
    referrer: 'https://advising.northsouth.edu/common/login/preLogin',
    hasLogout: true
  });
  assert.strictEqual(postLoginLanding.shouldRedirectToAdvising, true);

  const gradesPage = RDSStorage.classifyPortalPage({
    pathname: '/students/grades',
    referrer: 'https://advising.northsouth.edu/common/login/preLogin',
    hasLogout: true
  });
  assert.strictEqual(gradesPage.pageType, 'other');
  assert.strictEqual(gradesPage.shouldRedirectToAdvising, false);

  const advisingPage = RDSStorage.classifyPortalPage({
    pathname: '/students/advising',
    hasLogout: true,
    hasAdvisingDom: true
  });
  assert.strictEqual(advisingPage.pageType, 'advising');
  assert.strictEqual(advisingPage.shouldRedirectToAdvising, false);

  const advisingWithCfScript = RDSStorage.classifyPortalPage({
    pathname: '/students/advising',
    hasAdvisingDom: true,
    isCloudflareChallenge: true
  });
  assert.strictEqual(advisingWithCfScript.pageType, 'advising', 'Advising page must never be suppressed by Cloudflare script flags');

  assert.strictEqual(
    RDSStorage.shouldAttemptAutoFill({ studentId: '1234567', password: '' }, false),
    false,
    'Default placeholder studentId without password should not auto-submit on load'
  );
  assert.strictEqual(
    RDSStorage.shouldAttemptAutoFill({ studentId: '1234567', password: '' }, true),
    true,
    'Manual button click should still allow fill attempt'
  );
  assert.strictEqual(
    RDSStorage.shouldAttemptAutoFill({ studentId: '2512833', password: '' }, false),
    true,
    'Real studentId should auto-fill Step 1 even without saved password'
  );

  assert.strictEqual(
    RDSDom.escapeHTML(`<script>"hello" & 'world'</script>`),
    '&lt;script&gt;&quot;hello&quot; &amp; &#39;world&#39;&lt;/script&gt;',
    'RDSDom.escapeHTML should escape HTML special characters'
  );

  // 22. Fixture-based HTML Table Extraction Test (getAvailableSectionsOnPage equivalent)
  const fixtureHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'advising_sample.html'), 'utf8');
  const parsedCourseTable = RDSDecision.getAvailableSectionsFromHtml(fixtureHtml);
  assert.deepStrictEqual(
    parsedCourseTable.sections,
    ['CSE332.2', 'CSE332.12', 'CSE215.1', 'CSE215L.1', 'EEE154.2', 'EEE154.5', 'CSE499A.13'],
    'Fixture course table should extract normalized offered sections accurately'
  );
  assert.strictEqual(parsedCourseTable.rowsBySection['CSE332.2'].seatText, '24(25)');
  assert.strictEqual(parsedCourseTable.rowsBySection['CSE215L.1'].timeText, 'RA 11:20 AM - 12:50 PM');

  const parsedFixtureSlip = RDSDecision.parseAdvisedSlipFromHtml(fixtureHtml);
  assert.ok(parsedFixtureSlip.sections.has('CSE332.23'));
  assert.ok(parsedFixtureSlip.sections.has('ENG103.5'));
  assert.strictEqual(parsedFixtureSlip.items.length, 2);

  // 23. Decision Engine: Priority Chain Upgrade vs Hold vs Same-Course Swap Conflict Ignoring
  const priorityChain = RDSParser.expandAllGroups(
    RDSParser.parseSectionGroups('CSE332.2 > CSE332.23 > CSE332.12'),
    parsedCourseTable.sections
  )[0];

  // Holding .23 while .2 is open -> upgrades to .2 (even if .2 shares slot with held .23!)
  const swapSameTimeRows = {
    ...parsedCourseTable.rowsBySection,
    'CSE332.2': { seatText: '24(25)', timeText: 'ST 09:40 AM - 11:10 AM' }
  };
  const upgradeDecision = RDSDecision.evaluateGroupDecision({
    group: priorityChain,
    available: parsedCourseTable.sections,
    advised: parsedFixtureSlip,
    rowsBySection: swapSameTimeRows,
    settings: { autoGrab: true, autoSave: true, autoUpgrade: true, autoPairLabs: false, blockSameDayFinals: false }
  });
  assert.strictEqual(upgradeDecision.action, 'upgrade', 'Holding .23 while .2 is open must upgrade');
  assert.strictEqual(upgradeDecision.section, 'CSE332.2');
  assert.strictEqual(upgradeDecision.heldSection, 'CSE332.23');

  // Holding top priority .2 while .12 is open -> must hold (never downgrade)
  const holdTopAdvised = {
    sections: new Set(['CSE332.2']),
    items: [{ fullCode: 'CSE332.2', course: 'CSE332', baseCourse: 'CSE332', timeText: 'MW 11:20 AM - 12:50 PM' }]
  };
  const holdDecision = RDSDecision.evaluateGroupDecision({
    group: priorityChain,
    available: parsedCourseTable.sections,
    advised: holdTopAdvised,
    rowsBySection: { 'CSE332.12': { seatText: '20(25)', timeText: 'ST 01:00 PM - 02:30 PM' } },
    settings: { autoGrab: true, autoSave: true, autoUpgrade: true }
  });
  assert.strictEqual(holdDecision.action, 'hold');
  assert.strictEqual(holdDecision.heldSection, 'CSE332.2');

  // 24. Decision Engine: Exclusion Rules
  const exclAvailable = ['EEE154.2', 'EEE154.5', 'EEE154.7'];
  const exclGroup = RDSParser.expandAllGroups(
    RDSParser.parseSectionGroups('EEE154 except 2,5'),
    exclAvailable
  )[0];
  const exclDecision = RDSDecision.evaluateGroupDecision({
    group: exclGroup,
    available: exclAvailable,
    advised: { sections: new Set(), items: [] },
    rowsBySection: {
      'EEE154.2': { seatText: '10(25)', timeText: 'ST 08:00 AM - 09:30 AM' },
      'EEE154.5': { seatText: '10(25)', timeText: 'MW 09:40 AM - 11:10 AM' },
      'EEE154.7': { seatText: '22(25)', timeText: 'RA 01:00 PM - 02:30 PM' }
    },
    settings: { autoGrab: true, autoSave: true, autoPairLabs: false }
  });
  assert.strictEqual(exclDecision.action, 'grab');
  assert.strictEqual(exclDecision.section, 'EEE154.7', 'Excluded sections .2 and .5 must be skipped even when open');

  // 25. Decision Engine: Theory + Lab Atomic Pairing
  const labPairGroup = RDSParser.expandAllGroups(
    RDSParser.parseSectionGroups('CSE215.1'),
    parsedCourseTable.sections
  )[0];
  const pairedGrab = RDSDecision.evaluateGroupDecision({
    group: labPairGroup,
    available: parsedCourseTable.sections,
    advised: { sections: new Set(), items: [] },
    rowsBySection: parsedCourseTable.rowsBySection,
    settings: { autoGrab: true, autoSave: true, autoPairLabs: true },
    knownLabBaseCourses: new Set(['CSE215'])
  });
  assert.strictEqual(pairedGrab.action, 'grab');
  assert.strictEqual(pairedGrab.section, 'CSE215.1');
  assert.strictEqual(pairedGrab.pairedSection, 'CSE215L.1');

  const pairedFullDecision = RDSDecision.evaluateGroupDecision({
    group: labPairGroup,
    available: ['CSE215.1'], // lab vanished/full
    advised: { sections: new Set(), items: [] },
    rowsBySection: { 'CSE215.1': { seatText: '20(25)', timeText: 'MW 08:00 AM - 09:30 AM' } },
    settings: { autoGrab: true, autoSave: true, autoPairLabs: true },
    knownLabBaseCourses: new Set(['CSE215'])
  });
  assert.strictEqual(pairedFullDecision.action, 'wait', 'Theory alone must NOT grab if paired lab is full/hidden');
  assert.ok(pairedFullDecision.events.some(e => e.type === 'paired_unavailable' && e.pairedSection === 'CSE215L.1'));

  // 26. Decision Engine: Time Conflict & Finals-Day Conflict
  const eeeGroup = RDSParser.expandAllGroups(
    RDSParser.parseSectionGroups('EEE154.2'),
    parsedCourseTable.sections
  )[0];
  const clashDecision = RDSDecision.evaluateGroupDecision({
    group: eeeGroup,
    available: parsedCourseTable.sections,
    advised: parsedFixtureSlip, // ENG103.5 is RA 08:00 AM - 09:30 AM
    rowsBySection: parsedCourseTable.rowsBySection, // EEE154.2 is RA 08:00 AM - 09:30 AM
    settings: { autoGrab: true, autoSave: true, autoPairLabs: false }
  });
  assert.strictEqual(clashDecision.action, 'wait');
  assert.ok(clashDecision.events.some(e => e.type === 'clash' && e.conflictingWith === 'ENG103.5'));

  const finalsGroup = RDSParser.expandAllGroups(
    RDSParser.parseSectionGroups('HIS101.1'),
    ['HIS101.1']
  )[0];
  const finalsBlocked = RDSDecision.evaluateGroupDecision({
    group: finalsGroup,
    available: ['HIS101.1'],
    advised: {
      sections: new Set(['POL101.1']),
      items: [{ fullCode: 'POL101.1', course: 'POL101', baseCourse: 'POL101', timeText: 'ST 08:00 AM - 09:30 AM' }]
    },
    rowsBySection: {
      'HIS101.1': { seatText: '15(25)', timeText: 'ST 11:20 AM - 12:50 PM' } // same ST Group A final
    },
    settings: { autoGrab: true, autoSave: true, blockSameDayFinals: true }
  });
  assert.strictEqual(finalsBlocked.action, 'wait');
  assert.ok(finalsBlocked.events.some(e => e.type === 'finals_block' && e.conflictingWith === 'POL101.1'));

  const finalsWarnOnly = RDSDecision.evaluateGroupDecision({
    group: finalsGroup,
    available: ['HIS101.1'],
    advised: {
      sections: new Set(['POL101.1']),
      items: [{ fullCode: 'POL101.1', course: 'POL101', baseCourse: 'POL101', timeText: 'ST 08:00 AM - 09:30 AM' }]
    },
    rowsBySection: {
      'HIS101.1': { seatText: '15(25)', timeText: 'ST 11:20 AM - 12:50 PM' }
    },
    settings: { autoGrab: true, autoSave: true, blockSameDayFinals: false }
  });
  assert.strictEqual(finalsWarnOnly.action, 'grab');
  assert.ok(finalsWarnOnly.events.some(e => e.type === 'finals_warn'));

  // 27. Decision Engine: Already-Taken Skip & Notify-Only Mode
  const takenHold = RDSDecision.evaluateGroupDecision({
    group: priorityChain,
    available: parsedCourseTable.sections,
    advised: parsedFixtureSlip, // holds CSE332.23
    rowsBySection: parsedCourseTable.rowsBySection,
    settings: { autoGrab: true, autoSave: true, autoUpgrade: false }
  });
  assert.strictEqual(takenHold.action, 'hold', 'Already-taken course with autoUpgrade:false must hold/skip');

  const notifyOnlyDecision = RDSDecision.evaluateGroupDecision({
    group: eeeGroup,
    available: ['EEE154.2'],
    advised: { sections: new Set(), items: [] },
    rowsBySection: { 'EEE154.2': { seatText: '20(25)', timeText: 'MW 02:40 PM - 04:10 PM' } },
    settings: { autoGrab: false, autoSave: true, autoPairLabs: false }
  });
  assert.strictEqual(notifyOnlyDecision.action, 'notify', 'autoGrab:false must emit notify instead of grab');

  // 28. Backoff & Jitter Polling Delays
  assert.strictEqual(RDSStorage.calculatePollDelayMs(0.1, false, 0), 1000, '1000ms hard floor must always apply');
  assert.strictEqual(RDSStorage.calculatePollDelayMs(2.0, true, 0, () => 0.0), 1500, 'Jitter min (-500ms)');
  assert.strictEqual(RDSStorage.calculatePollDelayMs(2.0, true, 0, () => 1.0), 2500, 'Jitter max (+500ms)');
  assert.strictEqual(RDSStorage.calculatePollDelayMs(2.0, false, 3), 16000, 'Exponential backoff 2s * 2^3 = 16s');
  assert.strictEqual(RDSStorage.calculatePollDelayMs(2.0, false, 10), 60000, 'Exponential backoff caps at 60000ms');

  // 29. Debug Logging Setting (default off) & RDSApp.log helper
  const defaultDebugSettings = await RDSStorage.getSettings();
  assert.strictEqual(defaultDebugSettings.debug, false, 'debug setting must default to false');

  const vm = require('vm');
  let capturedLogs = [];
  const logSandbox = {
    console: {
      log: (...a) => capturedLogs.push(['log', ...a]),
      warn: (...a) => capturedLogs.push(['warn', ...a]),
      error: (...a) => capturedLogs.push(['error', ...a])
    },
    URL
  };
  logSandbox.window = logSandbox;
  logSandbox.globalThis = logSandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'content', 'page-utils.js'), 'utf8'), logSandbox);

  logSandbox.RDSApp.log('hidden message');
  logSandbox.RDSApp.log.warn('hidden warn');
  assert.strictEqual(capturedLogs.length, 0, 'RDSApp.log must stay silent when debug is off');

  logSandbox.RDSApp.state.settings.debug = true;
  logSandbox.RDSApp.log('visible message');
  logSandbox.RDSApp.log.warn('visible warn');
  assert.strictEqual(capturedLogs.length, 2, 'RDSApp.log must forward logs when debug is true');

  // 30. Regression: Prefix Section Collision (PHY108L.1 must NEVER match PHY108L.13)
  assert.strictEqual(RDSDecision.rowCellMatchesSection('PHY108L.13', 'PHY108L.1'), false);
  assert.strictEqual(RDSDecision.rowCellMatchesSection('PHY108L.10', 'PHY108L.1'), false);
  assert.strictEqual(RDSDecision.rowCellMatchesSection(' PHY 108L . 1 ', 'PHY108L.1'), true);

  const collisionHtml = `
    <table id="courseList">
      <tr id="clistPHY108L13">
        <td onclick="addNewCourses('PHY108L','13')">PHY108L.13</td>
        <td>20(25)</td>
        <td>MW 08:00 AM - 09:30 AM</td>
      </tr>
    </table>
  `;
  const parsedCollision = RDSDecision.getAvailableSectionsFromHtml(collisionHtml);
  const phyChain = RDSParser.expandAllGroups(
    RDSParser.parseSectionGroups('PHY108L.1>PHY108L.3>PHY108L.5>PHY108L.10'),
    parsedCollision.sections
  )[0];
  const phyDecision = RDSDecision.evaluateGroupDecision({
    group: phyChain,
    available: parsedCollision.sections,
    advised: { sections: new Set(), items: [] },
    rowsBySection: parsedCollision.rowsBySection,
    settings: { autoGrab: true, autoSave: true, autoPairLabs: false }
  });
  assert.strictEqual(phyDecision.action, 'all_hidden_full', 'Must NOT match PHY108L.13 for PHY108L.1');

  // Verify getSectionRowData DOM fallback rejects PHY108L.13 when looking up PHY108L.1
  const fakeDoc = {
    getElementById: () => null,
    querySelectorAll: () => [{
      querySelector: () => ({ textContent: 'PHY108L.13' }),
      getElementsByTagName: () => [{ textContent: 'PHY108L.13', getAttribute: () => "addNewCourses('PHY108L','13')" }, { textContent: '20(25)' }],
      textContent: 'PHY108L.13 20(25)'
    }]
  };
  const collisionVm = {
    console, URL, document: fakeDoc, RDSParser, RDSFinals, RDSDecision
  };
  collisionVm.window = collisionVm;
  collisionVm.globalThis = collisionVm;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'content', 'page-utils.js'), 'utf8'), collisionVm);
  assert.strictEqual(
    collisionVm.RDSApp.pageUtils.getSectionRowData('PHY108L.1', fakeDoc),
    null,
    'getSectionRowData must return null instead of matching PHY108L.13'
  );

  console.log('All RDSParser, Storage, Decision & Updater unit tests PASSED successfully!');
})();

