import { test } from "node:test";
import assert from "node:assert/strict";
import { INITIAL_LUNCH_RULE, lunchRuleOn, type LunchRule, type LunchRuleVersion } from "./lunchBreak";
import { affectedDays, cancelledVersions, changedDates, currentAndUpcoming, immediateDate, proposedVersions, scheduledDate } from "./lunchRuleChangeCore";
import type { RouteEvaluation } from "./schedulerApi";

const stamp = (date: string) => new Date(`${date}T00:00:00Z`);
const on: LunchRule = { ...INITIAL_LUNCH_RULE, enabled: true };
const driveFirst: LunchRule = { ...on, order: "DRIVE_THEN_LUNCH" };
const dates = (versions: readonly LunchRuleVersion[]) => versions.map(version => version.effectiveDate.toISOString().slice(0, 10));

test("a scheduled change starts the day after the booking horizon cap, an immediate one today until 6 a.m., then tomorrow", () => {
  // Tuesday 2026-12-08 in Chicago: ten weekdays from tomorrow end on Tuesday 2026-12-22, so the change starts the 23rd.
  assert.equal(scheduledDate(10, new Date("2026-12-08T18:00:00Z")), "2026-12-23");
  assert.equal(scheduledDate(1, new Date("2026-12-11T18:00:00Z")), "2026-12-15", "Friday: one weekday ahead is Monday");
  assert.equal(immediateDate("2026-12-08", false), "2026-12-08", "Before the freeze, today's routes can still change");
  assert.equal(immediateDate("2026-12-08", true), "2026-12-09", "After it, technicians are already out on today's routes");
});

test("a client has one rule in effect and the changes still to come in date order", () => {
  const versions = [{ effectiveDate: stamp("2026-12-23"), rule: driveFirst }, { effectiveDate: stamp("1900-01-01"), rule: INITIAL_LUNCH_RULE },
    { effectiveDate: stamp("2026-12-09"), rule: on }];
  const { current, upcoming } = currentAndUpcoming(versions, "2026-12-08");
  assert.deepEqual([current.rule, ...upcoming.map(version => version.rule)], [INITIAL_LUNCH_RULE, on, driveFirst]);
  assert.deepEqual(currentAndUpcoming(versions, "2026-12-23").upcoming, [], "A change is current from its own date");
  assert.throws(() => currentAndUpcoming([{ effectiveDate: stamp("2026-12-23"), rule: on }], "2026-12-08"), /missing for 2026-12-08/);
});

test("a save keeps the versions before its date and replaces the ones from it on", () => {
  const versions = [{ effectiveDate: stamp("1900-01-01"), rule: on }, { effectiveDate: stamp("2026-12-20"), rule: driveFirst }];
  const shorter = { ...on, durationMinutes: 30 };
  // Applied after today's freeze, a change starts tomorrow; one scheduled later after the horizon keeps it.
  const applied = proposedVersions(versions.slice(0, 1), "2026-12-08", "2026-12-09", driveFirst);
  assert.deepEqual(dates(proposedVersions(applied, "2026-12-08", "2026-12-23", shorter)), ["1900-01-01", "2026-12-09", "2026-12-23"],
    "A scheduled change never undoes one already applied sooner");
  assert.deepEqual(lunchRuleOn(proposedVersions(applied, "2026-12-08", "2026-12-23", shorter), "2026-12-09"), driveFirst);
  // Applied now, a change replaces every one still to come.
  assert.deepEqual(dates(proposedVersions(versions, "2026-12-08", "2026-12-09", shorter)), ["1900-01-01", "2026-12-09"]);
  assert.deepEqual(dates(proposedVersions(versions, "2026-12-08", "2026-12-23", shorter)), ["1900-01-01", "2026-12-20", "2026-12-23"]);
  assert.deepEqual(dates(proposedVersions(versions, "2026-12-08", "2026-12-20", shorter)), ["1900-01-01", "2026-12-20"], "Saving from the same date replaces it");
  assert.deepEqual(dates(proposedVersions(versions, "2026-12-08", "2026-12-09", on)), ["1900-01-01"],
    "Saving the rule in effect adds no version, so it cancels the changes after it");
  // Applied before the freeze, a change starts today and takes the place of a version saved earlier today.
  const today = [...versions.slice(0, 1), { effectiveDate: stamp("2026-12-08"), rule: shorter }];
  assert.deepEqual(proposedVersions(today, "2026-12-08", "2026-12-08", driveFirst).map(version => [version.effectiveDate.toISOString().slice(0, 10), version.rule.order]),
    [["1900-01-01", "LUNCH_THEN_DRIVE"], ["2026-12-08", "DRIVE_THEN_LUNCH"]]);
  assert.throws(() => proposedVersions(versions, "2026-12-08", "2026-12-07", on), /before today/);
});

test("cancelling removes the last change still to come, so the rule before it applies again", () => {
  const versions = [{ effectiveDate: stamp("1900-01-01"), rule: on }, { effectiveDate: stamp("2026-12-09"), rule: driveFirst },
    { effectiveDate: stamp("2026-12-23"), rule: INITIAL_LUNCH_RULE }];
  assert.deepEqual(dates(cancelledVersions(versions, "2026-12-08")), ["1900-01-01", "2026-12-09"]);
  assert.deepEqual(dates(cancelledVersions(cancelledVersions(versions, "2026-12-08"), "2026-12-08")), ["1900-01-01"]);
  assert.throws(() => cancelledVersions(versions.slice(0, 1), "2026-12-08"), /No lunch rule change is pending/);
  assert.throws(() => cancelledVersions(versions, "2026-12-23"), /No lunch rule change is pending/, "A change already started is not pending");
});

test("only dates whose rule the change moves are checked", () => {
  const current = [{ effectiveDate: stamp("1900-01-01"), rule: on }];
  const proposed = proposedVersions(current, "2026-12-08", "2026-12-23", driveFirst);
  assert.deepEqual(changedDates(current, proposed, ["2026-12-23", "2026-12-09", "2026-12-22", "2027-01-04", "2026-12-23"]), ["2026-12-23", "2027-01-04"]);
  assert.deepEqual(changedDates(current, current, ["2026-12-09"]), []);
});

const evaluation = (routed: string[], unheld: Array<[string, NonNullable<RouteEvaluation["unheldTechnicianDays"]>[number]["reason"]]>,
  date = "2026-12-09"): RouteEvaluation => ({
  feasible: unheld.length === 0, routes: routed.map(technicianId => ({ technicianId, serviceDate: date, stops: [] })), skippedTechnicianDays: [],
  unheldTechnicianDays: unheld.map(([technicianId, reason]) => ({ technicianId, serviceDate: date, reason })), costCents: 0, overtimeMinutes: 0 });

test("a change affects only the technician-days it breaks, never one that already does not hold", () => {
  const before = evaluation(["tech-2", "tech-4", "tech-5"], [["tech-1", "NO_ROOM_FOR_LUNCH"], ["tech-3", "NO_ROOM_FOR_LUNCH"]]);
  // Switching repairs tech-1 and tech-3 and breaks nobody: nothing affected, so it can apply now.
  assert.deepEqual(affectedDays("2026-12-09", before, evaluation(["tech-1", "tech-2", "tech-3", "tech-4", "tech-5"], [])), []);
  // Switching back breaks them again, but they do not hold today, so only a newly broken day counts.
  const after = evaluation(["tech-2", "tech-5"], [["tech-1", "NO_ROOM_FOR_LUNCH"], ["tech-4", "NO_ROOM_FOR_LUNCH"], ["tech-3", "PLANNED_STARTS_NOT_KEPT"]]);
  assert.deepEqual(affectedDays("2026-12-09", before, after), [{ technicianId: "tech-4", serviceDate: "2026-12-09", reason: "NO_ROOM_FOR_LUNCH" }]);
  // A day whose appointments are repeated or unassigned holds nothing now, so nothing on it is affected.
  assert.deepEqual(affectedDays("2026-12-09", evaluation([], []), after), []);
});

test("an evaluation timed again, or for another date, is a fault", () => {
  const { unheldTechnicianDays: _list, ...retimed } = evaluation(["tech-1"], []);
  assert.throws(() => affectedDays("2026-12-09", retimed, evaluation(["tech-1"], [])), /current evaluation of 2026-12-09 was timed again/);
  assert.throws(() => affectedDays("2026-12-09", evaluation(["tech-1"], []), retimed), /proposed evaluation of 2026-12-09 was timed again/);
  assert.throws(() => affectedDays("2026-12-09", evaluation(["tech-1"], [], "2026-12-10"), evaluation(["tech-1"], [])), /answered for 2026-12-10/);
});
