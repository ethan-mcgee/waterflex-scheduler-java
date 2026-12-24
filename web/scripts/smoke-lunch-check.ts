// Checking and starting a lunch change end to end against a running scheduler and the fixture router: a day whose two
// visits leave 12 minutes for a 30 minute lunch is named with its technician and that time, a day with room is not, the
// change is refused from an earlier date and saved from the day after, a check that is stopped says no more, and the
// change is checked and cancelled. The scheduler must route this smoke's metro to the fixture router:
//   ROUTING_METRO_URLS=lunch-check-smoke=http://127.0.0.1:18001   SCHEDULER_TEST_URL=http://127.0.0.1:18000
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma";
import { issueToken } from "./smokeTokens";
import { createSolverSettings } from "../lib/clientSettingsStore";
import { addCalendarDays, todayInTz } from "../lib/date";
import { localMinute } from "../lib/zonedTime";
import { tokenVariable } from "../lib/schedulerApi";
import { LunchRuleRefused, lunchRuleState, saveLunchRule, startLunchCheck, type LunchRuleChange } from "../lib/lunchRuleChange";
import type { LunchRule } from "../lib/lunchBreak";
import { lunchCheckLine, type LunchCheckLine } from "../lib/lunchCheck";

const METRO = "lunch-check-smoke";
const ZONE = "America/Chicago";
const clientId = `lunch-check-${randomUUID().slice(0, 8)}`;
const id = (name: string) => `${clientId}-${name}`;
const stamp = (date: string) => new Date(`${date}T00:00:00Z`);
// Two and three days ahead, so neither day is frozen by the 6 a.m. cutoff while the smoke runs.
const FULL = addCalendarDays(todayInTz(ZONE), 2), OPEN = addCalendarDays(FULL, 1);
/** The two places the fixture router knows: ten minutes apart, 13 with this client's travel buffer. */
const DEPOT = { lat: 43.735, lng: 7.42 }, AWAY = { lat: 43.748, lng: 7.438 };
const LUNCH: LunchRule = { enabled: true, order: "LUNCH_THEN_DRIVE", durationMinutes: 30, earliestStartMinute: 660, latestEndMinute: 810 };

const base = process.env.SCHEDULER_TEST_URL;
assert.ok(base, "SCHEDULER_TEST_URL must point at a running scheduler");

async function removeMetro() {
  const like = "lunch-check-%";
  await prisma.$executeRaw`DELETE FROM appointment WHERE "technicianId" LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM job WHERE id LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM address WHERE id LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM customer WHERE "clientId" LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM schedule_day WHERE "technicianId" LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM technician_availability_day WHERE "versionId" IN (SELECT id FROM technician_availability_version WHERE "technicianId" LIKE ${like})`;
  for (const table of ["technician_availability_version", "technician_depot_assignment", "technician_qualification"])
    await prisma.$executeRawUnsafe(`DELETE FROM ${table} WHERE "technicianId" LIKE $1`, like);
  await prisma.$executeRaw`DELETE FROM technician WHERE "clientId" LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM depot_endpoint_policy WHERE "depotId" IN (SELECT id FROM depot WHERE "metroId" = ${METRO})`;
  await prisma.$executeRaw`DELETE FROM depot WHERE "metroId" = ${METRO}`;
  await prisma.$executeRaw`DELETE FROM dealership WHERE "clientId" LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM client_solver_settings WHERE "clientId" LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM service_catalog WHERE id LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM client WHERE id LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM metro WHERE id = ${METRO}`;
}

async function technician(name: string) {
  await prisma.technician.create({ data: { id: id(name), clientId, name: `Lunch smoke ${name}`, color: "#2563eb", homeLat: DEPOT.lat, homeLng: DEPOT.lng,
    shiftStartMin: 480, shiftEndMin: 1020, maxDailyMinutes: 540, qualifications: { create: { serviceId: id("service") } },
    depotAssignments: { create: { depotId: id("depot"), effectiveDate: stamp("1900-01-01") } },
    availabilityVersions: { create: { effectiveDate: stamp("1900-01-01"), days: { create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek, available: true, shiftStartMin: 480, shiftEndMin: 1020 })) } } } } });
}

/** A booked visit at one of the two places, promised in the two hours that hold its start. */
async function visit(name: string, technicianName: string, date: string, place: { lat: number; lng: number }, start: number, minutes: number, sequence = 0) {
  await prisma.customer.create({ data: { id: id(`customer-${name}`), clientId, firstName: "Lunch", lastName: name, email: `${name}@example.invalid`, phone: "0000000000" } });
  await prisma.address.create({ data: { id: id(`address-${name}`), customerId: id(`customer-${name}`), line1: "Fixture address", city: "Monaco", state: "MC", postalCode: "98000", ...place, geocodePrecision: "ROOFTOP" } });
  await prisma.job.create({ data: { id: id(`job-${name}`), customerId: id(`customer-${name}`), addressId: id(`address-${name}`), serviceId: id("service"), durationMin: minutes, status: "SCHEDULED" } });
  await prisma.appointment.create({ data: { id: id(`appt-${name}`), jobId: id(`job-${name}`), technicianId: id(technicianName), serviceDate: stamp(date), sequence,
    windowStart: localMinute(date, start - 60, false, ZONE), windowEnd: localMinute(date, start + 60, true, ZONE),
    plannedStart: localMinute(date, start, false, ZONE), plannedEnd: localMinute(date, start + minutes, false, ZONE) } });
}

async function setUp() {
  await removeMetro();
  await prisma.metro.create({ data: { id: METRO, name: "Lunch check smoke", timezone: ZONE } });
  await prisma.client.create({ data: { id: clientId, name: clientId } });
  await prisma.serviceCatalog.create({ data: { clientId, id: id("service"), code: id("service"), name: "Lunch check service", estDurationMin: 45 } });
  await prisma.dealership.create({ data: { id: id("dealer"), clientId, name: "Lunch check dealer" } });
  await prisma.depot.create({ data: { id: id("depot"), metroId: METRO, dealershipId: id("dealer"), name: "Lunch check depot", ...DEPOT,
    endpointPolicies: { create: { effectiveDate: stamp("1900-01-01"), departure: "DEPOT", returnTo: "DEPOT" } } } });
  await technician("a");
  await technician("b");
  const saved = await createSolverSettings(clientId, { regularHourly: "30", overtimeHourly: "45", mileagePerMile: "0.67",
    travelBufferPercent: "10", travelBufferMinutes: 2, arrivalBufferPercent: 25, arrivalBufferMinMinutes: 15, arrivalBufferMaxMinutes: 60,
    fairnessBudgetPercent: "2", offerLimit: 2, windowHours: 2, bookingHorizonWeekdays: 10, horizonMode: "FIXED", horizonLeadWeekdays: null,
    horizonFullPercent: null, dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, unimprovedSearchSeconds: null,
    regularWindowThreshold: 2 });
  assert.ok("saved" in saved, "The smoke's optimizer settings are stored");
  const { token } = await issueToken(clientId, clientId, "Lunch check smoke");
  process.env.SCHEDULER_API_URL = base;
  process.env[tokenVariable(clientId)] = token;
}

/** Every line of a check, each one as the page would read it. `stopAfter` stops it once that many lines came. */
async function check(change: LunchRuleChange, stopAfter = Infinity): Promise<LunchCheckLine[]> {
  const stop = new AbortController(), lines: LunchCheckLine[] = [];
  for await (const line of await startLunchCheck(clientId, change, undefined, stop.signal)) {
    lines.push(lunchCheckLine.parse(JSON.parse(JSON.stringify(line))));
    if (lines.length === stopAfter) stop.abort();
  }
  return lines;
}
const blockedIn = (lines: readonly LunchCheckLine[]) => lines.flatMap(line => line.kind === "day" ? [[line.serviceDate, line.blocked.map(each => each.technicianId)] as const] : []);

async function main() {
  await setUp();
  try {
    // Technician a on the full day: out until 11:20, back at the depot's customer at 11:45, there until 1:45. Of the 25
    // minutes between them 13 are the drive, so 12 are free, and lunch cannot wait past 1:30.
    await visit("one", "a", FULL, AWAY, 540, 140);
    await visit("two", "a", FULL, DEPOT, 705, 120, 1);
    await visit("three", "b", FULL, AWAY, 540, 45);
    await visit("four", "a", OPEN, AWAY, 540, 45);

    const lines = await check({ kind: "RULE", rule: LUNCH }), [start] = lines, end = lines.at(-1);
    assert.ok(start?.kind === "start" && end?.kind === "done");
    assert.deepEqual([start.dates, start.axis], [[FULL, OPEN], { start: 660, end: 810 }]);
    assert.deepEqual(blockedIn(lines), [[FULL, [id("a")]], [OPEN, []]], "Only the full day's technician has no room");
    const blocked = lines.flatMap(line => line.kind === "day" ? line.blocked : [])[0];
    assert.equal(blocked?.reason, "NO_ROOM_FOR_LUNCH");
    assert.equal(blocked.line?.freeMinutes, 12, "The time left between the visit and the drive");
    assert.deepEqual(blocked.line.parts.map(part => [part.kind, part.start, part.end]), [["visit", 660, 680], ["free", 680, 692], ["drive", 692, 705], ["visit", 705, 810]]);
    assert.equal(end.startDate, OPEN, "The change can start the day after the last one in the way");
    assert.equal(await prisma.clientLunchRule.count({ where: { clientId, enabled: true } }), 0, "A check saves nothing");

    assert.deepEqual((await check({ kind: "RULE", rule: LUNCH }, 2)).map(line => line.kind), ["start", "day"], "A check that is stopped says no more");

    // The save checks by itself: from the immediate date the full day is in the way, and from a date it did not answer it is stale.
    await assert.rejects(saveLunchRule(clientId, { kind: "NOW", rule: LUNCH }), (error: unknown) => error instanceof LunchRuleRefused
      && error.affected.length === 1 && error.affected[0]?.technicianId === id("a") && error.affected[0].serviceDate === FULL);
    await assert.rejects(saveLunchRule(clientId, { kind: "SOONEST", rule: LUNCH, date: addCalendarDays(OPEN, 1) }), /changed/i);
    const saved = await saveLunchRule(clientId, { kind: "SOONEST", rule: LUNCH, date: OPEN });
    assert.deepEqual([saved.current.rule.enabled, saved.upcoming], [false, [{ effectiveDate: OPEN, rule: LUNCH }]]);

    // Taking it back moves only the days it covers, and a day never lacks room for no lunch.
    const cancel = await check({ kind: "CANCEL" });
    assert.deepEqual(blockedIn(cancel), [[OPEN, []]]);
    assert.equal(cancel.at(-1)?.kind, "done");
    assert.deepEqual((await saveLunchRule(clientId, { kind: "CANCEL" })).upcoming, []);
    assert.deepEqual((await lunchRuleState(clientId)).current.rule.enabled, false);
    console.log("Lunch check smoke passed: a full day named with its 12 free minutes, a start after it, a stopped check and a cancelled change");
  } finally {
    await removeMetro();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
