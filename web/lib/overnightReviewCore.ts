/*
 * The overnight plans a dispatcher reviews on the Optimize page: each day an overnight run proposed in a metro, what
 * happened to its plan, and how the days are grouped and walked through. Pure rules; lib/overnightReview.ts reads them.
 */

import type { RunStatus } from "./contracts";
import type { ActiveRun } from "./overnightCore";
import { frozen } from "./apiTimeOffCore";
import { addCalendarDays, todayInTz } from "./date";

/**
 * The first day the column lists: the metro's today until its 6 a.m. cutoff, then tomorrow. A frozen day can no longer
 * be approved, as the scheduler refuses to change it, so it leaves the list.
 */
export function firstReviewDate(now: Date, zone: string): string {
  const today = todayInTz(zone, now);
  return frozen(today, now, zone) ? addCalendarDays(today, 1) : today;
}

/** A dispatcher's choice to fold or open the column, kept for the run it was made on. */
export interface DaysChoice { folded: boolean; runId: string }

/** The run a fold choice belongs to: the listed run, else the run still waiting or running; null when the column is not shown. */
export function columnRunId(review: OvernightReview | null, activeRun: ActiveRun | null): string | null {
  return review?.runId ?? activeRun?.runId ?? null;
}

/** Whether the column folds by itself: once no plan waits for a decision and no run is waiting or running. */
export function foldsByItself(review: OvernightReview | null, activeRun: ActiveRun | null): boolean {
  return activeRun === null && (review === null || toReview(review.days).length === 0);
}

/**
 * Whether the column is folded: as the dispatcher chose for this run, else by itself. A choice made on another run is
 * ignored, so the next night's plans open the column again.
 */
export function columnFolded(review: OvernightReview | null, activeRun: ActiveRun | null, choice: DaysChoice | null): boolean {
  const runId = columnRunId(review, activeRun);
  return choice !== null && choice.runId === runId ? choice.folded : foldsByItself(review, activeRun);
}

/**
 * Where a day of an overnight run stands for a dispatcher:
 * - WAITING: an improved plan that can be approved or denied.
 * - OUT_OF_DATE: an improved plan whose day changed after it was made, so approving it would be refused.
 * - APPROVED: the plan was applied. DENIED: a dispatcher denied it. REFUSED: applying it was refused for good.
 * - NO_BETTER_PLAN: the run found nothing better than the current plan.
 * - SKIPPED, FAILED: the run made no plan for the day; `message` says why.
 */
export type ReviewStatus = "WAITING" | "OUT_OF_DATE" | "APPROVED" | "DENIED" | "REFUSED" | "NO_BETTER_PLAN" | "SKIPPED" | "FAILED";

export interface ReviewDay {
  serviceDate: string;
  status: ReviewStatus;
  /** The run's plan for the day; null when the run made none (SKIPPED or FAILED). */
  proposalId: string | null;
  /** How many visits the plan moves; null when there is no plan. */
  changeCount: number | null;
  /** Why the run made no plan, or why applying it was refused; null otherwise. */
  message: string | null;
}

export interface OvernightReview {
  runId: string;
  status: RunStatus;
  /** When the run started, or null while it waits for the worker. */
  startedAt: string | null;
  finishedAt: string | null;
  /** The metro's days from today on, earliest first. */
  days: ReviewDay[];
}

/** What is known about one stored day of a run, as lib/overnightReview.ts reads it. */
export interface StoredDay {
  serviceDate: string;
  outcome: "PROPOSED" | "SKIPPED" | "FAILED";
  message: string | null;
  /** `changedSince`: whether a technician-day of the plan changed after it was made; null when it was not read, as for a decided plan. */
  proposal: { id: string; decision: string; applied: boolean; refusal: string | null; denied: boolean; changeCount: number; changedSince: boolean | null } | null;
}

/** Where a stored day stands. A proposed day must carry its plan, and a day the run did not propose must not. */
export function reviewDay(day: StoredDay): ReviewDay {
  const { serviceDate, outcome, message, proposal } = day;
  if ((outcome === "PROPOSED") !== (proposal !== null)) throw new Error(`Overnight day ${serviceDate} does not match its proposal`);
  if (proposal === null) return { serviceDate, status: outcome === "SKIPPED" ? "SKIPPED" : "FAILED", proposalId: null, changeCount: null, message };
  const decided: ReviewStatus | null = proposal.applied ? "APPROVED" : proposal.refusal !== null ? "REFUSED" : proposal.denied ? "DENIED"
    : proposal.decision !== "IMPROVED" ? "NO_BETTER_PLAN" : null;
  if (decided === null && proposal.changedSince === null) throw new Error(`Overnight plan ${proposal.id} is open but was not checked for changes since`);
  const status: ReviewStatus = decided ?? (proposal.changedSince === true ? "OUT_OF_DATE" : "WAITING");
  return { serviceDate, status, proposalId: proposal.id, changeCount: proposal.changeCount, message: status === "REFUSED" ? proposal.refusal : null };
}

/**
 * Whether a technician-day changed after the plan was made, from its last change as Postgres prints it (microseconds)
 * and the plan's creation time. A change in the same millisecond is not counted, so a plan is never called out of date
 * when it might not be; the commit still refuses one that is.
 */
export function changedAfter(lastModified: string, createdAt: Date): boolean {
  const changed = Date.parse(`${lastModified.slice(0, 23)}Z`);
  if (Number.isNaN(changed)) throw new Error(`Not a last modified time: ${lastModified}`);
  return changed > createdAt.getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
/** The Monday of a date's week, as a day number. 1970-01-01 was a Thursday. */
const mondayOf = (date: string) => { const day = dayNumber(date); return day - ((day + 3) % 7); };
const isoOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** One week of days as the column lists them: "This Week", "Next Week", then "Week of Dec 28" by its Monday. */
export interface WeekGroup<T> { label: string; days: T[] }

export function weekGroups<T extends { serviceDate: string }>(days: readonly T[], today: string): Array<WeekGroup<T>> {
  const thisWeek = mondayOf(today);
  const groups = new Map<number, T[]>();
  for (const day of [...days].sort((a, b) => a.serviceDate.localeCompare(b.serviceDate))) {
    const week = mondayOf(day.serviceDate);
    groups.set(week, [...(groups.get(week) ?? []), day]);
  }
  return [...groups].map(([week, list]) => ({ days: list,
    label: week === thisWeek ? "This Week" : week === thisWeek + 7 ? "Next Week" : week < thisWeek ? "Earlier"
      : `Week of ${new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${isoOf(week)}T00:00:00Z`))}` }));
}

/** The days still to decide: an improved plan that can be approved or denied. */
export function toReview(days: readonly ReviewDay[]): ReviewDay[] {
  return days.filter(day => day.status === "WAITING");
}

/**
 * What the frame compares to tell that the overnight plans it shows changed: each metro's listed run (its status and
 * start), each listed day's plan and where it stands, and the client's queued or running run with whether a worker is
 * running. It changes when a run starts or ends, a day is added, a plan is decided, replaced or goes out of date, and
 * when a day leaves the list at its cutoff. lib/overnightReview.ts hashes it.
 */
export function reviewStamp(metros: ReadonlyArray<{ metroId: string; review: OvernightReview | null }>, active: ActiveRun | null): string {
  const metroParts = [...metros].sort((a, b) => a.metroId.localeCompare(b.metroId)).map(({ metroId, review }) => review === null ? `${metroId}:-`
    : [metroId, review.runId, review.status, review.startedAt ?? "-", ...review.days.map(day => `${day.serviceDate}=${day.status}/${day.proposalId ?? "-"}`)].join(":"));
  const activePart = active === null ? "idle" : `${active.runId}:${active.status}:${active.startedAt ?? "-"}:${active.workerSilent ? "silent" : "worker"}`;
  return [...metroParts, activePart].join("|");
}

/** How a count of plans still to decide reads beside the Optimize link: "1 overnight plan to review". There is no wording for none. */
export function toReviewLabel(count: number): string {
  if (!Number.isInteger(count) || count < 1) throw new Error(`Not a count of plans to review: ${count}`);
  return `${count} overnight plan${count === 1 ? "" : "s"} to review`;
}

/** The next day to review after `current`, in date order and coming round to the start; null when no other day waits. */
export function nextToReview(days: readonly ReviewDay[], current: string): ReviewDay | null {
  const waiting = toReview(days).filter(day => day.serviceDate !== current).sort((a, b) => a.serviceDate.localeCompare(b.serviceDate));
  return waiting.find(day => day.serviceDate > current) ?? waiting[0] ?? null;
}

/** `current`'s place among the days to review, counted from 1; null when it is not waiting. */
export function reviewPosition(days: readonly ReviewDay[], current: string): { index: number; of: number } | null {
  const waiting = toReview(days).sort((a, b) => a.serviceDate.localeCompare(b.serviceDate));
  const index = waiting.findIndex(day => day.serviceDate === current);
  return index === -1 ? null : { index: index + 1, of: waiting.length };
}
