import { test } from "node:test";
import assert from "node:assert/strict";
import { lunchLine } from "./lunchRoomCore";
import { localMinute } from "./zonedTime";
import type { DrawnStretch } from "./apiScheduleDriveCore";
import type { LunchOrder } from "./lunchBreak";
import type { PublicSnapshot } from "./publicApi";

const DATE = "2027-01-12", ZONE = "America/Chicago", AXIS = { start: 660, end: 810 };
const at = (minute: number, date = DATE) => localMinute(date, minute, false, ZONE).toISOString();
const place = { lat: 41.2, lng: -95.9 };

/** A technician's day: visits as [start, minutes], lunch 11:00 to 13:30 unless said otherwise. */
function day(visits: ReadonlyArray<readonly [number, number]>, options: { minutes?: number; order?: LunchOrder; lunch?: boolean; shift?: readonly [number, number]; absences?: ReadonlyArray<readonly [number, number]>; date?: string } = {}): PublicSnapshot {
  const { minutes = 30, order = "LUNCH_THEN_DRIVE", lunch = true, shift = [480, 1020], absences = [], date = DATE } = options;
  return { metroId: "omaha", timeZone: ZONE, rates: { regularHourly: "20", overtimeHourly: "30", mileagePerMile: "0.5", travelBufferPct: "0", travelBufferMinutes: 0 },
    policy: { fairnessBudget: "0.02", dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, bookingDeadlineMs: 5000, regularWindowThreshold: 2 },
    technicians: [{ id: "a", qualifications: [] }],
    technicianDays: [{ technicianId: "a", serviceDate: date, lastModified: "2026-10-01T00:00:00.000Z", shift: { start: at(shift[0], date), end: at(shift[1], date) },
      absences: absences.map(([start, end]) => ({ start: at(start, date), end: at(end, date) })), start: place, end: place, maxPaidMinutes: 540,
      ...(lunch ? { lunch: { earliestStart: at(AXIS.start, date), latestEnd: at(AXIS.end, date), durationMinutes: minutes, order } } : {}) }],
    appointments: visits.map(([start, length], index) => ({ id: `v${index}`, technicianId: "a", serviceDate: date, serviceId: "svc", durationMinutes: length, window: { start: at(480, date), end: at(1020, date) },
      location: { address: { line1: "1 Main St", city: "Omaha", state: "NE", postalCode: "68102" } }, sequence: index, plannedStart: at(start, date) })) };
}
/** One stretch over visits `from` to the last, with its drives in minutes. */
const stretch = (count: number, drives: readonly number[], from = 0): DrawnStretch => ({ appointmentIds: Array.from({ length: count }, (_, index) => `v${from + index}`), legs: drives.map(minutes => ({ seconds: minutes * 60, meters: 1000, minutes })) });
const line = (snapshot: PublicSnapshot, stretches: DrawnStretch[], order: LunchOrder = "LUNCH_THEN_DRIVE", date = DATE) => lunchLine(snapshot, "a", date, stretches, "NO_ROOM_FOR_LUNCH", order, AXIS);

test("lunch, then drive: the longest gap beside a visit, less the drive to the next one, is the free time", () => {
  // 10:30 to 11:40, then 15 free and a 20 minute drive to 12:15, until 13:25; the next drive leaves nothing before 13:30.
  const shown = line(day([[630, 70], [735, 70], [830, 60]]), [stretch(3, [20, 20, 20, 20])]);
  assert.deepEqual(shown, { freeMinutes: 15, parts: [{ kind: "visit", start: 660, end: 700 }, { kind: "free", start: 700, end: 715 }, { kind: "drive", start: 715, end: 735 },
    { kind: "visit", start: 735, end: 805 }, { kind: "drive", start: 810 - 0, end: 810 }].filter(part => part.start < part.end) });
});

test("drive, then lunch: the free time stands after the drive, before the visit", () => {
  const shown = line(day([[630, 70], [735, 70], [830, 60]], { order: "DRIVE_THEN_LUNCH" }), [stretch(3, [20, 20, 20, 20])], "DRIVE_THEN_LUNCH");
  assert.equal(shown?.freeMinutes, 15);
  assert.deepEqual(shown.parts.slice(0, 4), [{ kind: "visit", start: 660, end: 700 }, { kind: "drive", start: 700, end: 720 }, { kind: "free", start: 720, end: 735 }, { kind: "visit", start: 735, end: 805 }]);
});

test("visits back to back leave none, which is counted and not drawn", () => {
  const shown = line(day([[600, 80], [700, 120]]), [stretch(2, [20, 20, 20])]);
  assert.equal(shown?.freeMinutes, 0);
  assert.deepEqual(shown.parts.map(part => part.kind), ["visit", "drive", "visit"]);
});

test("a lunch may be taken off the clock at the start point, and at the end point after the last drive", () => {
  // The first visit starts at 11:40 after a 20 minute drive, so 11:00 to 11:20 is free at the start point.
  assert.deepEqual(line(day([[700, 120]]), [stretch(1, [20, 20])])?.parts[0], { kind: "free", start: 660, end: 680 });
  // The last visit ends at 12:50 and the technician is home at 13:10, which leaves 20 minutes; beside the visit there are 40.
  const end = line(day([[600, 170]], { minutes: 45, shift: [480, 1020] }), [stretch(1, [20, 20])]);
  assert.equal(end?.freeMinutes, 40);
  assert.deepEqual(end.parts.filter(part => part.kind !== "visit"), [{ kind: "free", start: 770, end: 810 }], "The drive home moves past the lunch, out of the window shown");
});

test("driving first, a lunch before the first visit is taken there, once the shift and the drive allow it", () => {
  // The shift starts at 11:00, so the technician is there at 11:20 at the earliest and eats until the visit at 11:45.
  const shown = line(day([[705, 105]], { order: "DRIVE_THEN_LUNCH", shift: [660, 1020] }), [stretch(1, [20, 20])], "DRIVE_THEN_LUNCH");
  assert.equal(shown?.freeMinutes, 25);
  const start = line(day([[700, 110]], { order: "DRIVE_THEN_LUNCH", shift: [660, 1020] }), [stretch(1, [30, 20])], "DRIVE_THEN_LUNCH");
  assert.deepEqual(start?.parts.slice(0, 2), [{ kind: "free", start: 660, end: 670 }, { kind: "drive", start: 670, end: 700 }]);
});

test("only the working stretch that holds the window counts, and an absence ends it", () => {
  // Off from 14:00 to 15:00: the visit after it is another stretch, whose free time is no use to a lunch at midday.
  const shown = line(day([[600, 200], [910, 60]], { absences: [[840, 900]] }), [stretch(1, [20, 20]), stretch(1, [5, 20], 1)]);
  assert.equal(shown?.freeMinutes, 10, "From 13:20 to 13:30, with the drive home after it and before the absence");
  assert.equal(line(day([[600, 200], [830, 60]], { absences: [[840, 900]] }), [stretch(2, [20, 5, 20])]), null, "A visit planned into the absence has no stretch to be drawn in");
});

test("no free time is claimed where the scheduler's answer is not explained by it", () => {
  // Three hours are free, so something else is in the way: the day is drawn without a number.
  const shown = line(day([[480, 60], [900, 60]]), [stretch(2, [10, 10, 10])]);
  assert.equal(shown?.freeMinutes, null);
  assert.equal(shown.parts.some(part => part.kind === "free"), false);
});

test("a day that no longer fits for another reason shows its visits and drives alone", () => {
  const snapshot = day([[630, 70], [735, 70]], { lunch: false });
  const shown = lunchLine(snapshot, "a", DATE, [stretch(2, [20, 20, 20])], "PLANNED_STARTS_NOT_KEPT", "LUNCH_THEN_DRIVE", AXIS);
  assert.equal(shown?.freeMinutes, null);
  assert.deepEqual([...new Set(shown.parts.map(part => part.kind))].sort(), ["drive", "visit"]);
  assert.throws(() => lunchLine(snapshot, "a", DATE, [], "NO_ROOM_FOR_LUNCH", "LUNCH_THEN_DRIVE", AXIS), /does not carry/);
  assert.throws(() => lunchLine(snapshot, "b", DATE, [], "PLANNED_STARTS_NOT_KEPT", "LUNCH_THEN_DRIVE", AXIS), /does not work/);
});

test("times are the clock's, also on the day it changes", () => {
  const spring = "2027-03-14", shown = line(day([[630, 70], [735, 70], [830, 60]], { date: spring }), [stretch(3, [20, 20, 20, 20])], "LUNCH_THEN_DRIVE", spring);
  assert.deepEqual(shown?.parts.find(part => part.kind === "free"), { kind: "free", start: 700, end: 715 });
});
