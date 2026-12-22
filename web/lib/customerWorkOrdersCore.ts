import type { JobStatusName } from "./workOrdersDayCore";

/** Where a customer's work order stands, as their pages name it. */
export const WORK_ORDER_STATES = { UNASSIGNED: "Unassigned", FOLLOW_UP: "Follow-Up", SCHEDULED: "Scheduled", COMPLETED: "Completed", CANCELLED: "Cancelled" } as const;
export type WorkOrderState = keyof typeof WORK_ORDER_STATES;

/** A waiting work order is either in the Schedule's Unassigned column or waits for a call on the Follow-Up page. */
export function workOrderState(status: JobStatusName, followUp: string | null): WorkOrderState {
  if (status !== "PENDING") return status;
  return followUp === "PENDING" || followUp === "CONTACTED" ? "FOLLOW_UP" : "UNASSIGNED";
}

/** "12/21/26", as the design's tables write a date. */
export function shortDate(date: string): string {
  const [year, month, day] = date.split("-");
  if (year === undefined || month === undefined || day === undefined) throw new Error(`Not a date: ${date}`);
  return `${month}/${day}/${year.slice(2)}`;
}

/** What the list says about the visit's day: when it is or was, or that it has none yet. */
export function visitText(state: WorkOrderState, serviceDate: string | null): string {
  if (serviceDate === null) return state === "CANCELLED" ? "Cancelled before it was scheduled" : state === "SCHEDULED" || state === "COMPLETED" ? "Not recorded" : "Not scheduled yet";
  const day = shortDate(serviceDate);
  if (state === "COMPLETED") return `Completed on ${day}`;
  return state === "CANCELLED" ? `Was scheduled for ${day}` : `Scheduled for ${day}`;
}

/** The orders before and after one in the list the customer's page shows; null at an end, or when it is not in the list. */
export function neighbours<T extends string | number>(orderNumbers: readonly T[], current: T): { previous: T | null; next: T | null } {
  const at = orderNumbers.indexOf(current);
  return at < 0 ? { previous: null, next: null } : { previous: orderNumbers[at - 1] ?? null, next: orderNumbers[at + 1] ?? null };
}
