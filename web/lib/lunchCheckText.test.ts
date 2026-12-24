import { test } from "node:test";
import assert from "node:assert/strict";
import type { LunchRule } from "./lunchBreak";
import { NOT_STARTED, type BlockedTechnician, type LunchCheckProgress } from "./lunchCheck";
import { axisMarks, blockedText, checkWords, firstShown, type CheckedChange, type CheckPhase } from "./lunchCheckText";

const ON: LunchRule = { enabled: true, order: "LUNCH_THEN_DRIVE", durationMinutes: 30, earliestStartMinute: 660, latestEndMinute: 810 }, OFF: LunchRule = { ...ON, enabled: false };
const DATES = ["2027-01-12", "2027-01-13", "2027-01-14", "2027-01-15"];
const change = (from: LunchRule, to: LunchRule, kind: CheckedChange["kind"] = "RULE", toToday = true): CheckedChange => ({ kind, from, to, toToday });
const someone = (technicianId: string, reason: BlockedTechnician["reason"] = "NO_ROOM_FOR_LUNCH"): BlockedTechnician => ({ technicianId, name: technicianId, color: "#2563eb", photoUrl: null, reason, line: null });
/** A finished check, with how many technicians each day leaves out. */
function checked(blocked: readonly number[], startDate: string, options: { today?: string; reason?: BlockedTechnician["reason"] } = {}): LunchCheckProgress {
  const dates = DATES.slice(0, blocked.length);
  return { start: { kind: "start", today: options.today ?? "2027-01-11", immediateDate: "2027-01-12", dates, axis: { start: 660, end: 810 } },
    days: dates.map((serviceDate, index) => ({ kind: "day", serviceDate, blocked: Array.from({ length: blocked[index] ?? 0 }, (_, each) => someone(`t${each}`, options.reason)) })), end: { kind: "done", startDate } };
}
const says = (of: CheckedChange, progress: LunchCheckProgress, phase: CheckPhase) => { const { title, line, action } = checkWords(of, progress, phase); return [title, line, action?.text ?? null]; };

test("while it runs, it names the day it is on", () => {
  const { start, days } = checked([0, 0, 0], "2027-01-12");
  assert.deepEqual(says(change(OFF, ON), { start, days: days.slice(0, 1), end: null }, "running"), ["Checking Booked Days", "Fitting a 30 min lunch into Wednesday the 13th.", null]);
  assert.equal(checkWords(change(ON, OFF), { start, days: [], end: null }, "running").line, "Taking lunch out of Tuesday the 12th.");
  assert.equal(checkWords(change(ON, ON, "CANCEL"), { start, days: [], end: null }, "running").line, "Fitting today's lunch into Tuesday the 12th.");
  assert.equal(checkWords(change(OFF, ON), NOT_STARTED, "running").line, "Looking up the booked days.");
});

test("with nothing in the way, it can start at once", () => {
  assert.deepEqual(says(change(OFF, ON), checked([0, 0], "2027-01-12"), "clear"),
    ["Lunch Can Start Tue, Jan 12", "Every booked day has room for it. Today's routes were set at 6 AM, so it can start tomorrow, Tuesday the 12th.", "Start Tue, Jan 12"]);
  assert.deepEqual(says(change(ON, OFF), checked([0], "2027-01-12", { today: "2027-01-12" }), "clear"),
    ["Lunch Can Stop Tue, Jan 12", "Every booked day works without it. Today's routes are not set yet, so it can stop today, Tuesday the 12th.", "Stop Tue, Jan 12"]);
  assert.equal(checkWords(change(ON, { ...ON, durationMinutes: 45 }), checked([], "2027-01-12"), "clear").line,
    "No days are booked, so nothing is in the way. Today's routes were set at 6 AM, so it can start tomorrow, Tuesday the 12th.");
});

test("what is in the way is named by how much of it there is", () => {
  const after = "Booked appointments keep their times, so lunch can start after";
  const line = (blocked: readonly number[], startDate: string, of = change(OFF, ON)) => checkWords(of, checked(blocked, startDate), "wait").line;
  assert.equal(line([0, 1, 0], "2027-01-14"), `Wednesday the 13th has no room for a 30 min lunch. ${after} it.`);
  assert.equal(line([0, 4, 0], "2027-01-14"), `4 technicians have no room for a 30 min lunch on Wednesday the 13th. ${after} that day.`);
  assert.equal(line([1, 2, 0], "2027-01-14"), `Tuesday the 12th and Wednesday the 13th have no room for a 30 min lunch. ${after} them.`);
  assert.equal(line([1, 2, 1, 0], "2027-01-15"), `3 booked days, the last on Thursday the 14th, have no room for a 30 min lunch. ${after} the last one.`);
  assert.equal(line([1], "2027-01-13", change(ON, { ...ON, order: "DRIVE_THEN_LUNCH" })), "Tuesday the 12th has no room for a 30 min lunch after the drive. Booked appointments keep their times, so the new lunch can start after it.");
  assert.deepEqual(says(change(ON, OFF), checked([0, 1], "2027-01-14", { reason: "PLANNED_STARTS_NOT_KEPT" }), "wait"),
    ["Lunch Can Stop Thu, Jan 14", "Wednesday the 13th no longer fits as planned without lunch. Booked appointments keep their times, so lunch can stop after it.", "Stop Thu, Jan 14"]);
});

test("cancelling a change says what it goes back to, and has nothing to press while a day is in the way", () => {
  assert.deepEqual(says(change(ON, OFF, "CANCEL"), checked([0, 0], "2027-01-12"), "clear"), ["The Change Can Be Cancelled", "Every booked day works without lunch. No appointments move.", "Cancel the Change"]);
  assert.deepEqual(says(change({ ...ON, durationMinutes: 45 }, ON, "CANCEL"), checked([1], "2027-01-13"), "wait"),
    ["The Change Can't Be Cancelled Yet", "Tuesday the 12th has no room for today's lunch. Move those appointments first, then cancel the change.", null]);
  assert.match(checkWords(change(OFF, ON, "CANCEL", false), checked([0], "2027-01-12"), "clear").line, /room for the lunch before it/, "It may go back to another change still to come");
});

test("a check that did not finish says why and saves nothing", () => {
  const failed = (failure: { message: string; busy: boolean } | null) => checkWords(change(OFF, ON), NOT_STARTED, "failed", failure).line;
  assert.equal(failed({ message: "The scheduler is busy. Try again shortly.", busy: true }), "The scheduler is busy, so the check stopped early. Nothing was saved. Try again shortly.");
  assert.equal(failed({ message: "Routing is not available", busy: false }), "Routing is not available. Nothing was saved.");
  assert.equal(failed(null), "The check stopped before it was done. Nothing was saved. Try again shortly.");
  assert.equal(checkWords(change(OFF, ON), NOT_STARTED, "stale").title, "The Schedule Changed");
  assert.equal(checkWords(change(OFF, ON), NOT_STARTED, "replaced").title, "The Lunch Break Changed");
});

test("a technician's free time is said only when it is known", () => {
  const free = (freeMinutes: number | null) => blockedText({ ...someone("a"), line: { parts: [], freeMinutes } }, 30);
  assert.deepEqual([free(15), free(0), free(null), blockedText(someone("a"), 30)], ["15 of 30 min", "None of 30 min", "No Room", "No Room"]);
  assert.equal(blockedText(someone("a", "PLANNED_STARTS_NOT_KEPT"), 30), "No Longer Fits");
});

test("a line's hours stay inside it, and are few enough to read", () => {
  assert.deepEqual(axisMarks({ start: 660, end: 810 }), [{ at: 0, text: "11 AM", side: "start" }, { at: 40, text: "12 PM", side: "middle" }, { at: 80, text: "1 PM", side: "middle" }]);
  assert.deepEqual(axisMarks({ start: 670, end: 700 }), [{ at: 0, text: "11:10 AM", side: "start" }]);
  for (let start = 0; start < 1440; start += 35) for (let end = start + 15; end <= 1440; end += 55) {
    const marks = axisMarks({ start, end });
    assert.ok(marks.length >= 1 && marks.length <= 6 && marks.every(mark => mark.at >= 0 && mark.at <= 100), `${start} to ${end}`);
  }
});

test("a long strip slides along with its day and stops at its ends", () => {
  assert.deepEqual([firstShown(10, 9), firstShown(20, 0), firstShown(20, 10), firstShown(20, 19), firstShown(20, 20)], [0, 0, 3, 5, 5]);
});
