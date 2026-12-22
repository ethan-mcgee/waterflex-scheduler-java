/**
 * A customer's recurring plan and the templates it can be made from: how often it repeats, when it ends, the visits
 * ahead, and which of a template's fields were changed for one customer. Pure rules, unit tested; the database side is
 * in recurringTemplates.ts and recurringSeries.ts.
 */

import { nextDue, type Recurrence, type RecurrenceUnit } from "./recurringDemandCore";

export const MAX_INTERVAL: Readonly<Record<RecurrenceUnit, number>> = { WEEK: 52, MONTH: 24 };
export const REPEATS: readonly { value: RecurrenceUnit; label: string }[] = [{ value: "WEEK", label: "Weekly" }, { value: "MONTH", label: "Monthly" }];
export const PREFERRED_TIMES = { MORNING: "Morning", AFTERNOON: "Afternoon" } as const;
export type PreferredTime = keyof typeof PREFERRED_TIMES;
/** The most visits an end can be set after. */
export const MAX_VISITS = 200;

const UNIT_NAMES: Readonly<Record<RecurrenceUnit, string>> = { WEEK: "week", MONTH: "month" };
/** "6 months", or "1 week". */
export const intervalText = (unit: RecurrenceUnit, count: number): string => `${count} ${UNIT_NAMES[unit]}${count === 1 ? "" : "s"}`;
/** "Every 6 months", or "Every month". */
export const repeatText = (unit: RecurrenceUnit, count: number): string => `Every ${count === 1 ? UNIT_NAMES[unit] : intervalText(unit, count)}`;

/** What a visit of a plan is, shared by a template and a customer's own series. */
export interface VisitDetails {
  /** Null only for an imported series that has none. */
  workOrderType: string | null;
  /** One to three, the first being what the series is known by. */
  reasonCodes: string[];
  /** The time allotted; null follows the codes' suggestion. */
  durationMin: number | null;
  customerRequest: string | null;
  callFirst: boolean;
  showBalance: boolean;
  intervalUnit: RecurrenceUnit;
  intervalCount: number;
}

/** The template's fields a customer's series can have its own value for. The interval is one field: half of it means nothing. */
export const TEMPLATE_FIELDS = ["workOrderType", "reasonCodes", "durationMin", "customerRequest", "callFirst", "showBalance", "interval"] as const;
export type TemplateField = (typeof TEMPLATE_FIELDS)[number];
export const TEMPLATE_FIELD_NAMES: Readonly<Record<TemplateField, string>> = { workOrderType: "work order type", reasonCodes: "reason codes", durationMin: "time allotted",
  customerRequest: "customer request", callFirst: "call first", showBalance: "balance on the ticket", interval: "how often it repeats" };

/** Everything a visit is, as one text, to tell whether any of it changed. */
export const visitText = (details: VisitDetails): string => JSON.stringify([...TEMPLATE_FIELDS.map(field => valueOf(details, field))]);
const valueOf = (details: VisitDetails, field: TemplateField): string => JSON.stringify(field === "interval" ? [details.intervalUnit, details.intervalCount] : details[field]);

/** The fields a customer's series has its own value for, so that a later change to the template leaves them alone. */
export const ownFields = (template: VisitDetails, series: VisitDetails): TemplateField[] => TEMPLATE_FIELDS.filter(field => valueOf(template, field) !== valueOf(series, field));

/** When a plan stops: on a date, after a number of visits, or never when all are null. */
export interface PlanEnd { endDate: string | null; endAfterVisits: number | null; visitsDone: number | null }
export const NEVER: PlanEnd = { endDate: null, endAfterVisits: null, visitsDone: null };

/** Whether a plan is over: the visit due next falls after its last date, or its visits are all done. */
export function planEnded(due: string, end: PlanEnd): boolean {
  if (end.endDate !== null && due > end.endDate) return true;
  if (end.endAfterVisits === null) return false;
  if (end.visitsDone === null) throw new Error("A plan that ends after a number of visits must count them");
  return end.visitsDone >= end.endAfterVisits;
}

/** The end once one more visit is done. */
export const afterVisit = (end: PlanEnd): PlanEnd => end.visitsDone === null ? end : { ...end, visitsDone: end.visitsDone + 1 };

/**
 * The visits ahead, each due one interval after the one before as if every visit were done on its day, and whether more
 * follow. A visit done early or late moves the ones after it, so only the first date is sure.
 */
export function visitPlan(series: Recurrence, end: PlanEnd, most: number): { dates: string[]; more: boolean } {
  const dates: string[] = [];
  let due = nextDue(series), left = end;
  while (!planEnded(due, left)) {
    if (dates.length === most) return { dates, more: true };
    dates.push(due);
    due = nextDue({ ...series, lastVisitDate: due });
    left = afterVisit(left);
  }
  return { dates, more: false };
}
