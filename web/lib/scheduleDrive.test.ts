import { test } from "node:test";
import assert from "node:assert/strict";
import type { InsertionGap, InsertionTechnicianDay, RouteInsertions } from "./insertionContract";
import type { Original } from "./placementRules";
import { attachedDrive, lunchSplit, ownDriveMinutes, previewDrives, type Endpoints, type TimedVisit, type VisitDrive } from "./scheduleDrive";

const DATE = "2026-11-18";
const leg = (bufferedMinutes: number) => ({ seconds: bufferedMinutes * 50, meters: bufferedMinutes * 900, bufferedMinutes });
/** A gap with the leg into the job, the leg out of it, and the leg it replaces; `null` legs make it a gap with no road route. */
const gap = (after: string | undefined, before: string | undefined, legs: [number, number, number] | null): InsertionGap => ({
  ...(after === undefined ? {} : { afterAppointmentId: after }), ...(before === undefined ? {} : { beforeAppointmentId: before }),
  ...(legs === null ? { routable: false } : { routable: true, toJob: leg(legs[0]), fromJob: leg(legs[1]), replaced: leg(legs[2]),
    addedSeconds: 0, addedMeters: 0, addedBufferedMinutes: legs[0] + legs[1] - legs[2] }), starts: [] });
const day = (technicianId: string, gaps: InsertionGap[]): InsertionTechnicianDay => ({ technicianId, serviceDate: DATE, holdsAsGiven: true, qualified: true, gaps });

/** Route `a` is x, y, w from the depot to home; route `b` is v alone, a depot round trip. */
const visits = new Map<string, VisitDrive>([
  ["x", { before: { minutes: 14, from: "DEPOT" }, after: { minutes: 5, to: "NEXT" } }],
  ["y", { before: { minutes: 5, from: "PREVIOUS" }, after: { minutes: 6, to: "NEXT" } }],
  ["w", { before: { minutes: 6, from: "PREVIOUS" }, after: { minutes: 20, to: "HOME" } }],
  ["v", { before: { minutes: 10, from: "DEPOT" }, after: { minutes: 9, to: "DEPOT" } }],
]);
const endpoints: Endpoints = new Map([["a", { departure: "DEPOT", returnTo: "HOME" }], ["b", { departure: "DEPOT", returnTo: "DEPOT" }]]);
/** The answer for moving y, computed without it: on a, x now drives straight to w (11 minutes). */
const answer: RouteInsertions = { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
  day("a", [gap(undefined, "x", [9, 13, 14]), gap("x", "w", [5, 7, 11]), gap("w", undefined, [8, 21, 20])]),
  day("b", [gap(undefined, "v", [7, 8, 10]), gap("v", undefined, [12, 13, 9])]),
] };
const movingY: Original = { appointmentId: "y", technicianId: "a", serviceDate: DATE, window: { start: `${DATE}T16:00:00Z`, end: `${DATE}T18:00:00Z` },
  plannedStart: `${DATE}T16:30:00Z`, afterAppointmentId: "x", beforeAppointmentId: "w" };

test("lunch then drive draws each leg with the visit it leads to; drive then lunch with the visit it leaves", () => {
  const x = visits.get("x"), y = visits.get("y"), w = visits.get("w"), v = visits.get("v");
  assert.ok(x !== undefined && y !== undefined && w !== undefined && v !== undefined);
  // Lunch, then drive: every visit carries its drive in; only the last also carries the drive to the end point.
  assert.deepEqual(attachedDrive(x, "LUNCH_THEN_DRIVE"), { before: { minutes: 14, from: "DEPOT" }, after: null });
  assert.deepEqual(attachedDrive(y, "LUNCH_THEN_DRIVE"), { before: { minutes: 5, from: "PREVIOUS" }, after: null });
  assert.deepEqual(attachedDrive(w, "LUNCH_THEN_DRIVE"), { before: { minutes: 6, from: "PREVIOUS" }, after: { minutes: 20, to: "HOME" } });
  // Drive, then lunch: every visit carries its drive out; only the first also carries the drive from the start point.
  assert.deepEqual(attachedDrive(x, "DRIVE_THEN_LUNCH"), { before: { minutes: 14, from: "DEPOT" }, after: { minutes: 5, to: "NEXT" } });
  assert.deepEqual(attachedDrive(y, "DRIVE_THEN_LUNCH"), { before: null, after: { minutes: 6, to: "NEXT" } });
  assert.deepEqual(attachedDrive(w, "DRIVE_THEN_LUNCH"), { before: null, after: { minutes: 20, to: "HOME" } });
  // A lone visit carries both end point legs under either order.
  for (const order of ["LUNCH_THEN_DRIVE", "DRIVE_THEN_LUNCH"] as const) assert.deepEqual(attachedDrive(v, order), v);
  // Either way every leg is drawn exactly once, which is also each day's total.
  for (const order of ["LUNCH_THEN_DRIVE", "DRIVE_THEN_LUNCH"] as const) {
    let total = 0;
    for (const drive of [x, y, w]) {
      const legs = attachedDrive(drive, order);
      total += (legs.before?.minutes ?? 0) + (legs.after?.minutes ?? 0);
    }
    assert.equal(total, 14 + 5 + 6 + 20, order);
  }
  assert.equal([x, y, w].reduce((sum, drive) => sum + ownDriveMinutes(drive), 0), 14 + 5 + 6 + 20);
});

test("a moved visit leaves its place: the visit before it drives straight on to the visit after it", () => {
  const preview = previewDrives(visits, endpoints, answer, movingY, null);
  assert.equal(preview.visits.has("y"), false, "The moved visit is drawn without its old legs");
  assert.deepEqual(preview.visits.get("x")?.after, { minutes: 11, to: "NEXT" });
  assert.deepEqual(preview.visits.get("w"), { before: { minutes: 11, from: "PREVIOUS" }, after: { minutes: 20, to: "HOME" } },
    "The same leg is the drive in of the visit after");
  assert.equal(preview.placed, null);
});

test("at its new place the visit before drives to it, and it drives on to the next stop or to the end point", () => {
  const afterV = previewDrives(visits, endpoints, answer, movingY, { technicianId: "b", serviceDate: DATE, afterAppointmentId: "v" });
  assert.deepEqual(afterV.visits.get("v"), { before: { minutes: 10, from: "DEPOT" }, after: { minutes: 12, to: "NEXT" } });
  assert.deepEqual(afterV.placed, { before: { minutes: 12, from: "PREVIOUS" }, after: { minutes: 13, to: "DEPOT" } }, "b's day is a depot round trip");
  assert.deepEqual(afterV.visits.get("x")?.after, { minutes: 11, to: "NEXT" }, "The old place is closed at the same time");

  const beforeV = previewDrives(visits, endpoints, answer, movingY, { technicianId: "b", serviceDate: DATE, beforeAppointmentId: "v" });
  assert.deepEqual(beforeV.placed, { before: { minutes: 7, from: "DEPOT" }, after: { minutes: 8, to: "NEXT" } }, "First of the day, it drives from the depot");
  assert.deepEqual(beforeV.visits.get("v"), { before: { minutes: 8, from: "PREVIOUS" }, after: { minutes: 9, to: "DEPOT" } },
    "v is no longer first, so it drives in from the placed visit, not the depot");
});

test("moving the first or last visit gives the start or end point's leg to its neighbor", () => {
  const firstAnswer: RouteInsertions = { ...answer, technicianDays: [day("a", [gap(undefined, "y", [9, 4, 16]), gap("y", "w", [6, 6, 6]), gap("w", undefined, [8, 21, 20])])] };
  const movingX: Original = { appointmentId: "x", technicianId: "a", serviceDate: DATE, window: movingY.window, plannedStart: movingY.plannedStart, beforeAppointmentId: "y" };
  assert.deepEqual(previewDrives(visits, endpoints, firstAnswer, movingX, null).visits.get("y")?.before, { minutes: 16, from: "DEPOT" });

  const lastAnswer: RouteInsertions = { ...answer, technicianDays: [day("a", [gap(undefined, "x", [9, 13, 14]), gap("x", "y", [5, 6, 5]), gap("y", undefined, [7, 20, 18])])] };
  const movingW: Original = { appointmentId: "w", technicianId: "a", serviceDate: DATE, window: movingY.window, plannedStart: movingY.plannedStart, afterAppointmentId: "y" };
  assert.deepEqual(previewDrives(visits, endpoints, lastAnswer, movingW, null).visits.get("y")?.after, { minutes: 18, to: "HOME" });
});

test("a leg the answer cannot give is not drawn: the neighbors go without drive rather than keep a leg that is gone", () => {
  const unroutable: RouteInsertions = { ...answer, technicianDays: [day("a", [gap("x", "w", null)]), day("b", [gap("v", undefined, null)])] };
  const preview = previewDrives(visits, endpoints, unroutable, movingY, { technicianId: "b", serviceDate: DATE, afterAppointmentId: "v" });
  assert.equal(preview.visits.has("x"), false);
  assert.equal(preview.visits.has("w"), false, "Both visits the gone leg joined lose it");
  assert.equal(preview.visits.has("v"), false);
  assert.equal(preview.placed, null);
  // A new job (no original) changes only its new place.
  const placing = previewDrives(visits, endpoints, answer, null, { technicianId: "a", serviceDate: DATE, afterAppointmentId: "x", beforeAppointmentId: "w" });
  assert.deepEqual(placing.visits.get("y"), visits.get("y"));
  assert.deepEqual(placing.visits.get("x")?.after, { minutes: 5, to: "NEXT" });
  assert.deepEqual(placing.visits.get("w")?.before, { minutes: 7, from: "PREVIOUS" });
  assert.deepEqual(placing.placed, { before: { minutes: 5, from: "PREVIOUS" }, after: { minutes: 7, to: "NEXT" } });
});

test("only a drive to or from an end point is ever drawn apart from its visit, against the lunch", () => {
  // One stretch from the depot: a 10:15 to 11:00, b 13:15 to 14:00, then home.
  const a: TimedVisit = { id: "a", start: 615, end: 660, drive: { before: { minutes: 17, from: "DEPOT" }, after: { minutes: 12, to: "NEXT" } } };
  const b: TimedVisit = { id: "b", start: 795, end: 840, drive: { before: { minutes: 12, from: "PREVIOUS" }, after: { minutes: 15, to: "HOME" } } };
  const midday = { start: 700, end: 760 }, early = { start: 540, end: 600 }, late = { start: 860, end: 920 };
  // Lunch, then drive: b carries the drive to it, which starts after a midday lunch already; eating at the last stop
  // moves the drive home after the lunch; a lunch before any visit is at the start point, before the drive out.
  assert.equal(lunchSplit([a, b], { ...midday, order: "LUNCH_THEN_DRIVE" }), null);
  assert.deepEqual(lunchSplit([a, b], { ...late, order: "LUNCH_THEN_DRIVE" }), { appointmentId: "b", edge: "after" }, "Eat at the last stop, then drive home");
  assert.equal(lunchSplit([a, b], { ...early, order: "LUNCH_THEN_DRIVE" }), null);
  // Drive, then lunch: a carries the drive on, which ends before a midday lunch already; eating at the first stop moves
  // the drive from the depot before the lunch; a lunch after the last visit is at the end point, after the drive back.
  assert.deepEqual(lunchSplit([a, b], { ...early, order: "DRIVE_THEN_LUNCH" }), { appointmentId: "a", edge: "before" });
  assert.equal(lunchSplit([a, b], { ...midday, order: "DRIVE_THEN_LUNCH" }), null);
  assert.equal(lunchSplit([a, b], { ...late, order: "DRIVE_THEN_LUNCH" }), null, "After the drive home, at the end point");
  // Between two stretches each visit has an end point leg beside the lunch: the order says which one moves.
  const c: TimedVisit = { ...b, id: "c", drive: { before: { minutes: 9, from: "HOME" }, after: { minutes: 15, to: "HOME" } } };
  const homeFromA: TimedVisit = { ...a, drive: { ...a.drive, after: { minutes: 12, to: "HOME" } } };
  assert.deepEqual(lunchSplit([homeFromA, c], { ...midday, order: "DRIVE_THEN_LUNCH" }), { appointmentId: "c", edge: "before" });
  assert.deepEqual(lunchSplit([homeFromA, c], { ...midday, order: "LUNCH_THEN_DRIVE" }), { appointmentId: "a", edge: "after" });
  assert.equal(lunchSplit([], { ...midday, order: "LUNCH_THEN_DRIVE" }), null);
  // A lunch ending exactly as a visit starts, or starting exactly as one ends, is beside that visit.
  assert.deepEqual(lunchSplit([a, b], { start: 840, end: 900, order: "LUNCH_THEN_DRIVE" }), { appointmentId: "b", edge: "after" });
  assert.deepEqual(lunchSplit([a, b], { start: 555, end: 615, order: "DRIVE_THEN_LUNCH" }), { appointmentId: "a", edge: "before" });
});
