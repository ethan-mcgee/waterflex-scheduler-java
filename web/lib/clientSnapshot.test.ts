import { test } from "node:test";
import { INITIAL_LUNCH_RULE, type LunchRule, type LunchRuleVersion } from "./lunchBreak";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { assembleSnapshot, effectiveEndpointPolicy, SnapshotError, type AppointmentFacts, type SnapshotFacts, type TechnicianFacts } from "./clientSnapshot";

const DATE = "2026-10-12"; // a Monday
const settings = { regularHourly: new Prisma.Decimal("30"), overtimeHourly: new Prisma.Decimal("45"), mileagePerMile: new Prisma.Decimal("0.67"),
  travelBufferPct: new Prisma.Decimal("0.2"), travelBufferMinutes: 5, arrivalBufferPercent: 25, arrivalBufferMinMinutes: 15, arrivalBufferMaxMinutes: 60,
  fairnessBudget: new Prisma.Decimal("0.02"), offerLimit: 4, windowHours: 4,
  bookingHorizonWeekdays: 10, horizonMode: "FIXED", horizonLeadWeekdays: 2, horizonFullPercent: 85, dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, unimprovedSearchSeconds: null, regularWindowThreshold: 2,
  bookingVersion: 0, bookingSavedAt: new Date("2026-10-01T00:00:00Z"), routingVersion: 0, routingSavedAt: new Date("2026-10-01T00:00:00Z") };
const week = Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, available: dayOfWeek >= 1 && dayOfWeek <= 5,
  shiftStartMin: dayOfWeek >= 1 && dayOfWeek <= 5 ? 480 : null, shiftEndMin: dayOfWeek >= 1 && dayOfWeek <= 5 ? 1020 : null }));
const depot = { id: "depot-a", metroId: "metro", lat: 41.25, lng: -95.93,
  policies: [{ effectiveDate: "1900-01-01", departure: "DEPOT" as const, returnTo: "HOME" as const }] };

function technician(id: string, change: Partial<TechnicianFacts> = {}): TechnicianFacts {
  return { id, active: true, homeLat: 41.3, homeLng: -96.0, maxDailyMinutes: 540, qualifications: ["svc-b", "svc-a"],
    assignments: [{ effectiveDate: "1900-01-01", depot }], versions: [{ effectiveDate: new Date("1900-01-01T00:00:00Z"), days: week }],
    overrides: [], absences: [], ...change };
}

function appointment(id: string, technicianId: string, change: Partial<AppointmentFacts> = {}): AppointmentFacts {
  return { id, technicianId, serviceDate: DATE, serviceId: "svc-a", durationMin: 60,
    windowStart: new Date("2026-10-12T14:00:00Z"), windowEnd: new Date("2026-10-12T18:00:00Z"), sequence: 0,
    plannedStart: new Date("2026-10-12T14:30:00Z"),
    address: { line1: "1 Main St", line2: null, city: "Omaha", state: "NE", postalCode: "68102", lat: 41.26, lng: -95.94 }, ...change };
}

function facts(change: Partial<SnapshotFacts> = {}): SnapshotFacts {
  const technicians = change.technicians ?? [technician("tech-a")];
  return { metro: { id: "metro", timezone: "America/Chicago" }, settings, lunchRules: [{ effectiveDate: new Date("1900-01-01T00:00:00Z"), rule: INITIAL_LUNCH_RULE }], dates: [DATE], technicians, appointments: [],
    lastModified: new Map(technicians.map(item => [`${item.id}|${DATE}`, "2026-10-08T12:00:00.123456Z"])), ...change };
}

const code = (run: () => unknown) => {
  try { run(); } catch (error) { if (error instanceof SnapshotError) return error.code; throw error; }
  return "BUILT";
};

test("a working technician-day carries the shift, endpoints, paid limit and exact change time", () => {
  const snapshot = assembleSnapshot(facts({ appointments: [appointment("appt-1", "tech-a")] }));
  assert.deepEqual(snapshot.rates, { regularHourly: "30", overtimeHourly: "45", mileagePerMile: "0.67", travelBufferPct: "0.2", travelBufferMinutes: 5,
    arrivalBuffer: { percent: 25, minMinutes: 15, maxMinutes: 60 } });
  assert.deepEqual(snapshot.policy, { fairnessBudget: "0.02", dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, bookingDeadlineMs: 5000, regularWindowThreshold: 2 });
  assert.deepEqual(snapshot.technicians, [{ id: "tech-a", qualifications: ["svc-a", "svc-b"] }]);
  assert.deepEqual(snapshot.technicianDays, [{ technicianId: "tech-a", serviceDate: DATE, lastModified: "2026-10-08T12:00:00.123456Z",
    shift: { start: "2026-10-12T13:00:00.000Z", end: "2026-10-12T22:00:00.000Z" }, absences: [],
    start: { lat: 41.25, lng: -95.93 }, end: { lat: 41.3, lng: -96.0 }, maxPaidMinutes: 540 }]);
  assert.equal(snapshot.appointments.length, 1);
  assert.deepEqual(snapshot.appointments[0]?.location, { lat: 41.26, lng: -95.94 });
});

test("a date exception replaces the weekly day, and approved time off becomes absences", () => {
  const snapshot = assembleSnapshot(facts({ technicians: [technician("tech-a", {
    overrides: [{ date: DATE, available: true, shiftStartMin: 600, shiftEndMin: 900 }],
    absences: [{ date: DATE, startMin: 720, endMin: 780 }, { date: "2026-10-13", startMin: 600, endMin: 660 }] })] }));
  const day = snapshot.technicianDays[0];
  assert.deepEqual(day?.shift, { start: "2026-10-12T15:00:00.000Z", end: "2026-10-12T20:00:00.000Z" });
  assert.deepEqual(day?.absences, [{ start: "2026-10-12T17:00:00.000Z", end: "2026-10-12T18:00:00.000Z" }]);
});

const FIRST = new Date("1900-01-01T00:00:00Z");
const lunchOn = (change: Partial<LunchRule> = {}): LunchRuleVersion[] => [{ effectiveDate: FIRST, rule: { ...INITIAL_LUNCH_RULE, enabled: true, ...change } }];

test("a client's lunch is sent on each day it fits, and left out where the shift or time off does not leave room", () => {
  const snapshot = assembleSnapshot(facts({ lunchRules: lunchOn(), technicians: [
    technician("tech-a"),
    technician("tech-b", { absences: [{ date: DATE, startMin: 720, endMin: 780 }] }),
    technician("tech-c", { overrides: [{ date: DATE, available: true, shiftStartMin: 720, shiftEndMin: 1020 }] }),
    technician("tech-d", { absences: [{ date: DATE, startMin: 480, endMin: 630 }] }),
  ] }));
  const byId = new Map(snapshot.technicianDays.map(day => [day.technicianId, day]));
  const window = { earliestStart: "2026-10-12T15:30:00.000Z", latestEnd: "2026-10-12T18:30:00.000Z", durationMinutes: 60, order: "LUNCH_THEN_DRIVE" };
  assert.deepEqual(byId.get("tech-a")?.lunch, window);
  assert.equal(byId.get("tech-b")?.lunch, undefined, "Time off over the window");
  assert.equal(byId.get("tech-c")?.lunch, undefined, "A shift starting inside the window");
  assert.deepEqual(byId.get("tech-d")?.lunch, window, "Time off ending as the window opens");
  assert.equal("lunch" in (assembleSnapshot(facts()).technicianDays[0] ?? {}), false, "Lunch off sends no lunch key, so the snapshot is unchanged");
  assert.throws(() => assembleSnapshot(facts({ lunchRules: lunchOn({ durationMinutes: 500 }) })), /Invalid lunch duration/);
  // The client's order goes out on every lunch it sends.
  const driveFirst = assembleSnapshot(facts({ lunchRules: lunchOn({ order: "DRIVE_THEN_LUNCH" }), technicians: [technician("tech-a")] }));
  assert.equal(driveFirst.technicianDays[0]?.lunch?.order, "DRIVE_THEN_LUNCH");
});

test("each date takes the lunch rule in effect on it, and a missing or doubled rule stops the build", () => {
  const NEXT = "2026-10-13";
  const versions: LunchRuleVersion[] = [...lunchOn(),
    { effectiveDate: new Date(`${NEXT}T00:00:00Z`), rule: { ...INITIAL_LUNCH_RULE, enabled: true, order: "DRIVE_THEN_LUNCH", durationMinutes: 30 } }];
  const lastModified = new Map([[`tech-a|${DATE}`, "2026-10-08T12:00:00Z"], [`tech-a|${NEXT}`, "2026-10-08T12:00:00Z"]]);
  const snapshot = assembleSnapshot(facts({ lunchRules: versions, dates: [NEXT, DATE], lastModified }));
  const byDate = new Map(snapshot.technicianDays.map(day => [day.serviceDate, day.lunch]));
  assert.deepEqual([byDate.get(DATE)?.order, byDate.get(DATE)?.durationMinutes], ["LUNCH_THEN_DRIVE", 60], "Before the change, the rule it replaces");
  assert.deepEqual([byDate.get(NEXT)?.order, byDate.get(NEXT)?.durationMinutes], ["DRIVE_THEN_LUNCH", 30], "From its date on, the new rule");
  // A version that turns lunch off sends no lunch from its date on.
  const off = assembleSnapshot(facts({ lunchRules: [...lunchOn(), { effectiveDate: new Date(`${NEXT}T00:00:00Z`), rule: INITIAL_LUNCH_RULE }],
    dates: [DATE, NEXT], lastModified }));
  assert.deepEqual(off.technicianDays.map(day => [day.serviceDate, day.lunch !== undefined]), [[DATE, true], [NEXT, false]]);
  assert.equal(code(() => assembleSnapshot(facts({ lunchRules: [] }))), "INCONSISTENT", "No rule is never read as lunch off");
  assert.equal(code(() => assembleSnapshot(facts({ lunchRules: [{ effectiveDate: new Date(`${NEXT}T00:00:00Z`), rule: INITIAL_LUNCH_RULE }] }))),
    "INCONSISTENT", "A date before the first version has no rule");
  assert.equal(code(() => assembleSnapshot(facts({ lunchRules: [...lunchOn(), ...lunchOn()] }))), "INCONSISTENT", "Two versions on one date");
  assert.equal(code(() => assembleSnapshot(facts({ lunchRules: [{ effectiveDate: new Date("1900-01-01T06:00:00Z"), rule: INITIAL_LUNCH_RULE }] }))),
    "INCONSISTENT", "A version not at midnight");
});

test("days off, inactive technicians and other metros are left out, and so are their technicians", () => {
  const elsewhere = { ...depot, id: "depot-b", metroId: "other-metro" };
  const snapshot = assembleSnapshot(facts({ technicians: [
    technician("off", { overrides: [{ date: DATE, available: false, shiftStartMin: null, shiftEndMin: null }] }),
    technician("inactive", { active: false }),
    technician("moved", { assignments: [{ effectiveDate: "1900-01-01", depot }, { effectiveDate: DATE, depot: elsewhere }] }),
    technician("unassigned", { assignments: [] }),
  ], appointments: [appointment("elsewhere", "moved")] }));
  assert.deepEqual(snapshot.technicians, []);
  assert.deepEqual(snapshot.technicianDays, []);
  assert.deepEqual(snapshot.appointments, [], "An appointment in another metro belongs to that metro's snapshot");
});

test("an address without coordinates is sent as an address for the scheduler to locate", () => {
  const snapshot = assembleSnapshot(facts({ appointments: [appointment("appt-1", "tech-a", {
    address: { line1: "1 Main St", line2: "Unit 2", city: "Omaha", state: "NE", postalCode: "68102", lat: null, lng: null } })] }));
  assert.deepEqual(snapshot.appointments[0]?.location, { address: { line1: "1 Main St", line2: "Unit 2", city: "Omaha", state: "NE", postalCode: "68102" } });
});

test("missing or contradictory facts stop the build instead of being filled in", () => {
  assert.equal(code(() => assembleSnapshot(facts({ appointments: [appointment("appt-1", "tech-a")],
    technicians: [technician("tech-a", { overrides: [{ date: DATE, available: false, shiftStartMin: null, shiftEndMin: null }] })] }))), "INCONSISTENT",
    "An appointment on a technician's day off");
  assert.equal(code(() => assembleSnapshot(facts({ technicians: [technician("tech-a", { active: false })], appointments: [appointment("appt-1", "tech-a")] }))), "INCONSISTENT");
  assert.equal(code(() => assembleSnapshot(facts({ technicians: [technician("tech-a", { versions: [] })] }))), "INCONSISTENT");
  assert.equal(code(() => assembleSnapshot(facts({ technicians: [technician("tech-a", { assignments: [{ effectiveDate: "1900-01-01", depot: { ...depot, policies: [] } }] })] }))), "INCONSISTENT");
  assert.equal(code(() => assembleSnapshot(facts({ technicians: [technician("tech-a", { overrides: [{ date: DATE, available: true, shiftStartMin: 900, shiftEndMin: 600 }] })] }))), "INCONSISTENT");
  assert.equal(code(() => assembleSnapshot(facts({ technicians: [technician("tech-a", { maxDailyMinutes: 0 })] }))), "INCONSISTENT");
  assert.equal(code(() => assembleSnapshot(facts({ lastModified: new Map() }))), "INCONSISTENT");
  assert.equal(code(() => assembleSnapshot(facts({ appointments: [appointment("appt-1", "tech-a", {
    address: { line1: "1 Main St", line2: null, city: "Omaha", state: "NE", postalCode: "68102", lat: 41.2, lng: null } })] }))), "INCONSISTENT");
  assert.equal(code(() => assembleSnapshot(facts({ metro: { id: "metro", timezone: "Mars/Olympus_Mons" } }))), "UNSUPPORTED_TIME_ZONE");
});

test("stored minutes are the metro's own wall clock: a Pacific 8 to 5 is 15:00 to 00:00 UTC", () => {
  const snapshot = assembleSnapshot(facts({ metro: { id: "metro", timezone: "America/Los_Angeles" },
    technicians: [technician("tech-a", { absences: [{ date: DATE, startMin: 720, endMin: 780 }] })] }));
  assert.equal(snapshot.timeZone, "America/Los_Angeles");
  const day = snapshot.technicianDays[0];
  assert.deepEqual(day?.shift, { start: "2026-10-12T15:00:00.000Z", end: "2026-10-13T00:00:00.000Z" });
  assert.deepEqual(day?.absences, [{ start: "2026-10-12T19:00:00.000Z", end: "2026-10-12T20:00:00.000Z" }]);
  // Mountain time without daylight saving: Arizona's 8 a.m. is 15:00 UTC in October too.
  const phoenix = assembleSnapshot(facts({ metro: { id: "metro", timezone: "America/Phoenix" } }));
  assert.deepEqual(phoenix.technicianDays[0]?.shift, { start: "2026-10-12T15:00:00.000Z", end: "2026-10-13T00:00:00.000Z" });
});

test("the effective endpoint policy is the depot's latest policy on or before the date", () => {
  const changing = { ...depot, policies: [{ effectiveDate: "1900-01-01", departure: "DEPOT" as const, returnTo: "HOME" as const },
    { effectiveDate: "2026-10-13", departure: "HOME" as const, returnTo: "HOME" as const }] };
  const loaded = facts({ technicians: [technician("tech-a", { assignments: [{ effectiveDate: "1900-01-01", depot: changing }] })] });
  assert.deepEqual(effectiveEndpointPolicy(loaded, "tech-a", DATE), { departure: "DEPOT", returnTo: "HOME" });
  assert.deepEqual(effectiveEndpointPolicy(loaded, "tech-a", "2026-10-13"), { departure: "HOME", returnTo: "HOME" });
});

test("a missing endpoint policy, assignment or technician is an error, never a default anchor", () => {
  const unplanned = facts({ technicians: [technician("tech-a", { assignments: [{ effectiveDate: "1900-01-01", depot: { ...depot, policies: [] } }] })] });
  assert.equal(code(() => effectiveEndpointPolicy(unplanned, "tech-a", DATE)), "INCONSISTENT");
  const unassigned = facts({ technicians: [technician("tech-a", { assignments: [] })] });
  assert.equal(code(() => effectiveEndpointPolicy(unassigned, "tech-a", DATE)), "INCONSISTENT");
  assert.equal(code(() => effectiveEndpointPolicy(facts(), "nobody", DATE)), "INCONSISTENT");
});
