import { randomUUID } from "node:crypto";
import type { PortalApiDailyProposal, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { buildClientSnapshot, SnapshotError } from "./clientSnapshot";
import type { TechnicianDayKey } from "./apiBookingCore";
import { checkDailyReceipt, checkProposal, proposalChanges, storedProposal, type Placement, type ProposalChange } from "./apiDispatchCore";
import { currentLastModified, StaleReceipt, writeReceipt } from "./apiReceipt";
import type { PublicSnapshot } from "./publicApi";
import { awaitDailyProposal, commitDailyProposal, createDailyProposal, createRepairProposal, proposalTimeoutMs, SchedulerApiError, type CommitReceipt,
  type DailyProposal } from "./schedulerApi";

/**
 * Daily optimization and absence repair through the public scheduling API, with the portal acting as WaterFlex
 * Software for one client: propose with a snapshot of the client's own technicians and appointments in the metro,
 * keep the proposal, and apply it by committing with current timestamps and writing the receipt with a
 * compare-and-set. A repair proposal belongs to a time-off request and is applied only by approving that request.
 */

/** A dispatch step the dispatcher sees: an HTTP status and a message. 429 and 503 can be retried. */
export class DispatchRefused extends Error {
  /** `retryAfterMs`: for a 429, how long the scheduler asked to wait before trying again, or null when it did not say. */
  constructor(readonly status: number, message: string, readonly retryAfterMs: number | null = null) { super(message); this.name = "DispatchRefused"; }
}

export const CHANGED = "The schedule changed since this proposal was made. Preview the day again.";
export const NO_TECHNICIANS = "No technician of this client works in this metro on that day.";
export const OPTIMIZATION_CANCELLED = "Optimization cancelled. Nothing was changed.";
export const DENIED = "A dispatcher denied this plan, so it can no longer be applied.";
/** Why an overnight plan still waiting can no longer be applied once a newer run has dealt with its day: only the latest run is reviewed. */
export const REPLACED = "A newer overnight run replaced this plan.";

export type ProposalState = "OPEN" | "COMMITTED" | "REFUSED" | "DENIED" | "NOT_COMMITTABLE";

export interface ApiProposalView {
  proposalId: string;
  serviceDate: string;
  createdAt: string;
  decision: DailyProposal["decision"];
  reason: string;
  costCents: number;
  /** A cost that no plan for the day can beat, as the day was when the proposal was made; null when the scheduler did not work one out. */
  costLowerBoundCents: number | null;
  state: ProposalState;
  committedAt: string | null;
  refusal: string | null;
  /** When a dispatcher denied the plan; null unless the state is DENIED. */
  deniedAt: string | null;
  routes: DailyProposal["routes"];
  unresolvedAppointmentIds: string[];
  skippedTechnicianDays: DailyProposal["skippedTechnicianDays"];
  changes: ProposalChange[];
  /** The overnight run that made the proposal, or null when a dispatcher asked for it. */
  overnightRunId: string | null;
}

/** A stored proposal row's JSON, validated against its row. */
export function storedProposalOf(row: PortalApiDailyProposal) {
  const parsed = storedProposal.safeParse({ proposal: row.proposal, technicianDays: row.technicianDays, baseline: row.baseline });
  if (!parsed.success) throw new Error(`Stored proposal ${row.id} is not valid: ${parsed.error.message}`);
  if (parsed.data.proposal.proposalId !== row.id || parsed.data.proposal.decision !== row.decision) throw new Error(`Stored proposal ${row.id} does not match its row`);
  return parsed.data;
}

export function view(row: PortalApiDailyProposal, overnightRunId: string | null): ApiProposalView {
  const { proposal, baseline } = storedProposalOf(row);
  const state: ProposalState = row.receiptId !== null ? "COMMITTED" : row.commitRefusal !== null ? "REFUSED"
    : row.deniedAt !== null ? "DENIED" : proposal.decision === "IMPROVED" ? "OPEN" : "NOT_COMMITTABLE";
  return { proposalId: row.id, serviceDate: row.serviceDate.toISOString().slice(0, 10), createdAt: row.createdAt.toISOString(),
    decision: proposal.decision, reason: proposal.reason, costCents: proposal.costCents,
    costLowerBoundCents: proposal.costLowerBoundCents ?? null, state,
    committedAt: row.committedAt?.toISOString() ?? null, refusal: row.commitRefusal, deniedAt: row.deniedAt?.toISOString() ?? null,
    routes: proposal.routes, unresolvedAppointmentIds: proposal.unresolvedAppointmentIds, skippedTechnicianDays: proposal.skippedTechnicianDays,
    changes: proposalChanges(baseline, proposal), overnightRunId };
}

/** A daily proposal row with the overnight run that made it, if any. */
type DailyRow = PortalApiDailyProposal & { overnightDay: { runId: string } | null };
const withOvernight = { overnightDay: { select: { runId: true } } } as const;
const dailyView = (row: DailyRow) => view(row, row.overnightDay?.runId ?? null);

export function refusedFor(error: unknown): never {
  if (error instanceof SnapshotError) {
    if (error.code === "NOT_CONFIGURED") throw new DispatchRefused(503, "Scheduling is not set up for this client yet.");
    if (error.code === "METRO_NOT_FOUND" || error.code === "METRO_NOT_SERVED") throw new DispatchRefused(404, "Metro not found");
    throw new DispatchRefused(409, `The schedule needs attention before it can be optimized: ${error.message}`);
  }
  if (error instanceof SchedulerApiError) {
    if (error.code === "NOT_CONNECTED") { console.error("Scheduling API not connected", error.message); throw new DispatchRefused(503, "Scheduling is not connected for this client."); }
    if (error.code === "BUSY") throw new DispatchRefused(429, "The scheduler is busy. Try again shortly.", error.retryAfterMs);
    if (error.code === "CANCELLED") throw new DispatchRefused(409, OPTIMIZATION_CANCELLED);
    if (error.code === "INCOMPLETE_FACTS") throw new DispatchRefused(422, error.message);
    // The day's routes run late or past a shift as they stand; the scheduler names each technician-day (spec 1.10.0).
    if (error.code === "CURRENT_ROUTES_INFEASIBLE") throw new DispatchRefused(422, `The current routes need attention before they can be optimized. ${error.message}`);
    if (error.code === "INTERNAL_ERROR") {
      console.error("Scheduling API calculation failed", error.status, error.message);
      throw new DispatchRefused(502, "The scheduler failed on this day, and trying again fails the same way. Ask an administrator to check the scheduler logs.");
    }
    if (error.code === "ROUTING_UNAVAILABLE" || error.code === "CALCULATION_UNAVAILABLE" || error.code === "SERVICE_UNAVAILABLE" || error.code === "TRANSPORT")
      throw new DispatchRefused(503, `${error.message}. Try again shortly.`);
    console.error("Scheduling API call failed", error.status, error.code, error.message);
    throw new DispatchRefused(502, "The scheduling service failed. Try again, and if it fails again ask an administrator to check the logs.");
  }
  throw error;
}

/** How long an overnight day may wait in the scheduler's queue before the run records it as failed. */
export const QUEUED_DAY_LIMIT_MS = 20 * 60_000;

/**
 * Asks the scheduler for an optimized day of the client's technicians in the metro, and keeps the proposal. An
 * overnight run passes `record`, which links the proposal to the run in the transaction that stores it, and `queued`,
 * which sends the day to the scheduler's queue (Prefer: respond-async) and polls it instead of holding a call open. A
 * dispatcher passes the `requestId` the board can cancel with; anything else gets a new one.
 */
export async function proposeApiDay(clientId: string, metroId: string, serviceDate: string,
  record?: (tx: Prisma.TransactionClient, proposalId: string) => Promise<string>, requestId: string = randomUUID(), queued = false): Promise<ApiProposalView> {
  let proposal: DailyProposal;
  let snapshot: PublicSnapshot;
  try {
    snapshot = await buildClientSnapshot(clientId, metroId, [serviceDate]);
    if (snapshot.technicianDays.length === 0) throw new DispatchRefused(409, NO_TECHNICIANS);
    proposal = queued ? await awaitDailyProposal(clientId, { requestId, serviceDate, snapshot }, QUEUED_DAY_LIMIT_MS + proposalTimeoutMs(snapshot.policy))
      : await createDailyProposal(clientId, { requestId, serviceDate, snapshot });
    checkProposal(proposal, snapshot, serviceDate);
  } catch (error) {
    if (error instanceof DispatchRefused) throw error;
    return refusedFor(error);
  }
  if (record === undefined) return view(await storeProposal(prisma, clientId, serviceDate, snapshot, requestId, proposal, null), null);
  const [row, runId] = await prisma.$transaction(async tx => {
    const stored = await storeProposal(tx, clientId, serviceDate, snapshot, requestId, proposal, null);
    return [stored, await record(tx, stored.id)] as const;
  });
  return view(row, runId);
}

/**
 * Asks the scheduler how to cover an absence on one day, from a snapshot of that day that includes the absent
 * technician-day, and keeps the proposal for the time-off request. Refusals are DispatchRefused.
 */
export async function proposeApiRepair(clientId: string, snapshot: PublicSnapshot,
  absence: { technicianId: string; serviceDate: string; window: { start: string; end: string } }, timeOffRequestId: string): Promise<PortalApiDailyProposal> {
  const requestId = randomUUID();
  let proposal: DailyProposal;
  try {
    proposal = await createRepairProposal(clientId, { requestId, absence, snapshot });
    checkProposal(proposal, snapshot, absence.serviceDate);
  } catch (error) { return refusedFor(error); }
  return storeProposal(prisma, clientId, absence.serviceDate, snapshot, requestId, proposal, timeOffRequestId);
}

/** Keeps a checked proposal with the snapshot's technician-days and appointment placements, read in the snapshot's transaction. */
function storeProposal(db: Prisma.TransactionClient, clientId: string, serviceDate: string, snapshot: PublicSnapshot, requestId: string,
  proposal: DailyProposal, timeOffRequestId: string | null): Promise<PortalApiDailyProposal> {
  const technicianDays = snapshot.technicianDays.map(day => ({ technicianId: day.technicianId, serviceDate: day.serviceDate }));
  const baseline: Placement[] = snapshot.appointments.map(item => ({ appointmentId: item.id, technicianId: item.technicianId, sequence: item.sequence,
    plannedStart: new Date(item.plannedStart).toISOString() }));
  return db.portalApiDailyProposal.create({ data: { id: proposal.proposalId, clientId, metroId: snapshot.metroId, serviceDate: new Date(`${serviceDate}T00:00:00Z`),
    requestId, kind: timeOffRequestId === null ? "DAILY" : "REPAIR", timeOffRequestId, decision: proposal.decision, proposal, technicianDays, baseline } });
}

/** The client's latest daily proposals for a metro day, newest first. */
export async function apiProposalHistory(clientId: string, metroId: string, serviceDate: string): Promise<ApiProposalView[]> {
  const rows = await prisma.portalApiDailyProposal.findMany({ where: { clientId, metroId, kind: "DAILY", serviceDate: new Date(`${serviceDate}T00:00:00Z`) },
    orderBy: { createdAt: "desc" }, take: 20, include: withOvernight });
  return rows.map(dailyView);
}

/** One of the client's daily proposals; a repair proposal or another client's is not found. */
export async function loadDailyProposal(clientId: string, proposalId: string): Promise<DailyRow> {
  // A repair proposal is applied only by approving its time-off request.
  const row = await prisma.portalApiDailyProposal.findFirst({ where: { id: proposalId, clientId, kind: "DAILY" }, include: withOvernight });
  if (row === null) throw new DispatchRefused(404, "Proposal not found");
  return row;
}

/** The scheduler's side of applying a proposal: its receipt, checked against the proposal, or why it can never be applied. */
export type SchedulerCommit = { receipt: CommitReceipt; routed: TechnicianDayKey[] } | { refused: string };

/**
 * Commits an unapplied IMPROVED proposal at the scheduler with the current timestamps of every technician-day it
 * covers. Nothing is written to the portal's schedule. A failure that a retry can fix is a DispatchRefused.
 */
export async function commitAtScheduler(clientId: string, proposalRow: PortalApiDailyProposal): Promise<SchedulerCommit> {
  const proposalId = proposalRow.id;
  const { proposal, technicianDays } = storedProposalOf(proposalRow);
  if (proposal.decision !== "IMPROVED") return { refused: "Only an improved proposal can be applied." };
  // The commit's request ID is fixed before the first call, so a retry after a lost answer replays the same commit.
  await prisma.portalApiDailyProposal.updateMany({ where: { id: proposalId, commitRequestId: null }, data: { commitRequestId: randomUUID() } });
  const { commitRequestId } = await prisma.portalApiDailyProposal.findUniqueOrThrow({ where: { id: proposalId }, select: { commitRequestId: true } });
  if (commitRequestId === null) throw new Error(`Proposal ${proposalId} has no commit request ID after it was set`);
  const current = await currentLastModified(prisma, technicianDays);
  const versions = [];
  for (const day of technicianDays) {
    const lastModified = current.get(`${day.technicianId}|${day.serviceDate}`);
    if (lastModified === undefined) return { refused: CHANGED };
    versions.push({ ...day, lastModified });
  }
  let receipt: CommitReceipt;
  try {
    receipt = await commitDailyProposal(clientId, proposalId, { requestId: commitRequestId, technicianDays: versions });
  } catch (error) {
    if (error instanceof SchedulerApiError) {
      if (error.code === "STALE") return { refused: CHANGED };
      // The same commit request ID with different timestamps: the day changed after an earlier attempt.
      if (error.code === "INVALID_REQUEST") { console.warn("Commit refused as invalid", proposalId, error.message); return { refused: CHANGED }; }
      if (error.code === "NOT_COMMITTABLE" || error.code === "NOT_FOUND" || error.code === "INCOMPLETE_FACTS") return { refused: error.message };
    }
    return refusedFor(error);
  }
  return { receipt, routed: checkDailyReceipt(receipt, proposal, technicianDays).routed };
}

/** Records a proposal's receipt inside the transaction that writes it. */
export async function recordReceipt(tx: Prisma.TransactionClient, proposalId: string, receipt: CommitReceipt): Promise<void> {
  const recorded = await tx.portalApiDailyProposal.updateMany({ where: { id: proposalId, receiptId: null, commitRefusal: null, deniedAt: null },
    data: { receiptId: receipt.receiptId, committedAt: new Date() } });
  if (recorded.count !== 1) throw new StaleReceipt(`Proposal ${proposalId} was already applied, refused or denied`);
}

/** Records that a proposal can never be applied; true unless it was already applied, refused or denied. */
export async function markRefused(proposalId: string, message: string): Promise<boolean> {
  const marked = await prisma.portalApiDailyProposal.updateMany({ where: { id: proposalId, receiptId: null, commitRefusal: null, deniedAt: null },
    data: { commitRefusal: message } });
  return marked.count === 1;
}

/** Records that the proposal can no longer be applied, unless a concurrent commit already applied it or a dispatcher denied it. */
async function refuse(clientId: string, proposalId: string, message: string): Promise<ApiProposalView> {
  const marked = await markRefused(proposalId, message);
  const row = await loadDailyProposal(clientId, proposalId);
  if (row.receiptId !== null) return dailyView(row);
  if (row.deniedAt !== null) throw new DispatchRefused(409, DENIED);
  throw new DispatchRefused(409, marked ? message : row.commitRefusal ?? message);
}

/**
 * Applies an IMPROVED daily proposal: commits it with the current timestamps of every technician-day it covers, then
 * writes the receipt with a compare-and-set. A change to any of those days since the proposal refuses it for good,
 * and nothing is written. Applying a proposal that is already applied returns it unchanged.
 */
export async function commitApiProposal(clientId: string, proposalId: string): Promise<ApiProposalView> {
  const row = await loadDailyProposal(clientId, proposalId);
  if (row.receiptId !== null) return dailyView(row);
  if (row.commitRefusal !== null) throw new DispatchRefused(409, row.commitRefusal);
  if (row.deniedAt !== null) throw new DispatchRefused(409, DENIED);
  const committed = await commitAtScheduler(clientId, row);
  if ("refused" in committed) return refuse(clientId, proposalId, committed.refused);
  const { receipt, routed } = committed;
  try {
    await writeReceipt(clientId, { receipt, complete: routed }, { record: tx => recordReceipt(tx, proposalId, receipt) });
  } catch (error) {
    if (error instanceof StaleReceipt) return refuse(clientId, proposalId, CHANGED);
    throw error;
  }
  return dailyView(await loadDailyProposal(clientId, proposalId));
}

/**
 * Denies an improved daily proposal: it stays on the board as decided and can never be applied. Nothing is asked of the
 * scheduler, which keeps no schedule of its own. Denying a denied proposal returns it unchanged; one already applied or
 * refused, or one with nothing to apply, cannot be denied. A commit that lands first wins, and the denial is refused.
 */
export async function denyApiProposal(clientId: string, proposalId: string): Promise<ApiProposalView> {
  const row = await loadDailyProposal(clientId, proposalId);
  if (row.deniedAt !== null) return dailyView(row);
  if (row.receiptId !== null) throw new DispatchRefused(409, "This plan was already applied.");
  if (row.commitRefusal !== null) throw new DispatchRefused(409, row.commitRefusal);
  if (row.decision !== "IMPROVED") throw new DispatchRefused(409, "Only an improved plan can be denied.");
  await prisma.portalApiDailyProposal.updateMany({ where: { id: proposalId, clientId, kind: "DAILY", receiptId: null, commitRefusal: null, deniedAt: null },
    data: { deniedAt: new Date() } });
  const after = await loadDailyProposal(clientId, proposalId);
  if (after.deniedAt !== null) return dailyView(after);
  // A commit or a refusal landed between the read and the update.
  throw new DispatchRefused(409, after.receiptId !== null ? "This plan was already applied." : after.commitRefusal ?? CHANGED);
}
