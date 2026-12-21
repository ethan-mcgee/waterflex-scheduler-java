import { z } from "zod";
import type { RunStatus } from "./contracts";
import { addCalendarDays, todayInTz } from "./date";
import { localMinute } from "./zonedTime";

/**
 * The pure rules of the portal's overnight optimization, safe for the browser: a client's run times, when a scheduled
 * run is due, and which days a run proposes. Run times are wall-clock minutes of the client's own time zone, the same
 * zone as its shift minutes (lib/clientTimeZone.ts).
 */

export const MAX_RUN_TIMES = 8;

export { RUN_STATUSES, type RunStatus } from "./contracts";

/** Whether a run still holds the client's one queued or running place, so it can be cancelled and blocks "Run Now". */
export function runActive(status: RunStatus): boolean {
  return status === "QUEUED" || status === "RUNNING";
}

/** A client's queued or running run, as the Optimize page shows it; `startedAt` is null while it waits for a worker. */
export interface ActiveRun {
  runId: string;
  status: "QUEUED" | "RUNNING";
  startedAt: string | null;
  /** Whether no overnight worker is running, so a queued run would never start. */
  workerSilent: boolean;
}

/** How often a worker reports that it is alive, whatever it is doing. */
export const WORKER_BEAT_MS = 30_000;
/** A worker unheard for this long (four missed beats) is taken to be gone. */
export const WORKER_SILENT_AFTER_MS = 2 * 60_000;

/** Whether no overnight worker is known to be running at `now`: none ever reported (`seenAt` null), or the last went silent. */
export function workerSilent(seenAt: Date | null, now: Date): boolean {
  return seenAt === null || now.getTime() - seenAt.getTime() > WORKER_SILENT_AFTER_MS;
}
/**
 * A running run whose worker has not reported for this long is abandoned. The worker reports after every metro day, and
 * one day's proposal waits at most the client's longest search (240 seconds) plus its reserve and network allowance, so
 * this must stay above schedulerApi.proposalTimeoutMs for the longest search.
 */
/** How many times an overnight day is asked again after the scheduler answered 429 BUSY. */
export const BUSY_RETRIES = 5;

/** The longest wait between those attempts, whatever Retry-After says; well inside the run's abandon time. */
export const MAX_BUSY_WAIT_MS = 5 * 60_000;

/**
 * How long to wait before asking for a day again after the `attempt`-th 429 (1 for the first), or null to give up and
 * record the day as failed: the scheduler's Retry-After when it sent one, else a doubling backoff from 5 seconds, both
 * capped at {@link MAX_BUSY_WAIT_MS}.
 */
export function busyRetryDelayMs(attempt: number, retryAfterMs: number | null): number | null {
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error(`Invalid busy attempt ${attempt}`);
  if (attempt > BUSY_RETRIES) return null;
  const wait = retryAfterMs ?? 5000 * 2 ** (attempt - 1);
  return Math.min(Math.max(wait, 1000), MAX_BUSY_WAIT_MS);
}

export const ABANDON_AFTER_MINUTES = 10;

/** A scheduled run still starts this long after its time, for a worker that was briefly down; later it is skipped. */
export const SCHEDULE_GRACE_MS = 60 * 60_000;
/** Weekdays a run covers, as the scheduler's own overnight batch does. */
export const OVERNIGHT_WEEKDAYS = 10;

const clock = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

/** "HH:MM" as minutes after local midnight. */
export function minuteOf(time: string): number {
  const match = clock.exec(time);
  if (match === null) throw new Error(`Invalid run time ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export function timeOf(minute: number): string {
  if (!Number.isInteger(minute) || minute < 0 || minute > 1439) throw new Error(`Invalid run minute ${minute}`);
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** The run times a client saves: none means manual runs only. */
export const runTimes = z.object({
  times: z.array(z.string().regex(clock, "Use a 24-hour time such as 02:00")).max(MAX_RUN_TIMES)
    .refine(times => new Set(times).size === times.length, "Each run time can be listed once"),
}).strict();

/**
 * The latest scheduled run time at or before `now` that is no more than the grace period old, or null. Times are
 * local; in a repeated hour a time runs once, at its first occurrence, and in a skipped hour it moves forward.
 */
export function dueSlot(minutes: readonly number[], now: Date, zone: string, graceMs = SCHEDULE_GRACE_MS): Date | null {
  const today = todayInTz(zone, now);
  let due: Date | null = null;
  for (const date of [addCalendarDays(today, -1), today])
    for (const minute of minutes) {
      const slot = localMinute(date, minute, false, zone);
      const age = now.getTime() - slot.getTime();
      if (age >= 0 && age <= graceMs && (due === null || slot > due)) due = slot;
    }
  return due;
}

function weekday(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day >= 1 && day <= 5;
}

/**
 * The days of an overnight run's horizon: from tomorrow until ten weekdays are covered, or through `through` when the
 * client's horizon follows its schedule. Weekend days in between are included. The day the run is on is never one of
 * them: it freezes at 6 a.m., before a dispatcher is in to review a plan for it, so a plan made for it overnight would
 * never be seen (the owner's rule, 2026-12-21). Of these days a run proposes those with a visit booked.
 */
export function overnightDates(now: Date, zone: string, through?: string): string[] {
  const dates: string[] = [];
  let date = addCalendarDays(todayInTz(zone, now), 1);
  let weekdays = 0;
  while (through === undefined ? weekdays < OVERNIGHT_WEEKDAYS : date <= through) {
    dates.push(date);
    if (weekday(date)) weekdays++;
    date = addCalendarDays(date, 1);
  }
  return dates;
}

/**
 * The last day a dynamic-horizon run proposes: the horizon's end, or the last booked day when that is later, so days
 * booked before the horizon shrank (after cancellations) are still optimized.
 */
export function overnightEnd(horizonEnd: string, lastBookedDate: string | null): string {
  return lastBookedDate !== null && lastBookedDate > horizonEnd ? lastBookedDate : horizonEnd;
}
