import { nextDue, type RecurrenceUnit } from "./recurringDemandCore";

/**
 * Tasks and the activity log of a customer: the kinds offered, their limits, and how a repeating task moves on. The
 * design names a few kinds and no list, so these are the portal's own until WaterFlex's codes can be read.
 */

export const TASK_TYPES = ["Reminder", "Follow-Up Call", "Water Test", "Equipment Check", "Billing Question", "Other"] as const;
export const ACTIVITY_TYPES = ["Phone Call", "Email", "Reschedule Delivery", "Missed Delivery", "Info for Truck Driver", "Price Change", "Complaint", "Other"] as const;

export const MAX_NOTE = 1024;
export const MAX_SUBJECT = 120;
export const MAX_STAFF_NAME = 80;

export const MAX_REPEAT: Readonly<Record<RecurrenceUnit, number>> = { WEEK: 52, MONTH: 24 };

export interface TaskRepeat { unit: RecurrenceUnit; count: number }

/** The due date after `dueDate`: one interval on, whenever the task was done, so a late one does not drift. */
export function nextTaskDue(dueDate: string, repeat: TaskRepeat): string {
  return nextDue({ intervalUnit: repeat.unit, intervalCount: repeat.count, startDate: dueDate, lastVisitDate: dueDate });
}

/** "Every 3 months". */
export function repeatText({ unit, count }: TaskRepeat): string {
  const name = unit === "WEEK" ? "week" : "month";
  return count === 1 ? `Every ${name}` : `Every ${count} ${name}s`;
}

/** A task as its form holds it: no type until one is chosen, and the repeat count stays text until it is checked. */
export interface TaskDraft {
  type: (typeof TASK_TYPES)[number] | ""; assignee: string; dueDate: string; subject: string; description: string;
  repeats: boolean; count: string; unit: RecurrenceUnit;
}

/** The repeat a form asks for: null when it does not repeat, "invalid" when the count is not one the portal keeps. */
export function draftRepeat(draft: Pick<TaskDraft, "repeats" | "count" | "unit">): TaskRepeat | null | "invalid" {
  if (!draft.repeats) return null;
  const count = /^\d{1,3}$/.test(draft.count.trim()) ? Number(draft.count) : 0;
  return count >= 1 && count <= MAX_REPEAT[draft.unit] ? { unit: draft.unit, count } : "invalid";
}

/** What still has to be filled in before a task can be saved, or null when nothing does. */
export function taskProblem(draft: TaskDraft): string | null {
  if (draft.type === "") return "Choose the task's type.";
  if (draft.dueDate === "") return "Choose the task's due date.";
  if (draft.subject.trim() === "") return "Enter the task's subject.";
  if (draftRepeat(draft) === "invalid") return `A task repeats every 1 to ${MAX_REPEAT[draft.unit]} ${draft.unit === "WEEK" ? "weeks" : "months"}.`;
  return null;
}
