import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { DEFAULT_CLIENT_ID } from "../lib/clients";

/** Overnight runs as the worker stores them, for the browser suite, which has no worker and no scheduler. */

const stamp = (date: string) => new Date(`${date}T00:00:00Z`);
export const NO_ONE_WORKS = "No technicians work that day.", WAS_BUSY = "The scheduler was busy.";

/** What a run made of a day: a plan that saves something, a look that found none, or no plan, with the reason. */
export type Made = "IMPROVED" | "NO_IMPROVEMENT" | { outcome: "SKIPPED" | "FAILED"; message: string };
export interface NightRun {
  status: "QUEUED" | "RUNNING" | "FINISHED" | "ABANDONED" | "CANCELLED";
  /** The days it takes, in its order, in the first metro unless one is named. */
  planned?: readonly (string | { date: string; metro: number })[];
  /** What it made of the first of them. */
  made?: readonly Made[];
  /** How long each of those days took. */
  dayMs?: number;
}

/**
 * The test client's nights: a branch in each metro named, its run time as another person would save it, and runs. What
 * the client had before is put back by `cleanup`.
 */
export async function nights(prisma: PrismaClient, metroNames: readonly string[] = ["Omaha"]) {
  const clientId = DEFAULT_CLIENT_ID, tag = randomUUID().slice(0, 8), before = await prisma.clientOvernightTime.findUnique({ where: { clientId } }), workers: string[] = [], metroIds: string[] = [];
  const dealership = await prisma.dealership.create({ data: { clientId, name: `Overnight dealership ${tag}` } });
  for (const name of metroNames) {
    const metro = await prisma.metro.create({ data: { name, timezone: "America/Chicago" } });
    await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: `Overnight depot ${name} ${tag}`, lat: 41.25, lng: -95.93 } });
    metroIds.push(metro.id);
  }
  const metroAt = (index: number) => { const id = metroIds[index]; if (id === undefined) throw new Error(`Expected a metro number ${index}`); return id; };
  await prisma.clientOvernightTime.deleteMany({ where: { clientId } });

  /** The metro day a run plans at a place in its order. */
  const plannedAt = (run: NightRun, position: number) => {
    const day = run.planned?.[position];
    if (day === undefined) throw new Error(`Expected the run to plan a day number ${position}`);
    return typeof day === "string" ? { metroId: metroAt(0), serviceDate: stamp(day) } : { metroId: metroAt(day.metro), serviceDate: stamp(day.date) };
  };
  async function record(runId: string, day: { metroId: string; serviceDate: Date }, made: Made, finishedAt = new Date()) {
    if (typeof made !== "string") return prisma.portalOvernightDay.create({ data: { runId, ...day, ...made, finishedAt } });
    const id = `night-${tag}-${randomUUID().slice(0, 8)}`;
    await prisma.portalApiDailyProposal.create({ data: { id, clientId, ...day, requestId: randomUUID(), kind: "DAILY", decision: made, technicianDays: [{ technicianId: `technician-${tag}`, serviceDate: day.serviceDate.toISOString().slice(0, 10) }], baseline: [],
      proposal: { proposalId: id, inputRevision: "a".repeat(64), decision: made, reason: "A test plan", routes: [], unresolvedAppointmentIds: [], skippedTechnicianDays: [], costCents: 150000, overtimeMinutes: 0 } } });
    return prisma.portalOvernightDay.create({ data: { runId, ...day, outcome: "PROPOSED", proposalId: id, finishedAt } });
  }

  return {
    metroIds,
    /** Saves the client's run time under its next version. */
    schedule: (localMinute: number, enabled = true) => prisma.clientOvernightTime.upsert({ where: { clientId }, create: { clientId, localMinute, enabled, savedAt: new Date() },
      update: { localMinute, enabled, version: { increment: 1 }, savedAt: new Date() } }),
    async run(run: NightRun): Promise<string> {
      const runId = randomUUID(), made = run.made ?? [], took = run.dayMs ?? 60_000, now = Date.now(), started = new Date(now - made.length * took), begun = run.status !== "QUEUED", over = begun && run.status !== "RUNNING";
      await prisma.portalOvernightRun.create({ data: { id: runId, clientId, trigger: "MANUAL", status: run.status, createdAt: started, startedAt: begun ? started : null, heartbeatAt: begun ? new Date(now) : null, finishedAt: over ? new Date(now) : null,
        plannedDays: { create: (run.planned ?? []).map((_, position) => ({ position, ...plannedAt(run, position) })) } } });
      for (const [index, day] of made.entries()) await record(runId, plannedAt(run, index), day, new Date(started.getTime() + (index + 1) * took));
      return runId;
    },
    /** The worker takes the run and works out its days, in one step as it does. */
    async begin(runId: string, planned: readonly string[]) {
      await prisma.portalOvernightRun.update({ where: { id: runId }, data: { status: "RUNNING", startedAt: new Date(), heartbeatAt: new Date() } });
      await prisma.portalOvernightPlannedDay.createMany({ data: planned.map((date, position) => ({ runId, position, metroId: metroAt(0), serviceDate: stamp(date) })) });
    },
    /** The worker records what it made of a day. */
    make: (runId: string, date: string, made: Made) => record(runId, { metroId: metroAt(0), serviceDate: stamp(date) }, made),
    end: (runId: string, status: "FINISHED" | "ABANDONED" | "CANCELLED") => prisma.portalOvernightRun.update({ where: { id: runId }, data: { status, finishedAt: new Date() } }),
    /** An overnight worker that has just reported; without one no run would start. */
    async worker() {
      const id = randomUUID();
      workers.push(id);
      await prisma.portalOvernightWorker.create({ data: { id, startedAt: new Date(), seenAt: new Date() } });
    },
    clear: () => prisma.portalOvernightRun.deleteMany({ where: { clientId } }),
    async cleanup() {
      await prisma.portalOvernightRun.deleteMany({ where: { clientId } });
      await prisma.portalApiDailyProposal.deleteMany({ where: { metroId: { in: metroIds } } });
      await prisma.portalOvernightWorker.deleteMany({ where: { id: { in: workers } } });
      await prisma.clientOvernightTime.deleteMany({ where: { clientId } });
      if (before !== null) await prisma.clientOvernightTime.create({ data: before });
      await prisma.depot.deleteMany({ where: { dealershipId: dealership.id } });
      await prisma.dealership.delete({ where: { id: dealership.id } });
      await prisma.metro.deleteMany({ where: { id: { in: metroIds } } });
    },
  };
}
export type Nights = Awaited<ReturnType<typeof nights>>;
