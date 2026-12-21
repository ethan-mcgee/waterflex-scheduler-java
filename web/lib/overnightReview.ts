import { createHash } from "node:crypto";
import { prisma } from "./prisma";
import { storedProposalOf } from "./apiDispatch";
import { proposalChanges } from "./apiDispatchCore";
import { currentLastModified } from "./apiReceipt";
import type { TechnicianDayKey } from "./apiBookingCore";
import { changedAfter, firstReviewDate, reviewDay, reviewStamp, toReview, type OvernightReview, type StoredDay } from "./overnightReviewCore";
import { clientMetros } from "./workOrdersDay";
import { RUN_STATUSES } from "./overnightCore";
import { activeRun } from "./overnight";

const OUTCOMES = ["PROPOSED", "SKIPPED", "FAILED"] as const;

function member<T extends string>(values: readonly T[], value: string, what: string): T {
  const found = values.find(item => item === value);
  if (found === undefined) throw new Error(`Stored overnight ${what} ${value} is not known`);
  return found;
}

/**
 * The client's latest overnight run that covered the metro, with each of its days there that is not yet frozen at `now`
 * (today until 6 a.m. in the metro's `zone`, then tomorrow on): what the run proposed and where each plan stands now.
 * Null when no run has covered the metro, or none of its days are still ahead.
 * A waiting plan whose day changed after it was made is read as out of date, as the scheduler would refuse it.
 */
export async function overnightReview(clientId: string, metroId: string, zone: string, now: Date): Promise<OvernightReview | null> {
  const first = firstReviewDate(now, zone);
  const run = await prisma.portalOvernightRun.findFirst({ where: { clientId, days: { some: { metroId } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: { days: { where: { metroId, serviceDate: { gte: new Date(`${first}T00:00:00Z`) } }, orderBy: { serviceDate: "asc" }, include: { proposal: true } } } });
  if (run === null || run.days.length === 0) return null;

  const plans = run.days.flatMap(day => day.proposal === null ? [] : [{ row: day.proposal, stored: storedProposalOf(day.proposal) }]);
  // Only a plan that could still be approved needs its days' last changes, read in one query.
  const open = plans.filter(({ row }) => row.decision === "IMPROVED" && row.receiptId === null && row.commitRefusal === null && row.deniedAt === null);
  const keys: TechnicianDayKey[] = open.flatMap(({ stored }) => stored.technicianDays);
  const lastModified = keys.length === 0 ? new Map<string, string>() : await currentLastModified(prisma, keys);
  const changedSince = new Map(open.map(({ row, stored }) => [row.id, stored.technicianDays.some(day => {
    const last = lastModified.get(`${day.technicianId}|${day.serviceDate}`);
    // A technician-day that is gone (the technician was removed) has certainly changed.
    return last === undefined || changedAfter(last, row.createdAt);
  })]));
  const byId = new Map(plans.map(plan => [plan.row.id, plan]));

  const days = run.days.map(day => {
    const plan = day.proposalId === null ? undefined : byId.get(day.proposalId);
    if (day.proposalId !== null && plan === undefined) throw new Error(`Overnight day ${day.runId} ${day.metroId} lost its proposal ${day.proposalId}`);
    const stored: StoredDay = { serviceDate: day.serviceDate.toISOString().slice(0, 10), outcome: member(OUTCOMES, day.outcome, "day outcome"), message: day.message,
      proposal: plan === undefined ? null : { id: plan.row.id, decision: plan.row.decision, applied: plan.row.receiptId !== null, refusal: plan.row.commitRefusal,
        denied: plan.row.deniedAt !== null, changeCount: proposalChanges(plan.stored.baseline, plan.stored.proposal).length,
        changedSince: changedSince.get(plan.row.id) ?? null } };
    return reviewDay(stored);
  });
  return { runId: run.id, status: member(RUN_STATUSES, run.status, "status"), startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null, days };
}

/**
 * The client's overnight plans at a glance, for the portal's frame:
 * - `toReview`: how many plans wait for a decision over every metro it has a depot in, the count beside the Optimize
 *   link; zero when no run has days ahead or every plan is decided. Each metro is read as the Optimize page reads it,
 *   so the two agree on what waits.
 * - `version`: changes whenever what the frame or the Optimize page's overnight column shows changes, so an open page
 *   can tell it must reload.
 */
export interface OvernightGlance { toReview: number | null; version: string }

/** The version given when stored plans cannot be read; reading them again later gives a real one, and the page reloads. */
export const UNREAD_VERSION = "unread";

export async function overnightGlance(clientId: string, now: Date): Promise<OvernightGlance> {
  const metros = [];
  let count = 0;
  for (const metro of await clientMetros(clientId)) {
    const review = await overnightReview(clientId, metro.id, metro.timezone, now);
    if (review !== null) count += toReview(review.days).length;
    metros.push({ metroId: metro.id, review });
  }
  const stamp = reviewStamp(metros, await activeRun(clientId));
  return { toReview: count, version: createHash("sha256").update(stamp).digest("hex").slice(0, 32) };
}

/**
 * The glance, or `toReview` null and the unread version when stored plans fail their checks. A damaged plan stops the
 * Optimize page, which says why; it must not stop every other page, so the frame marks the Optimize link instead.
 */
export async function overnightGlanceOrUnread(clientId: string, now: Date): Promise<OvernightGlance> {
  try {
    return await overnightGlance(clientId, now);
  } catch (error) {
    console.error("Overnight plans to review unavailable", clientId, error);
    return { toReview: null, version: UNREAD_VERSION };
  }
}
