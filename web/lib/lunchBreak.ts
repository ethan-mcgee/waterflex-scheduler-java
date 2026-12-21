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

/**
 * Why a technician-day kept at its planned starts does not hold (spec 1.13.0 `UnheldTechnicianDay.reason`): no place its
 * lunch order allows holds the lunch, a planned start cannot be kept, or the technician lacks a qualification.
 */
export const UNHELD_REASONS = ["NO_ROOM_FOR_LUNCH", "PLANNED_STARTS_NOT_KEPT", "NOT_QUALIFIED"] as const;
export type UnheldReason = typeof UNHELD_REASONS[number];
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

/** A new client's first rule: lunch off, with the owner's example of one hour between 10:30 and 13:30 ready to turn on. */
export const INITIAL_LUNCH_RULE: LunchRule = { enabled: false, order: "LUNCH_THEN_DRIVE", durationMinutes: 60, earliestStartMinute: 630,
  latestEndMinute: 810 };

/** The date every client's first lunch rule version applies from, so every date has one rule. */
export const FIRST_LUNCH_RULE_DATE = new Date("1900-01-01T00:00:00Z");

/**
 * One dated version of a client's lunch rule: it applies from `effectiveDate` (midnight UTC of the date, as weekly
 * availability versions are stored) until the next version.
 */
export interface LunchRuleVersion { effectiveDate: Date; rule: LunchRule }

/** A version as stored, with its order as text under a CHECK constraint. */
export interface StoredLunchRuleVersion {
  effectiveDate: Date; enabled: boolean; durationMinutes: number; earliestStartMinute: number; latestEndMinute: number; order: string;
}

/** The columns a stored version is read from. */
export const lunchRuleColumns = { effectiveDate: true, enabled: true, durationMinutes: true, earliestStartMinute: true,
  latestEndMinute: true, order: true } as const;

/** A stored version, checked: an order or bound outside the rule fails instead of being sent or skipped. */
export function storedLunchVersion(stored: StoredLunchRuleVersion): LunchRuleVersion {
  const rule = { enabled: stored.enabled, order: lunchOrder.parse(stored.order), durationMinutes: stored.durationMinutes,
    earliestStartMinute: stored.earliestStartMinute, latestEndMinute: stored.latestEndMinute };
  checkLunchRule(rule);
  return { effectiveDate: stored.effectiveDate, rule };
}

/** The stored columns for `rule`. */
export function lunchRuleValues(rule: LunchRule) {
  checkLunchRule(rule);
  return { enabled: rule.enabled, durationMinutes: rule.durationMinutes, earliestStartMinute: rule.earliestStartMinute,
    latestEndMinute: rule.latestEndMinute, order: rule.order };
}

/**
 * The versions checked and sorted by date. A client without versions, two on one date, a date that is not a midnight,
 * or a rule outside the bounds is an error, never a day without lunch.
 */
export function validateLunchVersions(versions: readonly LunchRuleVersion[]): LunchRuleVersion[] {
  if (versions.length === 0) throw new Error("The client's lunch rule is missing");
  const sorted = [...versions].sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime());
  sorted.forEach((version, index) => {
    if (Number.isNaN(version.effectiveDate.getTime()) || version.effectiveDate.getTime() % 86_400_000 !== 0)
      throw new Error(`Invalid lunch rule date ${String(version.effectiveDate)}`);
    if (index > 0 && sorted[index - 1]?.effectiveDate.getTime() === version.effectiveDate.getTime())
      throw new Error(`Two lunch rules start on ${version.effectiveDate.toISOString().slice(0, 10)}`);
    checkLunchRule(version.rule);
  });
  return sorted;
}

/** The version in effect on `date` (YYYY-MM-DD): the latest one starting on or before it. */
export function lunchVersionOn(versions: readonly LunchRuleVersion[], date: string): LunchRuleVersion {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid date ${date}`);
  const version = validateLunchVersions(versions).filter(each => each.effectiveDate.toISOString().slice(0, 10) <= date).at(-1);
  if (version === undefined) throw new Error(`The client's lunch rule is missing for ${date}`);
  return version;
}

/** The rule in effect on `date` (YYYY-MM-DD). */
export function lunchRuleOn(versions: readonly LunchRuleVersion[], date: string): LunchRule {
  return lunchVersionOn(versions, date).rule;
}

/** Two rules are the same when every field is. */
export function sameLunchRule(a: LunchRule, b: LunchRule): boolean {
  return a.enabled === b.enabled && a.order === b.order && a.durationMinutes === b.durationMinutes
    && a.earliestStartMinute === b.earliestStartMinute && a.latestEndMinute === b.latestEndMinute;
}

/** A lunch rule as the settings page sends it: every field required, the window at least as long as the lunch. */
export const lunchRuleInput = z.object({
  enabled: z.boolean(),
  order: lunchOrder,
  durationMinutes: z.int().min(MIN_LUNCH_MINUTES).max(MAX_LUNCH_MINUTES),
  earliestStartMinute: z.int().min(0).max(1440),
  latestEndMinute: z.int().min(0).max(1440),
}).strict().refine(rule => rule.earliestStartMinute + rule.durationMinutes <= rule.latestEndMinute,
  { message: "The lunch window must be at least as long as the lunch", path: ["latestEndMinute"] });

const ruleView = z.object({ effectiveDate: z.iso.date(), rule: lunchRuleInput }).strict();
/** A dated rule as the settings page was shown it, sent back with a save so a rule changed elsewhere is not overwritten. */
export const lunchRuleVersionInput = ruleView;
/** GET /api/clients/lunch-rule: the rule in effect today, the changes still to come, and where an immediate change starts. */
export const lunchRuleStateResponse = z.object({ today: z.iso.date(), current: ruleView, upcoming: z.array(ruleView),
  immediateDate: z.iso.date() }).strict()
  .refine(state => state.current.effectiveDate <= state.today
    && state.upcoming.every((version, index) => version.effectiveDate > (state.upcoming[index - 1]?.effectiveDate ?? state.today)),
    "The current rule has started, and the changes to come have not, in date order");
export type LunchRuleStateResponse = z.infer<typeof lunchRuleStateResponse>;
const affectedDay = z.object({ technicianId: z.string().min(1), technicianName: z.string(), serviceDate: z.iso.date(),
  reason: z.enum(UNHELD_REASONS) }).strict();
export type AffectedLunchDay = z.infer<typeof affectedDay>;
/**
 * POST /api/clients/lunch-rule/check: the booked technician-days a change would break applied now, and the soonest date
 * it breaks none, which is the immediate date exactly when nothing is affected and otherwise after the last affected day.
 */
export const lunchRuleCheckResponse = z.object({
  now: z.object({ date: z.iso.date(), affected: z.array(affectedDay) }).strict(),
  soonest: z.object({ date: z.iso.date() }).strict(),
  unchanged: z.boolean(),
}).strict()
  .refine(check => check.now.affected.length === 0 ? check.soonest.date === check.now.date
    : check.now.affected.every(day => day.serviceDate < check.soonest.date),
  "The soonest date is the immediate date when nothing breaks, otherwise after every affected day");
export type LunchRuleCheckResponse = z.infer<typeof lunchRuleCheckResponse>;
/** A refused save: the booked technician-days the change would break. */
export const lunchRuleRefusal = z.object({ error: z.string().min(1), affected: z.array(affectedDay) }).strict();

/** What an unheld reason means, in the page's words. */
export const UNHELD_REASON_TEXT: Record<UnheldReason, string> = {
  NO_ROOM_FOR_LUNCH: "No Room for Lunch",
  PLANNED_STARTS_NOT_KEPT: "Appointments No Longer Fit as Planned",
  NOT_QUALIFIED: "Not Qualified for an Appointment",
};
