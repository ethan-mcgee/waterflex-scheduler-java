import { policyEffectiveDate } from "./apiMasterDataCore";
import { lunchRuleOn, sameLunchRule, validateLunchVersions, type LunchRule, type LunchRuleVersion, type UnheldReason } from "./lunchBreak";
import type { RouteEvaluation } from "./schedulerApi";
import { nextTemplateEffectiveDate } from "./technicianAvailability";

/**
 * The pure rules for changing a client's dated lunch rule. A change normally starts the day after the client's booking
 * horizon cap, as a weekly availability change does, so no day a customer could already book moves under a rule it was
 * not planned with. An admin may start it sooner (today before the 6 a.m. freeze, otherwise tomorrow) only when no
 * booked technician-day that holds at its planned starts today would stop holding under the new rule.
 */

/** How a change is applied: from the day after the booking horizon, or as soon as the schedule allows. */
export type LunchRuleTiming = "SCHEDULED" | "NOW";

const stamp = (date: string) => new Date(`${date}T00:00:00Z`);
const dateOf = (version: LunchRuleVersion) => version.effectiveDate.toISOString().slice(0, 10);

/** The first date a scheduled change applies: the day after the furthest weekday a customer can already book. */
export function scheduledDate(capWeekdays: number, now: Date): string {
  return nextTemplateEffectiveDate(capWeekdays, now);
}

/** The first date an immediate change applies: today while today's routes are not frozen, otherwise tomorrow. */
export function immediateDate(today: string, todayFrozen: boolean): string {
  return policyEffectiveDate(today, todayFrozen, null);
}

/**
 * The version in effect today and the ones still to come, in date order: a change applied after today's freeze starts
 * tomorrow, and a scheduled one after the booking horizon, so a client can have both.
 */
export function currentAndUpcoming(versions: readonly LunchRuleVersion[], today: string): { current: LunchRuleVersion; upcoming: LunchRuleVersion[] } {
  const sorted = validateLunchVersions(versions);
  const current = sorted.filter(version => dateOf(version) <= today).at(-1);
  if (current === undefined) throw new Error(`The client's lunch rule is missing for ${today}`);
  return { current, upcoming: sorted.filter(version => dateOf(version) > today) };
}

/**
 * The versions after saving `rule` from `effectiveDate` on: every version starting before that date is kept, so a
 * change scheduled after the booking horizon never undoes one already applied sooner, and every version from that date
 * on is replaced. A rule the same as the one it would follow adds no version, so saving it cancels later changes instead.
 */
export function proposedVersions(versions: readonly LunchRuleVersion[], today: string, effectiveDate: string, rule: LunchRule): LunchRuleVersion[] {
  if (effectiveDate < today) throw new Error(`A lunch rule change cannot start on ${effectiveDate}, before today ${today}`);
  const kept = validateLunchVersions(versions).filter(version => dateOf(version) < effectiveDate);
  const before = lunchRuleOn(kept, effectiveDate);
  return sameLunchRule(before, rule) ? kept : validateLunchVersions([...kept, { effectiveDate: stamp(effectiveDate), rule }]);
}

/** The versions after cancelling the last change still to come; the rule it would have replaced applies again. */
export function cancelledVersions(versions: readonly LunchRuleVersion[], today: string): LunchRuleVersion[] {
  const { upcoming } = currentAndUpcoming(versions, today);
  const last = upcoming.at(-1);
  if (last === undefined) throw new Error("No lunch rule change is pending");
  return validateLunchVersions(versions).filter(version => version !== last);
}

/** The dates among `dates` whose rule the change moves, in order; only these can be affected. */
export function changedDates(current: readonly LunchRuleVersion[], proposed: readonly LunchRuleVersion[], dates: Iterable<string>): string[] {
  return [...new Set(dates)].sort().filter(date => !sameLunchRule(lunchRuleOn(current, date), lunchRuleOn(proposed, date)));
}

/** A booked technician-day that holds at its planned starts under the rule in effect and would not under the change. */
export interface AffectedDay { technicianId: string; serviceDate: string; reason: UnheldReason }

/**
 * The technician-days of one date the change breaks: routed (holding) at their planned starts under the rules in effect,
 * and listed as not holding under the change. A day that already does not hold never blocks a change, which may be the
 * one that repairs it. Both evaluations must have kept the planned starts; one timed again is a fault.
 */
export function affectedDays(serviceDate: string, current: RouteEvaluation, proposed: RouteEvaluation): AffectedDay[] {
  for (const [name, evaluation] of [["current", current], ["proposed", proposed]] as const) {
    if (evaluation.unheldTechnicianDays === undefined) throw new Error(`The ${name} evaluation of ${serviceDate} was timed again instead of at its planned starts`);
    for (const day of [...evaluation.routes, ...evaluation.unheldTechnicianDays])
      if (day.serviceDate !== serviceDate) throw new Error(`The ${name} evaluation of ${serviceDate} answered for ${day.serviceDate}`);
  }
  const holding = new Set(current.routes.map(route => route.technicianId));
  return (proposed.unheldTechnicianDays ?? []).filter(day => holding.has(day.technicianId))
    .map(day => ({ technicianId: day.technicianId, serviceDate, reason: day.reason }))
    .sort((a, b) => a.technicianId.localeCompare(b.technicianId));
}

/** The rule as a key, so a date and rule are evaluated once however many modes ask for them. */
export function ruleKey(rule: LunchRule): string {
  return [rule.enabled, rule.order, rule.durationMinutes, rule.earliestStartMinute, rule.latestEndMinute].join("|");
}
