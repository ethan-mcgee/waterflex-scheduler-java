// The portal's overnight optimization, end to end against a running scheduler and the fixture router: a run
// time queues one run a night however many processes fire it, "Run Now" queues at most one run per client, a run
// proposes each day through the public API and applies nothing, and a dispatcher applies an overnight improvement
// from the dispatch board's proposals. Runs whose worker stops are abandoned and keep no half-recorded day. A user
// cancels a queued or running run, and the day in flight at the scheduler with it; workers report they are alive. The
// Optimize page lists only the client's own latest run, from the first day not yet frozen. A run proposes only days with
// a visit booked, and retires the plan an earlier run left waiting for each day it deals with, and the rest when it
// finishes; a day it fails on keeps the earlier plan. The
// scheduler must route this smoke's metro to the fixture router:
//   ROUTING_METRO_URLS=api-overnight-smoke=http://127.0.0.1:18001   SCHEDULER_TEST_URL=http://127.0.0.1:18000
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma";
import { issueToken } from "./smokeTokens";
import { createSolverSettings } from "../lib/clientSettingsStore";
import { addCalendarDays, todayInTz } from "../lib/date";
import { localMinute } from "../lib/zonedTime";
import { apiProposalHistory, commitApiProposal, DispatchRefused, NO_TECHNICIANS, OPTIMIZATION_CANCELLED, proposeApiDay, REPLACED } from "../lib/apiDispatch";
import { overnightReview } from "../lib/overnightReview";
import { abandonStaleRuns, activeRun, beatWorker, cancelRun, claimRun, enqueueDueRuns, executeRun, loadSchedule, NO_ONE_WORKS, overnightTab, recentRuns, requestRun, SAME_DAY,
  saveSchedule, WAS_BUSY, workerState } from "../lib/overnight";
import { required } from "../lib/contracts";
import { tokenVariable } from "../lib/schedulerApi";

const METRO = "api-overnight-smoke";
const ZONE = "America/Chicago";
const run = randomUUID().slice(0, 8);
const clientId = `api-overnight-${run}`;
const otherClientId = `api-overnight-${run}-other`;
const id = (name: string) => `${clientId}-${name}`;
const stamp = (date: string) => new Date(`${date}T00:00:00Z`);
const TODAY = todayInTz(ZONE);
// Two days ahead, so the day is never frozen by the 6 a.m. cutoff while the smoke runs.
const DATE = addCalendarDays(TODAY, 2);
// One visit, so the day is proposed and nothing can be moved.
const QUIET_DATE = addCalendarDays(TODAY, 3);
// No visit at all: a run never proposes or records the day.
const UNBOOKED_DATE = addCalendarDays(TODAY, 4);
const FROZEN_DATE = addCalendarDays(TODAY, -1);
const base = process.env.SCHEDULER_TEST_URL;
assert.ok(base, "SCHEDULER_TEST_URL must point at a running scheduler");

async function removeMetro() {
  const like = "api-overnight-%";
  await prisma.$executeRaw`DELETE FROM portal_overnight_run WHERE "clientId" LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM client_overnight_time WHERE "clientId" LIKE ${like}`;
  await prisma.$executeRaw`DELETE FROM portal_api_daily_proposal WHERE "clientId" LIKE ${like}`;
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
  await prisma.technician.create({ data: { id: id(name), clientId, name: `Overnight smoke ${name}`, color: "#000000", homeLat: 43.738, homeLng: 7.424,
    shiftStartMin: 480, shiftEndMin: 1020, maxDailyMinutes: 540, qualifications: { create: { serviceId: id("service") } },
    depotAssignments: { create: { depotId: id("depot"), effectiveDate: stamp("1900-01-01") } },
    availabilityVersions: { create: { effectiveDate: stamp("1900-01-01"), days: { create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek, available: true, shiftStartMin: 480, shiftEndMin: 1020 })) } } } } });
}

/** A scheduled 45-minute visit at the fixture router's customer point, first on its technician's day. */
async function visit(name: string, technicianId: string, date = DATE) {
  await prisma.customer.create({ data: { id: id(`customer-${name}`), clientId, firstName: "Overnight", lastName: name, email: `${name}@example.invalid`, phone: "0000000000" } });
  await prisma.address.create({ data: { id: id(`address-${name}`), customerId: id(`customer-${name}`), line1: "Fixture address", city: "Monaco", state: "MC", postalCode: "98000", lat: 43.748, lng: 7.438 } });
  await prisma.job.create({ data: { id: id(`job-${name}`), customerId: id(`customer-${name}`), addressId: id(`address-${name}`), serviceId: id("service"), durationMin: 45, status: "SCHEDULED" } });
  await prisma.appointment.create({ data: { id: id(`appt-${name}`), jobId: id(`job-${name}`), technicianId, serviceDate: stamp(date), sequence: 0,
    windowStart: localMinute(date, 480, false, ZONE), windowEnd: localMinute(date, 1020, true, ZONE),
    plannedStart: localMinute(date, 540, false, ZONE), plannedEnd: localMinute(date, 585, false, ZONE) } });
  return id(`appt-${name}`);
}

async function setUp() {
  await removeMetro();
  await prisma.metro.create({ data: { id: METRO, name: "API overnight smoke", timezone: ZONE } });
  for (const client of [clientId, otherClientId]) await prisma.client.create({ data: { id: client, name: client } });
  await prisma.serviceCatalog.create({ data: { clientId, id: id("service"), code: id("service"), name: "API overnight service", estDurationMin: 45 } });
  await prisma.dealership.create({ data: { id: id("dealer"), clientId, name: "API overnight dealer" } });
  await prisma.depot.create({ data: { id: id("depot"), metroId: METRO, dealershipId: id("dealer"), name: "API overnight depot", lat: 43.735, lng: 7.420,
    endpointPolicies: { create: { effectiveDate: stamp("1900-01-01"), departure: "DEPOT", returnTo: "DEPOT" } } } });
  await technician("a");
  await technician("b");
  const saved = await createSolverSettings(clientId, { regularHourly: "30", overtimeHourly: "45", mileagePerMile: "0.67",
    travelBufferPercent: "10", travelBufferMinutes: 2, arrivalBufferPercent: 25, arrivalBufferMinMinutes: 15, arrivalBufferMaxMinutes: 60, fairnessBudgetPercent: "2", offerLimit: 2, windowHours: 4, bookingHorizonWeekdays: 2, horizonMode: "FIXED", horizonLeadWeekdays: 2, horizonFullPercent: 85, dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, unimprovedSearchSeconds: null, regularWindowThreshold: 2 });
  assert.ok("saved" in saved);
  const { token } = await issueToken(clientId, clientId, "API overnight smoke");
  process.env.SCHEDULER_API_URL = base;
  process.env[tokenVariable(clientId)] = token;
}

const ownRuns = () => prisma.portalOvernightRun.findMany({ where: { clientId }, orderBy: { createdAt: "asc" } });

async function claimOwn(): Promise<string> {
  const claimed = await claimRun();
  assert.ok(claimed, "A queued run is claimed");
  assert.equal(claimed.clientId, clientId, "Only this smoke's runs are queued");
  return claimed.runId;
}

async function main() {
  await setUp();
  try {
    const x = await visit("x", id("a"));
    const y = await visit("y", id("b"));
    // A run looks only at days with a visit booked, so the frozen day and the quiet day each have one.
    await visit("frozen", id("a"), FROZEN_DATE);
    await visit("quiet", id("a"), QUIET_DATE);

    // One run time a client, on or off: only one that is on is queued, and a save over a newer one is refused.
    assert.deepEqual(await loadSchedule(clientId), { enabled: false, time: null, version: null, savedAt: null }, "Nothing is made up for a client that never saved one");
    assert.equal(await enqueueDueRuns(localMinute(TODAY, 125, false, ZONE)), 0, "A client without a run time is never queued");
    const firsts = await Promise.all([saveSchedule(clientId, null, { enabled: false, time: "02:00" }), saveSchedule(clientId, null, { enabled: false, time: "02:00" })]);
    assert.equal(firsts.filter(result => "saved" in result).length, 1, "Of two first saves at once, one is refused");
    assert.equal(await enqueueDueRuns(localMinute(TODAY, 125, false, ZONE)), 0, "A client whose run is off is never queued");
    const off = await loadSchedule(clientId);
    assert.deepEqual([off.enabled, off.time, off.version], [false, "02:00", 0], "Off keeps the time");
    assert.ok(off.savedAt !== null);
    const on = await saveSchedule(clientId, off.version, { enabled: true, time: "02:00" });
    assert.ok("saved" in on && on.saved.version === 1);
    assert.deepEqual(await saveSchedule(clientId, off.version, { enabled: true, time: "05:00" }), { stale: true });
    assert.equal((await loadSchedule(clientId)).time, "02:00", "A refused save changes nothing");

    // Every process may fire the run time; one run is queued for it, and it never runs again once done.
    const due = localMinute(TODAY, 125, false, ZONE);
    const fired = await Promise.all([enqueueDueRuns(due), enqueueDueRuns(due), enqueueDueRuns(due)]);
    assert.equal(fired.reduce((sum, count) => sum + count, 0), 1, "One run per run time");
    const [scheduled] = await ownRuns();
    assert.ok(scheduled);
    assert.equal(scheduled.trigger, "SCHEDULED");
    assert.equal(scheduled.scheduledFor?.toISOString(), localMinute(TODAY, 120, false, ZONE).toISOString());

    // "Run Now" while a run is queued returns that run instead of queuing another.
    const asked = await requestRun(clientId);
    assert.equal(asked.alreadyActive, true);
    assert.equal(asked.run.runId, scheduled.id);
    assert.equal((await recentRuns(otherClientId)).length, 0, "Another client sees none of this client's runs");
    assert.equal(await activeRun(otherClientId), null, "Another client sees no run of this client waiting");

    const runId = await claimOwn();
    assert.equal(runId, scheduled.id);
    assert.equal(await claimRun(), null, "A running run is not claimed twice");
    assert.equal(await executeRun(runId, clientId, { dates: async () => [FROZEN_DATE, DATE, QUIET_DATE, UNBOOKED_DATE] }), "FINISHED");

    // The run kept a proposal per day and applied nothing.
    const [finished] = await recentRuns(clientId);
    assert.ok(finished);
    assert.equal(finished.status, "FINISHED");
    const byDate = new Map(finished.days.map(day => [day.serviceDate, day]));
    assert.equal(byDate.get(FROZEN_DATE)?.outcome, "SKIPPED", "A frozen day is left alone");
    const improved = byDate.get(DATE);
    assert.equal(improved?.outcome, "PROPOSED");
    assert.equal(improved.proposal?.decision, "IMPROVED", "One technician doing both visits saves a round trip");
    assert.equal(improved.proposal.state, "WAITING", "An improvement waits for a dispatcher");
    assert.equal(byDate.get(QUIET_DATE)?.proposal?.state, "NOTHING_TO_APPLY", "A day with nothing to move has nothing to apply");
    assert.equal(byDate.has(UNBOOKED_DATE), false, "A day with no visit booked is not proposed or recorded");
    assert.equal(finished.days.length, 3);
    assert.deepEqual(finished.planned, [FROZEN_DATE, DATE, QUIET_DATE].map(serviceDate => ({ metroId: METRO, metroName: "API overnight smoke", serviceDate })), "The booked days are stored in the run's order");
    const tab = await overnightTab(clientId);
    assert.equal(tab.run?.runId, runId, "The Overnight tab shows the latest run");
    assert.deepEqual([tab.schedule.enabled, tab.schedule.time], [true, "02:00"]);
    assert.deepEqual((await prisma.appointment.findMany({ where: { id: { in: [x, y] } }, orderBy: { id: "asc" } })).map(item => item.technicianId),
      [id("a"), id("b")], "An overnight run never applies a proposal");

    // The Optimize page lists the run for its own client only, and each day until its 6 a.m. cutoff in the metro.
    assert.equal(required(await overnightReview(clientId, METRO, ZONE, new Date()), "this client's review").runId, runId);
    assert.equal(await overnightReview(otherClientId, METRO, ZONE, new Date()), null, "Another client in the same metro sees none of this client's plans");
    const beforeCutoff = required(await overnightReview(clientId, METRO, ZONE, localMinute(FROZEN_DATE, 359, false, ZONE)), "the review before the cutoff");
    assert.equal(beforeCutoff.days[0]?.serviceDate, FROZEN_DATE, "A day is listed until 6 a.m.");
    const afterCutoff = required(await overnightReview(clientId, METRO, ZONE, localMinute(FROZEN_DATE, 360, false, ZONE)), "the review after the cutoff");
    assert.equal(afterCutoff.days[0]?.serviceDate, DATE, "From 6 a.m. the day leaves the list");

    // A run that fails on the day (the scheduler cannot be reached) finishes and takes nothing away: the plan still waits.
    const planState = async (proposalId: string) => required((await apiProposalHistory(clientId, METRO, DATE)).find(item => item.proposalId === proposalId), "the plan");
    const firstPlan = required(improved.proposal, "the first run's plan").proposalId;
    const unreachable = async () => { throw new DispatchRefused(503, "The scheduling service is unavailable. Try again shortly."); };
    const failing = (await requestRun(clientId)).run.runId;
    assert.equal(await claimOwn(), failing);
    // Every day of the run is stored before the first is sent to the scheduler.
    let plannedAtFirst: string[] | null = null;
    const watched = async () => { plannedAtFirst ??= required((await recentRuns(clientId))[0], "the run").planned.map(day => day.serviceDate); return unreachable(); };
    assert.equal(await executeRun(failing, clientId, { propose: watched, dates: async () => [DATE, QUIET_DATE] }), "FINISHED");
    assert.deepEqual(plannedAtFirst, [DATE, QUIET_DATE]);
    assert.equal((await recentRuns(clientId))[0]?.days.find(day => day.serviceDate === DATE)?.outcome, "FAILED");
    assert.equal((await planState(firstPlan)).state, "OPEN", "A run that failed on the day leaves the earlier plan approvable");

    // A run that finishes without covering the day (it has no visit in the run's horizon) retires the plan left for it.
    const elsewhere = (await requestRun(clientId)).run.runId;
    assert.equal(await claimOwn(), elsewhere);
    assert.equal(await executeRun(elsewhere, clientId, { propose: unreachable, dates: async () => [UNBOOKED_DATE] }), "FINISHED");
    assert.equal((await recentRuns(clientId))[0]?.days.length, 0, "A day with no visit is never sent to the scheduler");
    const retiredAtFinish = await planState(firstPlan);
    assert.equal(retiredAtFinish.state, "REFUSED", "A finished run retires earlier plans for days it did not cover");
    assert.equal(retiredAtFinish.refusal, REPLACED);
    await assert.rejects(commitApiProposal(clientId, firstPlan),
      (error: unknown) => error instanceof DispatchRefused && error.status === 409 && error.message === REPLACED, "A retired plan cannot be approved");

    // A run that proposes the day again retires the plan the run before it left waiting, as only the latest run is reviewed.
    const proposeAgain = async () => {
      const again = (await requestRun(clientId)).run.runId;
      assert.equal(await claimOwn(), again);
      assert.equal(await executeRun(again, clientId, { dates: async () => [DATE] }), "FINISHED");
      const plan = required((await apiProposalHistory(clientId, METRO, DATE)).find(item => item.overnightRunId === again), "the run's plan");
      assert.equal(plan.decision, "IMPROVED", "Each run finds the same improvement while none is applied");
      assert.equal(plan.state, "OPEN");
      return { runId: again, proposalId: plan.proposalId };
    };
    const second = await proposeAgain();
    const newerPlan = await proposeAgain();
    const newer = newerPlan.runId;
    const replaced = await planState(second.proposalId);
    assert.equal(replaced.state, "REFUSED", "The earlier run's waiting plan is retired when a newer run proposes its day");
    assert.equal(replaced.refusal, REPLACED);
    assert.equal(required(await overnightReview(clientId, METRO, ZONE, new Date()), "the newer review").runId, newer, "The newer run is listed");
    const history = await apiProposalHistory(clientId, METRO, DATE);

    // The dispatcher sees the newer plan on the board for that day, marked as overnight, and applies it.
    const onBoard = history.find(item => item.overnightRunId === newer);
    assert.equal(onBoard?.decision, "IMPROVED", "The newer run finds the same improvement");
    assert.equal(onBoard.state, "OPEN");
    const applied = await commitApiProposal(clientId, onBoard.proposalId);
    assert.equal(applied.state, "COMMITTED");
    assert.equal(applied.overnightRunId, newer);
    assert.equal(new Set((await prisma.appointment.findMany({ where: { id: { in: [x, y] } } })).map(item => item.technicianId)).size, 1);
    assert.equal((await recentRuns(clientId))[0]?.days.find(day => day.serviceDate === DATE)?.proposal?.state, "APPLIED");
    assert.equal(await enqueueDueRuns(due), 0, "A run time that already ran is not queued again");

    // A run still going at 1 a.m. on a day leaves that day alone: it freezes at 6 a.m. before anyone reviews a plan for it.
    const pastMidnight = (await requestRun(clientId)).run.runId;
    assert.equal(await claimOwn(), pastMidnight);
    assert.equal(await executeRun(pastMidnight, clientId, { propose: unreachable, now: () => localMinute(DATE, 60, false, ZONE), dates: async () => [DATE] }), "FINISHED");
    const sameDay = (await recentRuns(clientId))[0]?.days.find(day => day.serviceDate === DATE);
    assert.equal(sameDay?.outcome, "SKIPPED", "The day the run is on is never sent to the scheduler");
    assert.equal(sameDay.message, SAME_DAY);

    // A day nobody works is skipped and one the scheduler never had room for fails, each saying so in words that hold later.
    const reasons = (await requestRun(clientId)).run.runId;
    assert.equal(await claimOwn(), reasons);
    const refuse = async (...args: Parameters<typeof proposeApiDay>) => { throw args[2] === DATE ? new DispatchRefused(409, NO_TECHNICIANS) : new DispatchRefused(429, "The scheduler is busy. Try again shortly.", 1000); };
    assert.equal(await executeRun(reasons, clientId, { propose: refuse, sleep: async () => {}, dates: async () => [DATE, QUIET_DATE] }), "FINISHED");
    assert.deepEqual((await recentRuns(clientId))[0]?.days.map(day => [day.serviceDate, day.outcome, day.message]), [[DATE, "SKIPPED", NO_ONE_WORKS], [QUIET_DATE, "FAILED", WAS_BUSY]]);

    // "Run Now" queues a manual run; two workers claiming at once get it once. A stopping worker abandons it.
    const manual = await requestRun(clientId);
    assert.equal(manual.alreadyActive, false);
    assert.equal(manual.run.trigger, "MANUAL");
    assert.equal(manual.run.status, "QUEUED");
    const claims = await Promise.all([claimRun(), claimRun(), claimRun()]);
    assert.equal(claims.filter(claim => claim !== null).length, 1, "Concurrent workers claim a run once");
    assert.equal(await executeRun(manual.run.runId, clientId, { dates: async () => [DATE], stopping: () => true }), "ABANDONED");
    assert.equal((await recentRuns(clientId))[0]?.days.length, 0);

    // A run whose worker stopped reporting is abandoned, and a day it was still proposing keeps nothing.
    const stalled = (await requestRun(clientId)).run.runId;
    assert.equal(await claimOwn(), stalled);
    await prisma.$executeRaw`UPDATE portal_overnight_run SET "heartbeatAt" = clock_timestamp() - interval '11 minutes' WHERE id = ${stalled}::uuid`;
    assert.ok(await abandonStaleRuns() >= 1);
    const proposalsBefore = await prisma.portalApiDailyProposal.count({ where: { clientId } });
    assert.equal(await executeRun(stalled, clientId, { dates: async () => [DATE] }), "ABANDONED");
    assert.equal(await prisma.portalApiDailyProposal.count({ where: { clientId } }), proposalsBefore, "No proposal is kept without its run's record");
    const [abandoned] = await recentRuns(clientId);
    assert.equal(abandoned?.status, "ABANDONED");
    assert.equal(abandoned.days.length, 0);
    assert.equal((await requestRun(clientId)).alreadyActive, false, "An abandoned run no longer blocks a new one");

    await cancelling();
    await workerHeartbeat();
    console.log("Portal overnight smoke passed");
  } finally {
    await removeMetro();
  }
}

const storedRun = (runId: string) => prisma.portalOvernightRun.findUniqueOrThrow({ where: { id: runId } });
const noSchedulerCall = async () => { throw new Error("No day was in flight, so the scheduler must not be asked to cancel one"); };

/** Cancelling a run: while it waits, while a day is in flight, between days, and while it waits out a busy scheduler. */
async function cancelling() {
  // A queued run: only its client may cancel it, it ends without a start, and the client may Run Now again.
  const queued = required(await activeRun(clientId), "the queued run");
  assert.equal(queued.status, "QUEUED");
  assert.equal(await cancelRun(otherClientId, queued.runId, { cancelAtScheduler: noSchedulerCall }), null, "Another client cannot cancel the run");
  const cancelled = await cancelRun(clientId, queued.runId, { cancelAtScheduler: noSchedulerCall });
  assert.ok(cancelled !== null && "cancelled" in cancelled);
  assert.equal(cancelled.cancelled.status, "CANCELLED");
  assert.equal(cancelled.cancelled.startedAt, null, "A run cancelled while waiting never started");
  assert.ok(cancelled.cancelled.finishedAt !== null);
  const again = await cancelRun(clientId, queued.runId, { cancelAtScheduler: noSchedulerCall });
  assert.ok(again !== null && "ended" in again, "A run that ended cannot be cancelled again");
  assert.equal(await activeRun(clientId), null);
  assert.equal(await cancelRun(clientId, randomUUID(), { cancelAtScheduler: noSchedulerCall }), null, "An unknown run is not found");

  // A running run with a day in flight: the day is cancelled at the scheduler, the run ends CANCELLED, and the days
  // done before it keep their proposals while the day in flight records nothing.
  const running = (await requestRun(clientId)).run.runId;
  assert.equal(await claimOwn(), running);
  let inFlight: string | null = null;
  let reachedDay!: () => void;
  const reached = new Promise<void>(resolve => { reachedDay = resolve; });
  let landCancel!: () => void;
  const cancelLanded = new Promise<void>(resolve => { landCancel = resolve; });
  const blockOnDate = async (...args: Parameters<typeof proposeApiDay>) => {
    const [, , serviceDate, , requestId] = args;
    if (serviceDate !== DATE) return proposeApiDay(...args);
    inFlight = required(requestId, "the in-flight request id");
    reachedDay();
    await cancelLanded;
    // What the scheduler answers once the request is cancelled there.
    throw new DispatchRefused(409, OPTIMIZATION_CANCELLED);
  };
  const execution = executeRun(running, clientId, { propose: blockOnDate, dates: async () => [FROZEN_DATE, QUIET_DATE, DATE] });
  await reached;
  assert.equal((await storedRun(running)).currentRequestId, inFlight, "The run names the day in flight");
  const askedScheduler: string[] = [];
  const stopped = await cancelRun(clientId, running, { cancelAtScheduler: async (_client, requestId) => { askedScheduler.push(requestId); return "CANCELLING"; } });
  landCancel();
  assert.ok(stopped !== null && "cancelled" in stopped);
  assert.equal(await execution, "CANCELLED", "The worker reports the run as cancelled");
  assert.deepEqual(askedScheduler, [inFlight], "The day in flight is cancelled at the scheduler");
  const afterCancel = await storedRun(running);
  assert.equal(afterCancel.status, "CANCELLED");
  assert.equal(afterCancel.currentRequestId, null);
  const cancelledDays = new Map(required((await recentRuns(clientId)).find(item => item.runId === running), "the cancelled run").days.map(day => [day.serviceDate, day]));
  assert.equal(cancelledDays.get(FROZEN_DATE)?.outcome, "SKIPPED");
  assert.equal(cancelledDays.get(QUIET_DATE)?.outcome, "PROPOSED", "A day proposed before the cancel stays for review");
  assert.equal(cancelledDays.has(DATE), false, "The day in flight records nothing");

  // Cancelled between two days: the next day is never sent to the scheduler.
  const between = (await requestRun(clientId)).run.runId;
  assert.equal(await claimOwn(), between);
  const sentDates: string[] = [];
  const cancelAfterFirst = async (...args: Parameters<typeof proposeApiDay>) => {
    sentDates.push(args[2]);
    const proposed = await proposeApiDay(...args);
    assert.ok(await cancelRun(clientId, between, { cancelAtScheduler: noSchedulerCall }), "The day was recorded, so none is in flight");
    return proposed;
  };
  assert.equal(await executeRun(between, clientId, { propose: cancelAfterFirst, dates: async () => [QUIET_DATE, DATE] }), "CANCELLED");
  assert.deepEqual(sentDates, [QUIET_DATE], "No day is sent after the cancel");

  // Cancelled while it waits out a busy scheduler: it asks no more, and a cancel the scheduler cannot take still holds.
  const busy = (await requestRun(clientId)).run.runId;
  assert.equal(await claimOwn(), busy);
  let attempts = 0, sleeps = 0;
  const alwaysBusy = async () => { attempts++; throw new DispatchRefused(429, "The scheduler is busy. Try again shortly.", 60_000); };
  const sleepAndCancel = async () => {
    sleeps++;
    const result = await cancelRun(clientId, busy, { cancelAtScheduler: async () => { throw new Error("The scheduler cannot be reached"); } });
    assert.ok(result !== null && "cancelled" in result, "A failed cancel at the scheduler still cancels the run");
  };
  assert.equal(await executeRun(busy, clientId, { propose: alwaysBusy, sleep: sleepAndCancel, dates: async () => [DATE] }), "CANCELLED");
  assert.equal(attempts, 1, "No day is asked again after the cancel");
  assert.equal(sleeps, 1, "The wait stops at the first check after the cancel");
  assert.equal((await storedRun(busy)).status, "CANCELLED");
  assert.equal((await requestRun(clientId)).alreadyActive, false, "A cancelled run no longer blocks a new one");
}

/** A worker's reports: the first records its start, later ones only move when it was seen, and a reporting worker is running. */
async function workerHeartbeat() {
  const workerId = randomUUID();
  try {
    await beatWorker(workerId);
    const first = await prisma.portalOvernightWorker.findUniqueOrThrow({ where: { id: workerId } });
    await beatWorker(workerId);
    const second = await prisma.portalOvernightWorker.findUniqueOrThrow({ where: { id: workerId } });
    assert.equal(second.startedAt.toISOString(), first.startedAt.toISOString(), "A worker keeps its start time");
    assert.ok(second.seenAt >= first.seenAt);
    const state = await workerState();
    assert.equal(state.silent, false, "A worker that just reported is running");
    assert.ok(state.seenAt !== null && state.seenAt >= second.seenAt);
  } finally {
    await prisma.portalOvernightWorker.deleteMany({ where: { id: workerId } });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
