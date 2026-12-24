import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { DispatchRefused, NO_TECHNICIANS, proposeApiDay, REPLACED } from "./apiDispatch";
import { frozen } from "./apiTimeOffCore";
import { ABANDON_AFTER_MINUTES, busyRetryDelayMs, dueSlot, minuteOf, overnightDates, overnightEnd, RUN_STATUSES, timeOf, workerSilent,
  type ActiveRun, type RunStatus } from "./overnightCore";
import { cancelRequest } from "./schedulerApi";
import { clientTimeZone, metroTimeZone } from "./clientTimeZone";
import { dynamicHorizon, lastBookedDate, scanWindow } from "./bookingHorizonCore";
import { storedHorizon } from "./clientSettings";
import { loadSolverSettings } from "./clientSettingsStore";
import { buildClientSnapshot, SnapshotError } from "./clientSnapshot";
import { required, type OvernightRun, type OvernightSchedule, type OvernightState } from "./contracts";
import { todayInTz } from "./date";

/**
 * The portal's overnight optimization, acting as the host for each client: a run asks the scheduling API for a daily
 * proposal of every day ahead with a visit booked, in every metro the client serves, and keeps each one for a dispatcher to review. Nothing
 * is applied. Runs are queued in the database, by "Run Now" or at the client's run time, and a worker claims them.
 */

export { ABANDON_AFTER_MINUTES } from "./overnightCore";

export type RunTrigger = "SCHEDULED" | "MANUAL";
export type { RunStatus } from "./overnightCore";
export type DayOutcome = "PROPOSED" | "SKIPPED" | "FAILED";

const TRIGGERS: readonly RunTrigger[] = ["SCHEDULED", "MANUAL"];
const OUTCOMES: readonly DayOutcome[] = ["PROPOSED", "SKIPPED", "FAILED"];
const DECISIONS = ["IMPROVED", "NO_IMPROVEMENT", "REJECTED_BY_POLICY"] as const;

function member<T extends string>(values: readonly T[], value: string, what: string): T {
  const found = values.find(item => item === value);
  if (found === undefined) throw new Error(`Stored overnight ${what} ${value} is not known`);
  return found;
}

const scheduleColumns = { localMinute: true, enabled: true, version: true, savedAt: true } as const;
type StoredSchedule = Prisma.ClientOvernightTimeGetPayload<{ select: typeof scheduleColumns }>;
const scheduleView = (row: StoredSchedule): OvernightSchedule =>
  ({ enabled: row.enabled, time: timeOf(row.localMinute), version: row.version, savedAt: row.savedAt?.toISOString() ?? null });

/** When the client's run starts by itself. One that never saved a time has none, and its runs start with "Run Now". */
export async function loadSchedule(clientId: string): Promise<OvernightSchedule> {
  const row = await prisma.clientOvernightTime.findUnique({ where: { clientId }, select: scheduleColumns });
  return row === null ? { enabled: false, time: null, version: null, savedAt: null } : scheduleView(row);
}

/**
 * Saves the client's run time if nobody saved it since `expectedVersion` was read, null for a client that had none.
 * Another save in between is reported as stale rather than overwritten.
 */
export async function saveSchedule(clientId: string, expectedVersion: number | null, input: { enabled: boolean; time: string }): Promise<{ saved: OvernightSchedule } | { stale: true }> {
  const values = { localMinute: minuteOf(input.time), enabled: input.enabled, savedAt: new Date() };
  return prisma.$transaction(async tx => {
    const { count } = expectedVersion === null ? await tx.clientOvernightTime.createMany({ data: [{ clientId, ...values }], skipDuplicates: true })
      : await tx.clientOvernightTime.updateMany({ where: { clientId, version: expectedVersion }, data: { ...values, version: { increment: 1 } } });
    if (count !== 1) return { stale: true } as const;
    return { saved: scheduleView(await tx.clientOvernightTime.findUniqueOrThrow({ where: { clientId }, select: scheduleColumns })) };
  });
}

/** What the Overnight tab shows: when the run starts, the client's latest run, and whether a worker is there for it. */
export async function overnightTab(clientId: string): Promise<OvernightState> {
  const [schedule, [run = null], { silent }] = await Promise.all([loadSchedule(clientId), recentRuns(clientId, 1), workerState()]);
  return { schedule, run, workerSilent: silent };
}

/** Queues a manual run, unless the client already has a queued or running run, which is returned instead. */
export async function requestRun(clientId: string): Promise<{ run: OvernightRun; alreadyActive: boolean }> {
  const id = randomUUID();
  const inserted = await prisma.$executeRaw`INSERT INTO portal_overnight_run (id, "clientId", trigger, status)
    VALUES (${id}::uuid, ${clientId}, 'MANUAL', 'QUEUED') ON CONFLICT DO NOTHING`;
  if (inserted === 1) return { run: await runView(clientId, id), alreadyActive: false };
  const active = await prisma.portalOvernightRun.findFirst({ where: { clientId, status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } });
  // The active run finished between the insert and this read; asking again queues a new one.
  if (active === null) return requestRun(clientId);
  return { run: await runView(clientId, active.id), alreadyActive: true };
}

/**
 * Queues a run for each client whose run is on and whose time is due at `now`. Every portal process may do this; the
 * first insert for a run time wins, and a client with a run already queued or running gets none until it ends.
 */
export async function enqueueDueRuns(now: Date): Promise<number> {
  const times = await prisma.clientOvernightTime.findMany({ where: { enabled: true }, select: { clientId: true, localMinute: true } });
  let queued = 0;
  for (const { clientId, localMinute } of times) {
    // A run time is on the client's own clock; a client without a branch has nothing to optimize.
    const zone = await clientTimeZone(clientId);
    if (zone === null) continue;
    const slot = dueSlot(localMinute, now, zone);
    if (slot === null) continue;
    queued += await prisma.$executeRaw`INSERT INTO portal_overnight_run (id, "clientId", trigger, "scheduledFor", status)
      VALUES (${randomUUID()}::uuid, ${clientId}, 'SCHEDULED', ${slot}, 'QUEUED') ON CONFLICT DO NOTHING`;
  }
  return queued;
}

/** Ends running runs whose worker stopped reporting. The days they finished stay recorded. */
export async function abandonStaleRuns(): Promise<number> {
  return prisma.$executeRaw`UPDATE portal_overnight_run SET status = 'ABANDONED', "finishedAt" = clock_timestamp(), "currentRequestId" = NULL
    WHERE status = 'RUNNING' AND "heartbeatAt" < clock_timestamp() - make_interval(mins => ${ABANDON_AFTER_MINUTES}::int)`;
}

/** Claims the oldest queued run; several workers never claim the same one. */
export async function claimRun(): Promise<{ runId: string; clientId: string } | null> {
  const rows = await prisma.$queryRaw<{ id: string; clientId: string }[]>`UPDATE portal_overnight_run
    SET status = 'RUNNING', "startedAt" = clock_timestamp(), "heartbeatAt" = clock_timestamp()
    WHERE id = (SELECT id FROM portal_overnight_run WHERE status = 'QUEUED' ORDER BY "createdAt", id FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING id::text AS id, "clientId"`;
  const [row, extra] = rows;
  if (extra !== undefined) throw new Error("Claiming an overnight run returned more than one run");
  return row === undefined ? null : { runId: row.id, clientId: row.clientId };
}

/** Records that the worker `workerId` is alive; the first report of a worker also records when it started. */
export async function beatWorker(workerId: string): Promise<void> {
  await prisma.$executeRaw`INSERT INTO portal_overnight_worker (id, "startedAt", "seenAt") VALUES (${workerId}::uuid, clock_timestamp(), clock_timestamp())
    ON CONFLICT (id) DO UPDATE SET "seenAt" = clock_timestamp()`;
  await prisma.$executeRaw`DELETE FROM portal_overnight_worker WHERE "seenAt" < clock_timestamp() - interval '1 day'`;
}

/**
 * When any overnight worker last reported, and whether none is running now, by the database's clock. `seenAt` is null
 * when no worker has reported in the last day.
 */
export async function workerState(): Promise<{ seenAt: Date | null; silent: boolean }> {
  const rows = await prisma.$queryRaw<{ seenAt: Date | null; now: Date }[]>`SELECT max("seenAt") AS "seenAt", clock_timestamp() AS now FROM portal_overnight_worker`;
  const row = required(rows[0], "overnight worker state");
  return { seenAt: row.seenAt, silent: workerSilent(row.seenAt, row.now) };
}

/** The client's queued or running run, for the Optimize page to show and cancel; null when there is none. */
export async function activeRun(clientId: string): Promise<ActiveRun | null> {
  const run = await prisma.portalOvernightRun.findFirst({ where: { clientId, status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true, status: true, startedAt: true } });
  if (run === null) return null;
  const status = member(RUN_STATUSES, run.status, "status");
  if (status !== "QUEUED" && status !== "RUNNING") throw new Error(`Overnight run ${run.id} was read as active but is ${status}`);
  const { silent } = await workerState();
  return { runId: run.id, status, startedAt: run.startedAt?.toISOString() ?? null, workerSilent: silent };
}

class RunEnded extends Error {
  constructor(runId: string) { super(`Overnight run ${runId} is no longer running`); this.name = "RunEnded"; }
}

/** Moves a running run's heartbeat, or throws RunEnded when it was cancelled or abandoned meanwhile. */
async function stillRunning(runId: string): Promise<void> {
  const alive = await prisma.$executeRaw`UPDATE portal_overnight_run SET "heartbeatAt" = clock_timestamp() WHERE id = ${runId}::uuid AND status = 'RUNNING'`;
  if (alive !== 1) throw new RunEnded(runId);
}

/**
 * The client's overnight plans from runs other than `runId` that still wait for a dispatcher. A client has one run at a
 * time and only a running run records days, so they are the plans of earlier runs. Plans a dispatcher asked for have
 * no overnight day and are never among them.
 */
function earlierWaiting(clientId: string, runId: string) {
  return { clientId, kind: "DAILY", decision: "IMPROVED", receiptId: null, commitRefusal: null, deniedAt: null,
    overnightDay: { is: { runId: { not: runId } } } } satisfies Prisma.PortalApiDailyProposalWhereInput;
}

/**
 * Records one metro day of a running run and moves its heartbeat, or throws RunEnded if the run was ended meanwhile.
 * A day the run proposed or skipped retires the plan an earlier run left waiting for it, in the same transaction: the
 * run has dealt with the day, and only the latest run is reviewed. Each is recorded as refused with {@link REPLACED},
 * which every reader treats as decided; a commit that lands first keeps its plan. A day the run failed on keeps the
 * earlier plan, so a run that could not reach the scheduler takes nothing away from the dispatcher.
 */
async function recordDay(tx: Prisma.TransactionClient, runId: string, clientId: string, metroId: string, serviceDate: string,
  outcome: DayOutcome, proposalId: string | null, message: string | null): Promise<void> {
  const alive = await tx.$executeRaw`UPDATE portal_overnight_run SET "heartbeatAt" = clock_timestamp(), "currentRequestId" = NULL
    WHERE id = ${runId}::uuid AND status = 'RUNNING'`;
  if (alive !== 1) throw new RunEnded(runId);
  const day = new Date(`${serviceDate}T00:00:00Z`);
  await tx.portalOvernightDay.create({ data: { runId, metroId, serviceDate: day, outcome, proposalId, message } });
  if (outcome !== "FAILED")
    await tx.portalApiDailyProposal.updateMany({ where: { ...earlierWaiting(clientId, runId), metroId, serviceDate: day }, data: { commitRefusal: REPLACED } });
}

/**
 * Finishes a running run and retires the plans earlier runs left waiting for days it did not record: days past its
 * horizon or with no visit booked any more. Days it failed on keep their earlier plan. False when the run was ended
 * meanwhile, and then nothing is retired: a run cancelled or abandoned part-way leaves the days it never reached alone.
 */
async function finishRun(runId: string, clientId: string): Promise<boolean> {
  return prisma.$transaction(async tx => {
    const finished = await tx.portalOvernightRun.updateMany({ where: { id: runId, status: "RUNNING" },
      data: { status: "FINISHED", finishedAt: new Date(), currentRequestId: null } });
    if (finished.count !== 1) return false;
    const failed = await tx.portalOvernightDay.findMany({ where: { runId, outcome: "FAILED" }, select: { metroId: true, serviceDate: true } });
    const retired = await tx.portalApiDailyProposal.updateMany({ where: { ...earlierWaiting(clientId, runId),
      ...(failed.length === 0 ? {} : { NOT: failed.map(day => ({ metroId: day.metroId, serviceDate: day.serviceDate })) }) }, data: { commitRefusal: REPLACED } });
    if (retired.count > 0) console.info("Overnight run retired earlier plans for days it did not cover", runId, clientId, retired.count);
    return true;
  });
}

export interface RunDependencies {
  propose: typeof proposeApiDay;
  now: () => Date;
  /** The days of a metro's horizon; by default ten weekdays, or the client's dynamic horizon there. Only those with a visit booked are proposed. */
  dates: (now: Date, clientId: string, metroId: string) => Promise<string[]>;
  /** Checked between days; true stops the run and abandons it, keeping the days already done. */
  stopping: () => boolean;
  /** Waits before a day is asked again after the scheduler answered 429. */
  sleep: (ms: number) => Promise<void>;
}

/**
 * Ten weekdays from tomorrow for a fixed horizon. A dynamic horizon is chosen from the metro's schedule as a booking search would, and
 * reaches the last booked day too. When the schedule cannot be read the run covers the whole cap window, so no booked
 * day is skipped and each day records its own outcome.
 */
async function runDates(now: Date, clientId: string, metroId: string): Promise<string[]> {
  const zone = await metroTimeZone(metroId);
  const settings = await loadSolverSettings(clientId);
  if (settings === null) return overnightDates(now, zone);
  const today = todayInTz(zone, now);
  const horizon = storedHorizon(settings);
  if (horizon.mode === "FIXED") return overnightDates(now, zone);
  const { rule } = horizon;
  try {
    const scan = await buildClientSnapshot(clientId, metroId, scanWindow(today, rule));
    const decision = dynamicHorizon(today, scan, rule), booked = lastBookedDate(scan);
    const end = overnightEnd(required(decision.dates.at(-1), "dynamic horizon end"), booked);
    console.info("Overnight horizon", clientId, metroId, { dates: decision.dates.length, lastFullDate: decision.lastFullDate, capped: decision.capped, lastBookedDate: booked, end });
    return overnightDates(now, zone, end);
  } catch (error) {
    console.error("Overnight horizon unavailable; covering the cap window", clientId, metroId, error);
    return overnightDates(now, zone, required(scanWindow(today, rule).at(-1), "cap window end"));
  }
}

/**
 * The days of a metro's horizon the run proposes: those with a visit booked for the client there, as a day's own
 * snapshot reads them. A day with no visit has nothing to optimize, so it is not sent to the scheduler or recorded.
 * When the schedule cannot be read every day is kept, so each records its own outcome and none is passed over unseen.
 */
async function bookedDays(clientId: string, metroId: string, horizon: readonly string[]): Promise<string[]> {
  if (horizon.length === 0) return [];
  try {
    const snapshot = await buildClientSnapshot(clientId, metroId, horizon);
    const booked = new Set(snapshot.appointments.map(appointment => appointment.serviceDate));
    return horizon.filter(date => booked.has(date));
  } catch (error) {
    if (!(error instanceof SnapshotError)) throw error;
    console.error("Overnight booked days unavailable; proposing every day of the horizon", clientId, metroId, error);
    return [...horizon];
  }
}

const defaults: RunDependencies = { propose: proposeApiDay, now: () => new Date(), dates: runDates, stopping: () => false,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) };

interface PlannedDay { metroId: string; serviceDate: string }

/**
 * Works out the days a running run takes, those with a visit booked in every metro the client serves, and stores them
 * in its order before it starts on the first, so whoever watches the run sees how far it is. Throws RunEnded when the
 * run was cancelled or abandoned meanwhile.
 */
async function planDays(runId: string, clientId: string, now: () => Date, dates: RunDependencies["dates"]): Promise<PlannedDay[]> {
  const metros = await prisma.depot.findMany({ where: { dealership: { clientId } }, select: { metroId: true }, distinct: ["metroId"], orderBy: { metroId: "asc" } });
  const planned: PlannedDay[] = [];
  for (const { metroId } of metros) {
    await stillRunning(runId);
    for (const serviceDate of await bookedDays(clientId, metroId, await dates(now(), clientId, metroId))) planned.push({ metroId, serviceDate });
  }
  await prisma.$transaction(async tx => {
    const alive = await tx.$executeRaw`UPDATE portal_overnight_run SET "heartbeatAt" = clock_timestamp() WHERE id = ${runId}::uuid AND status = 'RUNNING'`;
    if (alive !== 1) throw new RunEnded(runId);
    await tx.portalOvernightPlannedDay.createMany({ data: planned.map(({ metroId, serviceDate }, position) => ({ runId, position, metroId, serviceDate: new Date(`${serviceDate}T00:00:00Z`) })) });
  });
  return planned;
}

/**
 * Proposes every day with a visit booked, of a claimed run, in every metro the client serves, one at a time, and
 * finishes the run. The days are worked out and stored first (planDays). A day the scheduler cannot propose is recorded with the reason and the run moves on; nothing is ever
 * applied. Earlier runs' plans still waiting are retired day by day as this run deals with each (recordDay), and the
 * rest when it finishes (finishRun).
 */
export async function executeRun(runId: string, clientId: string, dependencies: Partial<RunDependencies> = {}): Promise<RunStatus> {
  const { propose, now, dates, stopping, sleep } = { ...defaults, ...dependencies };
  try {
    for (const { metroId, serviceDate } of await planDays(runId, clientId, now, dates)) {
      if (stopping()) {
        const abandoned = await prisma.portalOvernightRun.updateMany({ where: { id: runId, status: "RUNNING" },
          data: { status: "ABANDONED", finishedAt: new Date(), currentRequestId: null } });
        return abandoned.count === 1 ? "ABANDONED" : storedStatus(runId);
      }
      await proposeDay(runId, clientId, metroId, serviceDate, propose, now, sleep, stopping);
    }
  } catch (error) {
    // Cancelled by a user, or abandoned as stale: the run says which.
    if (error instanceof RunEnded) return storedStatus(runId);
    throw error;
  }
  return await finishRun(runId, clientId) ? "FINISHED" : storedStatus(runId);
}

async function storedStatus(runId: string): Promise<RunStatus> {
  const run = await prisma.portalOvernightRun.findUnique({ where: { id: runId }, select: { status: true } });
  if (run === null) throw new Error(`Overnight run ${runId} not found`);
  return member(RUN_STATUSES, run.status, "status");
}

/** Why a run skips the day it is on (lib/overnightCore.ts overnightDates). */
export const SAME_DAY = "The day began before the run reached it, and it freezes at 6 a.m. before a plan for it could be reviewed.";

/** Why a run skips a day the client's technicians all have off, and what it says of one the scheduler had no room for. */
export const NO_ONE_WORKS = "No technicians work that day.", WAS_BUSY = "The scheduler was busy.";

/** The longest a worker sleeps between checks that its run was not cancelled, while it waits out a busy scheduler. */
const CANCEL_CHECK_MS = 5000;

/** Waits `ms` in slices, moving the run's heartbeat after each, and throws RunEnded as soon as the run was ended. */
async function waitWhileRunning(runId: string, ms: number, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (let left = ms; left > 0; left -= CANCEL_CHECK_MS) {
    await sleep(Math.min(left, CANCEL_CHECK_MS));
    await stillRunning(runId);
  }
}

async function proposeDay(runId: string, clientId: string, metroId: string, serviceDate: string, propose: typeof proposeApiDay, now: () => Date,
  sleep: (ms: number) => Promise<void>, stopping: () => boolean) {
  const record = (outcome: DayOutcome, message: string) => prisma.$transaction(tx => recordDay(tx, runId, clientId, metroId, serviceDate, outcome, null, message));
  const zone = await metroTimeZone(metroId);
  for (let attempt = 1; ; attempt++) {
    // A run that reaches a day after its 6 a.m. cutoff leaves it alone, as the scheduler would refuse to change it.
    if (frozen(serviceDate, now(), zone)) return record("SKIPPED", "The day is frozen after 6 a.m.");
    // A run still going past midnight leaves the day it is now on alone too: it freezes before anyone reviews a plan for it.
    if (serviceDate <= todayInTz(zone, now())) return record("SKIPPED", SAME_DAY);
    // The day's request is kept on the run first, so a cancel can cancel it at the scheduler; a run ended before
    // then never sends it.
    const requestId = randomUUID();
    const claimed = await prisma.$executeRaw`UPDATE portal_overnight_run SET "currentRequestId" = ${requestId}::uuid, "heartbeatAt" = clock_timestamp()
      WHERE id = ${runId}::uuid AND status = 'RUNNING'`;
    if (claimed !== 1) throw new RunEnded(runId);
    try {
      // Each day waits in the scheduler's queue, where every client's days take turns, rather than in an open call.
      await propose(clientId, metroId, serviceDate, async (tx, proposalId) => {
        await recordDay(tx, runId, clientId, metroId, serviceDate, "PROPOSED", proposalId, null);
        return runId;
      }, requestId, true);
      return;
    } catch (error) {
      if (error instanceof RunEnded) throw error;
      if (error instanceof DispatchRefused) {
        // The scheduler is busy with other calculations: wait as long as it asks, then ask for the day again.
        const wait = error.status === 429 && !stopping() ? busyRetryDelayMs(attempt, error.retryAfterMs) : null;
        if (wait !== null) { await waitWhileRunning(runId, wait, sleep); continue; }
        // Read after the run, so it says what happened rather than what to do about it now.
        return error.message === NO_TECHNICIANS ? record("SKIPPED", NO_ONE_WORKS) : record("FAILED", error.status === 429 ? WAS_BUSY : error.message);
      }
      console.error("Overnight day failed", runId, metroId, serviceDate, error);
      return record("FAILED", "The day could not be proposed. Ask an administrator to check the portal logs.");
    }
  }
}

function dayView(day: Prisma.PortalOvernightRunGetPayload<{ include: typeof runInclude }>["days"][number]): OvernightRun["days"][number] {
  const outcome = member(OUTCOMES, day.outcome, "day outcome");
  if ((outcome === "PROPOSED") !== (day.proposal !== null)) throw new Error(`Overnight day ${day.runId} ${day.metroId} does not match its proposal`);
  const proposal = day.proposal === null ? null : { proposalId: day.proposal.id, decision: member(DECISIONS, day.proposal.decision, "proposal decision"),
    state: day.proposal.receiptId !== null ? "APPLIED" as const : day.proposal.commitRefusal !== null ? "REFUSED" as const
      : day.proposal.deniedAt !== null ? "DENIED" as const : day.proposal.decision === "IMPROVED" ? "WAITING" as const : "NOTHING_TO_APPLY" as const };
  return { metroId: day.metroId, serviceDate: day.serviceDate.toISOString().slice(0, 10), outcome, message: day.message, finishedAt: day.finishedAt.toISOString(), proposal };
}

const runInclude = Prisma.validator<Prisma.PortalOvernightRunInclude>()({ days: { orderBy: [{ metroId: "asc" }, { serviceDate: "asc" }],
  include: { metro: { select: { name: true } }, proposal: { select: { id: true, decision: true, receiptId: true, commitRefusal: true, deniedAt: true } } } },
  plannedDays: { orderBy: { position: "asc" }, include: { metro: { select: { name: true } } } } });

function toView(run: Prisma.PortalOvernightRunGetPayload<{ include: typeof runInclude }>): OvernightRun {
  return { runId: run.id, trigger: member(TRIGGERS, run.trigger, "trigger"), status: member(RUN_STATUSES, run.status, "status"),
    scheduledFor: run.scheduledFor?.toISOString() ?? null, createdAt: run.createdAt.toISOString(), startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null, days: run.days.map(dayView),
    // A run from before its days were stored first took at least the ones it recorded.
    planned: (run.plannedDays.length > 0 ? run.plannedDays : run.days).map(day => ({ metroId: day.metroId, metroName: day.metro.name, serviceDate: day.serviceDate.toISOString().slice(0, 10) })) };
}

async function runView(clientId: string, runId: string): Promise<OvernightRun> {
  const run = await prisma.portalOvernightRun.findFirst({ where: { id: runId, clientId }, include: runInclude });
  if (run === null) throw new Error(`Overnight run ${runId} of client ${clientId} not found`);
  return toView(run);
}

export interface CancelDependencies {
  /** Cancels the in-flight day's request at the scheduler. */
  cancelAtScheduler: (clientId: string, requestId: string) => Promise<unknown>;
}

/**
 * Cancels the client's run while it is queued or running. A running run's in-flight day is cancelled at the scheduler
 * too, and the worker stops at its next step; days already proposed stay for review. `ended` is the run when it had
 * already ended; null when the client has no such run.
 */
export async function cancelRun(clientId: string, runId: string, dependencies: Partial<CancelDependencies> = {}):
  Promise<{ cancelled: OvernightRun } | { ended: OvernightRun } | null> {
  const { cancelAtScheduler } = { cancelAtScheduler: cancelRequest, ...dependencies };
  // The row is locked while it is read, so the request it names is the one in flight when the run was cancelled.
  const rows = await prisma.$queryRaw<{ requestId: string | null }[]>`UPDATE portal_overnight_run AS run
    SET status = 'CANCELLED', "finishedAt" = clock_timestamp(), "currentRequestId" = NULL
    FROM (SELECT id, "currentRequestId" FROM portal_overnight_run WHERE id = ${runId}::uuid AND "clientId" = ${clientId}
      AND status IN ('QUEUED', 'RUNNING') FOR UPDATE) AS previous
    WHERE run.id = previous.id
    RETURNING previous."currentRequestId"::text AS "requestId"`;
  const [row, extra] = rows;
  if (extra !== undefined) throw new Error("Cancelling an overnight run changed more than one run");
  if (row === undefined) {
    const exists = await prisma.portalOvernightRun.findFirst({ where: { id: runId, clientId }, select: { id: true } });
    return exists === null ? null : { ended: await runView(clientId, runId) };
  }
  if (row.requestId !== null) {
    // The run is cancelled whatever the scheduler answers: the worker drops the day's result when it tries to record it.
    try { await cancelAtScheduler(clientId, row.requestId); }
    catch (error) { console.error("Overnight cancel could not cancel the day at the scheduler", runId, row.requestId, error); }
  }
  return { cancelled: await runView(clientId, runId) };
}

/** The client's latest runs, newest first. */
export async function recentRuns(clientId: string, take = 10): Promise<OvernightRun[]> {
  const runs = await prisma.portalOvernightRun.findMany({ where: { clientId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take, include: runInclude });
  return runs.map(toView);
}
