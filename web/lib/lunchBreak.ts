import { z } from "zod";
import { localMinute } from "./zonedTime";

/**
 * A client's unpaid lunch break rule (spec 1.13.0) and the one place that decides whether a technician-day gets it.
 * The scheduler refuses a lunch that does not fit (a 400), so the portal never sends one: a day gets lunch only when the
 * client has it on, the shift contains the whole window, no approved absence overlaps the window, and the window still
 * holds the lunch on that date (a clock change inside the window can shorten it). The scheduler picks each technician's
 * own lunch time inside the window.
 */
/**
 * Which comes first when a lunch is taken at a customer (spec 1.13.0 `LunchBreak.order`): finish the job, eat there,
 * then drive on; or drive to the next customer and eat before its job. Either way a lunch may also be taken off the
 * clock, at the start point before the first drive out or at the end point after the last drive back.
 */
export const LUNCH_ORDERS = ["LUNCH_THEN_DRIVE", "DRIVE_THEN_LUNCH"] as const;
export const lunchOrder = z.enum(LUNCH_ORDERS);
export type LunchOrder = z.infer<typeof lunchOrder>;

export interface LunchRule {
  enabled: boolean;
  order: LunchOrder;
  durationMinutes: number;
  /** Wall-clock minutes after local midnight, as shifts are stored. */
  earliestStartMinute: number;
  latestEndMinute: number;
}

/** The scheduler's `TechnicianDay.lunch`. */
export interface PublicLunch { earliestStart: string; latestEnd: string; durationMinutes: number; order: LunchOrder }

/** The portal's bounds on a lunch rule; the scheduler accepts 1 to 240 minutes. */
export const MIN_LUNCH_MINUTES = 15;
export const MAX_LUNCH_MINUTES = 180;

/** A rule that cannot be sent is an error, never a day without lunch. */
export function checkLunchRule(rule: LunchRule): void {
  lunchOrder.parse(rule.order);
  const minute = (value: number) => Number.isInteger(value) && value >= 0 && value <= 1440;
  if (!Number.isInteger(rule.durationMinutes) || rule.durationMinutes < MIN_LUNCH_MINUTES || rule.durationMinutes > MAX_LUNCH_MINUTES)
    throw new Error(`Invalid lunch duration ${rule.durationMinutes}`);
  if (!minute(rule.earliestStartMinute) || !minute(rule.latestEndMinute) || rule.earliestStartMinute + rule.durationMinutes > rule.latestEndMinute)
    throw new Error(`Invalid lunch window ${rule.earliestStartMinute} to ${rule.latestEndMinute}`);
}

/**
 * The lunch a technician works with on a date, or null when the day has none: the rule is off, the shift does not
 * contain the window, an absence overlaps it (touching does not), or a clock change leaves the window too short.
 * `shift` and `absences` are stored wall-clock minutes on `date`, resolved in `timeZone` as the snapshot resolves them.
 */
export function lunchFor(rule: LunchRule, date: string, shift: { startMin: number; endMin: number },
  absences: ReadonlyArray<{ startMin: number; endMin: number }>, timeZone: string): PublicLunch | null {
  checkLunchRule(rule);
  if (!rule.enabled) return null;
  const at = (minute: number, end: boolean) => localMinute(date, minute, end, timeZone).getTime();
  const earliest = at(rule.earliestStartMinute, false), latest = at(rule.latestEndMinute, true);
  if (latest - earliest < rule.durationMinutes * 60_000) return null;
  if (at(shift.startMin, false) > earliest || at(shift.endMin, true) < latest) return null;
  if (absences.some(absence => at(absence.startMin, false) < latest && earliest < at(absence.endMin, true))) return null;
  return { earliestStart: new Date(earliest).toISOString(), latestEnd: new Date(latest).toISOString(), durationMinutes: rule.durationMinutes,
    order: rule.order };
}

/** A day's lunch in local minutes, for planning views that work in wall-clock minutes. */
export interface LunchNeed { window: { start: number; end: number }; duration: number }

/**
 * The same skip rule in wall-clock minutes, for planning views (recurring demand) that estimate free time without the
 * scheduler. The snapshot uses `lunchFor`, which resolves instants and is what the scheduler enforces.
 */
export function lunchNeed(rule: LunchRule, shift: { startMin: number; endMin: number } | null,
  absences: ReadonlyArray<{ startMin: number; endMin: number }>): LunchNeed | null {
  checkLunchRule(rule);
  if (!rule.enabled || shift === null) return null;
  const start = rule.earliestStartMinute, end = rule.latestEndMinute;
  if (shift.startMin > start || shift.endMin < end) return null;
  if (absences.some(absence => absence.startMin < end && start < absence.endMin)) return null;
  return { window: { start, end }, duration: rule.durationMinutes };
}
