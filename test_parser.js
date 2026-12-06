const assert = require('assert');
const RDSParser = require('./utils/parser.js');
const RDSStorage = require('./utils/storage.js');
const RDSUpdater = require('./utils/updater.js');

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

(async () => {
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

  console.log('All RDSParser, Storage & Updater unit tests PASSED successfully!');
})();

