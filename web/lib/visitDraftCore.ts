import { codeMinutes, MAX_DURATION_MIN, MIN_DURATION_MIN, suggestedMinutes, type ReasonCodeTime } from "./reasonCodesCore";
import type { RecurrenceUnit } from "./recurrenceCore";
import type { VisitDetails } from "./recurringPlanCore";

/**
 * A recurring visit's details as the template window and a customer's recurring window hold them while they are typed,
 * and what they send. Pure rules, unit tested.
 */

export interface VisitDraft {
  workOrderType: string;
  /** The reason codes in order; "" is a place not chosen yet. */
  reasonCodes: string[];
  /** The time allotted as typed, or null to follow the codes' suggestion. */
  allotted: string | null;
  customerRequest: string;
  callFirst: boolean;
  showBalance: boolean;
  intervalUnit: RecurrenceUnit;
  /** How many weeks or months; "" until one is chosen. */
  interval: string;
}

export const NEW_VISIT: VisitDraft = { workOrderType: "", reasonCodes: [""], allotted: null, customerRequest: "", callFirst: false, showBalance: false, intervalUnit: "MONTH", interval: "" };

export const visitDraftOf = (details: VisitDetails): VisitDraft => ({ workOrderType: details.workOrderType ?? "", reasonCodes: [...details.reasonCodes], allotted: details.durationMin === null ? null : String(details.durationMin),
  customerRequest: details.customerRequest ?? "", callFirst: details.callFirst, showBalance: details.showBalance, intervalUnit: details.intervalUnit, interval: String(details.intervalCount) });

/** The chosen codes' minutes; null while none is chosen, when one gives no usable time, or when they make a visit no day can hold. */
export function suggestedTime(draft: Pick<VisitDraft, "reasonCodes">, codes: readonly (ReasonCodeTime & { code: string })[]): number | null {
  const chosen = draft.reasonCodes.flatMap(code => codes.find(item => item.code === code) ?? []);
  const planned = suggestedMinutes(chosen);
  return planned === null || planned > MAX_DURATION_MIN ? null : codeMinutes(chosen);
}

/** An optional text as it is sent: null for blank. */
export const orNull = (value: string): string | null => value.trim() === "" ? null : value.trim();

export type ReadVisit = { visit: VisitDetails & { workOrderType: string } } | { problem: string };

/** The visit a draft describes, or the first thing it still needs. */
export function readVisit(draft: VisitDraft, suggested: number | null): ReadVisit {
  const workOrderType = orNull(draft.workOrderType), reasonCodes = draft.reasonCodes.filter(code => code !== "");
  if (workOrderType === null) return { problem: "Give the work order type." };
  if (reasonCodes.length === 0) return { problem: "Choose a reason code." };
  if (draft.interval === "") return { problem: "Choose how often it repeats." };
  let durationMin: number | null = null;
  if (draft.allotted !== null) {
    const typed = draft.allotted.trim();
    durationMin = /^\d{1,4}$/.test(typed) ? Number(typed) : Number.NaN;
    if (!(durationMin >= MIN_DURATION_MIN && durationMin <= MAX_DURATION_MIN)) return { problem: `Time allotted must be a whole number of minutes from ${MIN_DURATION_MIN} to ${MAX_DURATION_MIN}.` };
  } else if (suggested === null || suggested > MAX_DURATION_MIN) return { problem: "These reason codes give no usable time. Enter the time allotted." };
  return { visit: { workOrderType, reasonCodes, durationMin, customerRequest: orNull(draft.customerRequest), callFirst: draft.callFirst, showBalance: draft.showBalance, intervalUnit: draft.intervalUnit, intervalCount: Number(draft.interval) } };
}
