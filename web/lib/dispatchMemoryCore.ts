import { rememberedDay } from "./scheduleMemoryCore";

/*
 * What the dispatch board remembers for this browser session, as the schedule does, so leaving it for another part of
 * the portal and coming back opens the same day with the same optimized plan in the same map view. Session cookies: a
 * new browser session opens tomorrow with no plan again.
 */

/** The cookie that keeps the board's last viewed day. */
export const DISPATCH_DAY_COOKIE = "wf_dispatch_day";

/** The cookie that keeps which plan the map showed: current, optimized or the two compared. */
export const DISPATCH_VIEW_COOKIE = "wf_dispatch_view";

/** The cookie that keeps the optimized plan left on the board, by proposal ID, so it is opened again on return. */
export const DISPATCH_PLAN_COOKIE = "wf_dispatch_plan";

/** The cookie that keeps the overnight plans column folded away; absent, the column is open. */
export const DISPATCH_DAYS_COOKIE = "wf_dispatch_days";
const FOLDED = "folded";

/** Whether the overnight plans column was left folded; anything but the folded value reads as open. */
export function rememberedDaysFolded(raw: string | undefined): boolean {
  return raw === FOLDED;
}

/** The `document.cookie` assignment that keeps the overnight plans column folded or open for this browser session. */
export function daysFoldedCookie(folded: boolean): string {
  return folded ? sessionCookie(DISPATCH_DAYS_COOKIE, FOLDED) : forgottenCookie(DISPATCH_DAYS_COOKIE);
}

export const DISPATCH_PLAN_VIEWS = ["current", "proposal", "compare"] as const;
export type DispatchPlanView = (typeof DISPATCH_PLAN_VIEWS)[number];

export { rememberedDay };

/** The remembered map view, or null when none is kept or the cookie holds something that is not one. */
export function rememberedPlanView(raw: string | undefined): DispatchPlanView | null {
  return DISPATCH_PLAN_VIEWS.find(view => view === raw) ?? null;
}

/** A proposal ID as cookies carry it: letters, digits and dashes, as the scheduler's UUIDs are. */
const PROPOSAL_ID = /^[A-Za-z0-9-]{1,100}$/;

/** The remembered plan's proposal ID, or null when none is kept or the cookie holds something that is not one. */
export function rememberedPlan(raw: string | undefined): string | null {
  return raw !== undefined && PROPOSAL_ID.test(raw) ? raw : null;
}

/** The `document.cookie` assignment that keeps a value for the whole portal, for this browser session. */
export function sessionCookie(name: string, value: string): string {
  if (!/^[A-Za-z0-9-]{1,100}$/.test(value)) throw new Error(`Not a value a dispatch cookie keeps: ${value}`);
  return `${name}=${value}; Path=/; SameSite=Lax`;
}

/** The `document.cookie` assignment that forgets a value. */
export function forgottenCookie(name: string): string {
  return `${name}=; Path=/; SameSite=Lax; Max-Age=0`;
}

/**
 * The plan to open on the board's day, newest first in `proposals`: the one the dispatcher left on the board while it
 * can still be committed, else an overnight improvement waiting for a dispatcher. Null when neither is there.
 * A plan made before a plan for the same day was committed is never opened: it was made against a schedule the commit
 * replaced, so the scheduler would refuse it, though it reads as open until someone tries.
 */
export function planToOpen<P extends { proposalId: string; decision: string; state: string; overnightRunId: string | null }>(
  proposals: readonly P[], remembered: string | null): { proposal: P; left: boolean } | null {
  const committed = proposals.findIndex(item => item.state === "COMMITTED");
  const current = committed === -1 ? proposals : proposals.slice(0, committed);
  const left = remembered === null ? undefined
    : current.find(item => item.proposalId === remembered && item.decision === "IMPROVED" && item.state === "OPEN");
  if (left !== undefined) return { proposal: left, left: true };
  const waiting = current.find(item => item.overnightRunId !== null && item.state === "OPEN");
  return waiting === undefined ? null : { proposal: waiting, left: false };
}
