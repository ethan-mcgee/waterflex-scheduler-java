import { test } from "node:test";
import assert from "node:assert/strict";
import { bufferedMinutes, scheduleDriveOf } from "./apiScheduleDriveCore";
import { driveLabel, driveMinutes, scheduleDrive, visitDrives, type ScheduleDrive } from "./scheduleDrive";
import type { PublicSnapshot } from "./publicApi";
import type { RouteEvaluation, RouteGeometry } from "./schedulerApi";

const DATE = "2026-10-14";
const location = (lat: number) => ({ lat, lng: -95.9 });
const window = { start: `${DATE}T14:00:00.000Z`, end: `${DATE}T18:00:00.000Z` };
const technicianDay = (technicianId: string) => ({ technicianId, serviceDate: DATE, lastModified: "2026-10-01T00:00:00.000Z",
  shift: { start: `${DATE}T13:00:00.000Z`, end: `${DATE}T22:00:00.000Z` }, absences: [], start: location(41.1), end: location(41.2), maxPaidMinutes: 540 });
const appointment = (id: string, technicianId: string, sequence: number) => ({ id, technicianId, serviceDate: DATE, serviceId: "svc", durationMinutes: 45,
  window, location: { address: { line1: "1 Main St", city: "Omaha", state: "NE", postalCode: "68102" } }, sequence, plannedStart: `${DATE}T15:00:00.000Z` });
// A 15 percent travel buffer plus 2 minutes: a 600-second leg is allowed ceil(690 / 60) + 2 = 14 minutes.
const snapshot: PublicSnapshot = { metroId: "omaha", timeZone: "America/Chicago",
  rates: { regularHourly: "20", overtimeHourly: "30", mileagePerMile: "0.5", travelBufferPct: "0.15", travelBufferMinutes: 2 },
  policy: { fairnessBudget: "0.02", dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, bookingDeadlineMs: 5000, regularWindowThreshold: 2 },
  technicians: [{ id: "a", qualifications: [] }, { id: "b", qualifications: [] }, { id: "c", qualifications: [] }],
  technicianDays: [technicianDay("a"), technicianDay("b"), technicianDay("c")],
  appointments: [appointment("x", "a", 0), appointment("y", "a", 1), appointment("w", "a", 2), appointment("z", "c", 0)] };
const leg = (segment: number, legIndex: number, seconds = 600) =>
  ({ segment, legIndex, seconds, meters: 3000, coordinates: [[-95.9, 41.1], [-95.8, 41.3]] as Array<[number, number]> });
const stop = (appointmentId: string, sequence: number) => ({ appointmentId, sequence, lat: 41.3, lng: -95.8, source: "HOST" as const });
/** `a` works two stretches around an absence: x alone, then y and w. `b` has no visits; `c` could not be located. */
const drawn = (legs = [leg(0, 0), leg(0, 1, 300), leg(1, 0), leg(1, 1, 120), leg(1, 2, 900)]): RouteGeometry => ({ routingIdentity: "omaha-map-v7",
  skippedTechnicianDays: [{ technicianId: "c", serviceDate: DATE, reason: "LOCATION_UNRESOLVED", message: "Stop z has no location." }],
  routes: [{ technicianId: "a", serviceDate: DATE, stops: [stop("w", 2), stop("x", 0), stop("y", 1)], legs },
    { technicianId: "b", serviceDate: DATE, stops: [], legs: [] }] });
const anchors = () => ({ departure: "DEPOT" as const, returnTo: "HOME" as const });

test("a leg's minutes are the scheduler's: road seconds raised by the travel buffer, rounded up, plus its fixed minutes", () => {
  assert.equal(bufferedMinutes(600, "0", 0), 10);
  assert.equal(bufferedMinutes(601, "0", 0), 11, "A started minute counts");
  assert.equal(bufferedMinutes(600, "0.15", 2), 14);
  assert.equal(bufferedMinutes(0, "0.15", 2), 2);
  // 6000 seconds at 1 percent is exactly 101 minutes; floating point would make it 101.00000000000001 and round to 102.
  assert.equal(bufferedMinutes(6000, "0.01", 0), 101);
  assert.throws(() => bufferedMinutes(-1, "0", 0), /Invalid travel buffer inputs/);
  assert.throws(() => bufferedMinutes(60, "-0.1", 0), /Invalid travel buffer percentage/);
});

test("the drawing becomes each technician's stretches, with stops shared out in sequence order and minutes allowed per leg", () => {
  const drive = scheduleDriveOf(DATE, snapshot, drawn(), anchors, null);
  assert.deepEqual(scheduleDrive.parse(drive), drive, "The page accepts what the server sends");
  assert.deepEqual(drive.technicians.map(item => [item.technicianId, item.segments.length]), [["a", 2], ["b", 0], ["c", 0]],
    "Every working technician is listed with the points a placed visit drives from and to; one with no visits has no stretches");
  assert.deepEqual(drive.technicians[0]?.segments.map(item => item.appointmentIds), [["x"], ["y", "w"]]);
  assert.deepEqual(drive.technicians[0]?.segments[1]?.legs.map(item => item.minutes), [14, 5, 20]);
  assert.deepEqual(drive.skipped, [{ technicianId: "c", message: "Stop z has no location." }]);
  const empty = scheduleDriveOf(DATE, snapshot, null, anchors, null);
  assert.deepEqual(empty.technicians.map(item => [item.technicianId, item.departure, item.returnTo, item.segments.length]),
    [["a", "DEPOT", "HOME", 0], ["b", "DEPOT", "HOME", 0], ["c", "DEPOT", "HOME", 0]], "A day with no visits still has its start and end points");
});

test("a drawing that does not match the day is refused, never guessed around", () => {
  assert.throws(() => scheduleDriveOf(DATE, snapshot, drawn([leg(0, 0), leg(0, 2), leg(1, 0), leg(1, 1), leg(1, 2)]), anchors, null), /missing or repeated legs/);
  assert.throws(() => scheduleDriveOf(DATE, snapshot, drawn([leg(0, 0), leg(0, 1), leg(0, 2), leg(0, 3), leg(0, 4)]), anchors, null), /more legs than stops/);
  assert.throws(() => scheduleDriveOf(DATE, snapshot, drawn([leg(0, 0), leg(0, 1), leg(1, 0), leg(1, 1)]), anchors, null), /stops outside every stretch/);
  assert.throws(() => scheduleDriveOf("2026-10-15", snapshot, drawn(), anchors, null), /drew a on 2026-10-14/);
});

test("each visit carries the drive after it, and the first visit of a stretch also the drive from the start point", () => {
  const drives = visitDrives(scheduleDriveOf(DATE, snapshot, drawn(), anchors, null));
  assert.deepEqual(drives.get("x"), { before: { minutes: 14, from: "DEPOT" }, after: { minutes: 8, to: "HOME" } });
  assert.deepEqual(drives.get("y"), { before: { minutes: 14, from: "DEPOT" }, after: { minutes: 5, to: "NEXT" } });
  assert.deepEqual(drives.get("w"), { before: null, after: { minutes: 20, to: "HOME" } });
  assert.equal(drives.get("z"), undefined, "A visit the scheduler could not draw has no drive, not a zero one");
  assert.deepEqual(driveMinutes(scheduleDriveOf(DATE, snapshot, drawn(), anchors, null)), new Map([["a", 61]]), "No minutes for a day with no visits");
});

test("a drive band names where it goes", () => {
  assert.equal(driveLabel(17, { from: "DEPOT" }), "17 min from depot");
  assert.equal(driveLabel(12, { to: "NEXT" }), "12 min to next stop");
  assert.equal(driveLabel(15, { to: "HOME" }), "15 min to home");
});

test("the page refuses a stretch whose legs do not match its stops", () => {
  const broken: ScheduleDrive = { serviceDate: DATE, skipped: [], technicians: [{ technicianId: "a", departure: "DEPOT", returnTo: "HOME",
    segments: [{ appointmentIds: ["x"], legs: [{ seconds: 600, meters: 3000, minutes: 10 }] }], lunch: null }] };
  assert.equal(scheduleDrive.safeParse(broken).success, false);
});

test("each technician's lunch is the scheduler's timing of the current order, and only for a day that carries one", () => {
  // a and c have a lunch, each day with its own order; b has none, so the scheduler reports none for it.
  const window = { earliestStart: `${DATE}T15:30:00.000Z`, latestEnd: `${DATE}T18:30:00.000Z`, durationMinutes: 60 };
  const lunchDays: PublicSnapshot = { ...snapshot, technicianDays: [{ ...technicianDay("a"), lunch: { ...window, order: "LUNCH_THEN_DRIVE" } },
    technicianDay("b"), { ...technicianDay("c"), lunch: { ...window, order: "DRIVE_THEN_LUNCH" } }] };
  const route = (technicianId: string, lunch?: { start: string; end: string }) => ({ technicianId, serviceDate: DATE, stops: [], ...(lunch ? { lunch } : {}) });
  const evaluated = (routes: RouteEvaluation["routes"], feasible = true): RouteEvaluation =>
    ({ feasible, routes: feasible ? routes : [], skippedTechnicianDays: [], costCents: 0, overtimeMinutes: 0 });
  const early = { start: `${DATE}T15:30:00.000Z`, end: `${DATE}T16:30:00.000Z` }, late = { start: `${DATE}T17:00:00.000Z`, end: `${DATE}T18:00:00.000Z` };

  const drive = scheduleDriveOf(DATE, lunchDays, drawn(), anchors, evaluated([route("a", early), route("b"), route("c", late)]));
  assert.deepEqual(scheduleDrive.parse(drive), drive, "The page accepts what the server sends");
  assert.deepEqual(drive.technicians.map(item => [item.technicianId, item.lunch]),
    [["a", { ...early, order: "LUNCH_THEN_DRIVE" }], ["b", null], ["c", { ...late, order: "DRIVE_THEN_LUNCH" }]],
    "Each technician has their own lunch time and the order their day was sent with, and a day without one is an explicit null");
  // A day that does not hold has no timings: no lunch is shown rather than one being guessed.
  assert.deepEqual(scheduleDriveOf(DATE, lunchDays, drawn(), anchors, evaluated([], false)).technicians.map(item => item.lunch), [null, null, null]);
  assert.deepEqual(scheduleDriveOf(DATE, snapshot, drawn(), anchors, null).technicians.map(item => item.lunch), [null, null, null]);
  // Answers that do not match the snapshot are faults.
  assert.throws(() => scheduleDriveOf(DATE, lunchDays, drawn(), anchors, null), /has lunches but was not timed/);
  assert.throws(() => scheduleDriveOf(DATE, lunchDays, drawn(), anchors, evaluated([route("a"), route("c", late)])), /without the lunch/);
  assert.throws(() => scheduleDriveOf(DATE, lunchDays, drawn(), anchors, evaluated([route("a", early), route("b", late), route("c", late)])), /whose day carries none/);
  // The page refuses a technician without the lunch key, so a missing value is never read as "no lunch".
  const first = drive.technicians[0];
  assert.ok(first !== undefined);
  const { lunch: _dropped, ...withoutKey } = first;
  assert.equal(scheduleDrive.safeParse({ ...drive, technicians: [withoutKey] }).success, false);
  // A lunch without its order is refused too: the page never guesses which side of it the drive is.
  const { order: _order, ...unordered } = { ...early, order: "LUNCH_THEN_DRIVE" };
  assert.equal(scheduleDrive.safeParse({ ...drive, technicians: [{ ...first, lunch: unordered }] }).success, false);
});
