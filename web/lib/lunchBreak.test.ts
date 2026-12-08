import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLunchRule, INITIAL_LUNCH_RULE, lunchFor, lunchRuleOn, lunchRuleValues, lunchVersionOn, sameLunchRule, storedLunchVersion,
  validateLunchVersions, type LunchRule } from "./lunchBreak";

const ZONE = "America/Chicago";
// One hour between 10:30 and 13:30, the owner's example; Chicago is UTC-5 in October.
const RULE: LunchRule = { enabled: true, order: "LUNCH_THEN_DRIVE", durationMinutes: 60, earliestStartMinute: 630, latestEndMinute: 810 };
const SHIFT = { startMin: 480, endMin: 1020 };

test("a day whose shift holds the window and has no overlapping time off gets the client's lunch", () => {
  assert.deepEqual(lunchFor(RULE, "2026-10-12", SHIFT, [], ZONE),
    { earliestStart: "2026-10-12T15:30:00.000Z", latestEnd: "2026-10-12T18:30:00.000Z", durationMinutes: 60, order: "LUNCH_THEN_DRIVE" });
  assert.equal(lunchFor({ ...RULE, enabled: false }, "2026-10-12", SHIFT, [], ZONE), null, "Lunch off is no lunch");
  assert.equal(lunchFor({ ...RULE, order: "DRIVE_THEN_LUNCH" }, "2026-10-12", SHIFT, [], ZONE)?.order, "DRIVE_THEN_LUNCH", "The client's order is sent");
});

test("time off overlapping the window skips lunch, and time off touching its edge does not", () => {
  assert.equal(lunchFor(RULE, "2026-10-12", SHIFT, [{ startMin: 720, endMin: 780 }], ZONE), null);
  assert.equal(lunchFor(RULE, "2026-10-12", SHIFT, [{ startMin: 600, endMin: 631 }], ZONE), null, "One minute inside the window is an overlap");
  assert.notEqual(lunchFor(RULE, "2026-10-12", SHIFT, [{ startMin: 480, endMin: 630 }], ZONE), null, "Ending as the window opens");
  assert.notEqual(lunchFor(RULE, "2026-10-12", SHIFT, [{ startMin: 810, endMin: 900 }], ZONE), null, "Starting as the window closes");
});

test("a shift that does not contain the whole window skips lunch", () => {
  assert.equal(lunchFor(RULE, "2026-10-12", { startMin: 660, endMin: 1020 }, [], ZONE), null, "Starts inside the window");
  assert.equal(lunchFor(RULE, "2026-10-12", { startMin: 480, endMin: 780 }, [], ZONE), null, "Ends inside the window");
  assert.notEqual(lunchFor(RULE, "2026-10-12", { startMin: 630, endMin: 810 }, [], ZONE), null, "A shift exactly the window");
});

test("on a clock-change date the window is resolved like a shift, and a window the change shortens below the lunch is skipped", () => {
  // 2027-03-14: Chicago springs forward at 02:00, so 01:00 to 03:00 local is one real hour.
  const night: LunchRule = { enabled: true, order: "DRIVE_THEN_LUNCH", durationMinutes: 90, earliestStartMinute: 60, latestEndMinute: 180 };
  assert.equal(lunchFor(night, "2027-03-14", { startMin: 0, endMin: 1440 }, [], ZONE), null);
  assert.deepEqual(lunchFor({ ...night, durationMinutes: 60 }, "2027-03-14", { startMin: 0, endMin: 1440 }, [], ZONE),
    { earliestStart: "2027-03-14T07:00:00.000Z", latestEnd: "2027-03-14T08:00:00.000Z", durationMinutes: 60, order: "DRIVE_THEN_LUNCH" });
  // Midday is in daylight time (UTC-5) after the change.
  assert.equal(lunchFor(RULE, "2027-03-14", SHIFT, [], ZONE)?.earliestStart, "2027-03-14T15:30:00.000Z");
  assert.equal(lunchFor(RULE, "2027-01-12", SHIFT, [], ZONE)?.earliestStart, "2027-01-12T16:30:00.000Z", "Standard time is UTC-6");
});

test("a rule that cannot be sent is an error, never a day without lunch", () => {
  for (const broken of [{ durationMinutes: 14 }, { durationMinutes: 181 }, { durationMinutes: 60.5 }, { earliestStartMinute: -1 },
    { latestEndMinute: 1441 }, { earliestStartMinute: 760 }, { durationMinutes: Number.NaN }])
    assert.throws(() => checkLunchRule({ ...RULE, ...broken }), /Invalid lunch/, JSON.stringify(broken));
  // An order outside the two fails, even on a rule that is off.
  // Set at run time, as a stored row written around the CHECK constraint would arrive; the type cannot express it.
  const unknownOrder: LunchRule = { ...RULE, enabled: false };
  Object.assign(unknownOrder, { order: "EITHER" });
  assert.throws(() => checkLunchRule(unknownOrder));
  assert.throws(() => lunchFor({ ...RULE, enabled: false, durationMinutes: 0 }, "2026-10-12", SHIFT, [], ZONE), /Invalid lunch duration/,
    "Even a rule that is off is checked");
});

const stamp = (date: string) => new Date(`${date}T00:00:00Z`);

test("a date takes the latest version starting on or before it, so a change applies from its own date on", () => {
  const later = { ...INITIAL_LUNCH_RULE, enabled: true, order: "DRIVE_THEN_LUNCH" as const };
  const versions = [{ effectiveDate: stamp("2026-12-22"), rule: later }, { effectiveDate: stamp("1900-01-01"), rule: INITIAL_LUNCH_RULE }];
  assert.deepEqual(lunchRuleOn(versions, "2026-12-21"), INITIAL_LUNCH_RULE, "The day before keeps the rule it was booked with");
  assert.deepEqual(lunchRuleOn(versions, "2026-12-22"), later);
  assert.deepEqual(lunchRuleOn(versions, "2027-03-01"), later);
  assert.equal(lunchVersionOn(versions, "2026-12-22").effectiveDate.toISOString(), "2026-12-22T00:00:00.000Z");
  assert.deepEqual(validateLunchVersions(versions).map(version => version.effectiveDate.toISOString().slice(0, 10)), ["1900-01-01", "2026-12-22"]);
});

test("a missing, doubled, off-midnight or broken version is an error, never a day without lunch", () => {
  assert.throws(() => lunchRuleOn([], "2026-12-22"), /missing/);
  assert.throws(() => lunchRuleOn([{ effectiveDate: stamp("2026-12-23"), rule: INITIAL_LUNCH_RULE }], "2026-12-22"), /missing for 2026-12-22/);
  assert.throws(() => validateLunchVersions([{ effectiveDate: stamp("2026-12-22"), rule: INITIAL_LUNCH_RULE },
    { effectiveDate: stamp("2026-12-22"), rule: INITIAL_LUNCH_RULE }]), /Two lunch rules start on 2026-12-22/);
  assert.throws(() => validateLunchVersions([{ effectiveDate: new Date("2026-12-22T06:00:00Z"), rule: INITIAL_LUNCH_RULE }]), /Invalid lunch rule date/);
  assert.throws(() => validateLunchVersions([{ effectiveDate: new Date(Number.NaN), rule: INITIAL_LUNCH_RULE }]), /Invalid lunch rule date/);
  assert.throws(() => validateLunchVersions([{ effectiveDate: stamp("1900-01-01"), rule: { ...INITIAL_LUNCH_RULE, durationMinutes: 0 } }]),
    /Invalid lunch duration/);
  assert.throws(() => lunchRuleOn([{ effectiveDate: stamp("1900-01-01"), rule: INITIAL_LUNCH_RULE }], "12/22/2026"), /Invalid date/);
});

test("a stored version is read with its order checked, and a rule is stored as its columns", () => {
  const row = { effectiveDate: stamp("2026-12-22"), enabled: true, durationMinutes: 45, earliestStartMinute: 660, latestEndMinute: 705, order: "DRIVE_THEN_LUNCH" };
  assert.deepEqual(storedLunchVersion(row), { effectiveDate: row.effectiveDate,
    rule: { enabled: true, order: "DRIVE_THEN_LUNCH", durationMinutes: 45, earliestStartMinute: 660, latestEndMinute: 705 } }, "A window exactly the lunch");
  // A stored row outside the bounds (written around the CHECK constraints) fails instead of being sent or skipped.
  assert.throws(() => storedLunchVersion({ ...row, order: "EITHER" }));
  assert.throws(() => storedLunchVersion({ ...row, latestEndMinute: 700 }), /Invalid lunch window/);
  assert.deepEqual(lunchRuleValues(INITIAL_LUNCH_RULE), { enabled: false, durationMinutes: 60, earliestStartMinute: 630, latestEndMinute: 810,
    order: "LUNCH_THEN_DRIVE" }, "A new client starts with lunch off and the example window kept for turning it on");
  assert.throws(() => lunchRuleValues({ ...INITIAL_LUNCH_RULE, earliestStartMinute: 800 }), /Invalid lunch window/);
  assert.equal(sameLunchRule(INITIAL_LUNCH_RULE, { ...INITIAL_LUNCH_RULE }), true);
  assert.equal(sameLunchRule(INITIAL_LUNCH_RULE, { ...INITIAL_LUNCH_RULE, order: "DRIVE_THEN_LUNCH" }), false);
});
