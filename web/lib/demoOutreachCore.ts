import { addCalendarDays } from "./date";
import type { CallOutcome, Channel, MessageStatus } from "./outreachCore";
import { SKIP_REASONS } from "./outreachCore";

/**
 * What the demo's recurring customers were told about their due visits (scripts/seed-demo-customers.ts), so every tab of
 * the outreach page and every state on it has someone. All of it is made up: nothing was sent to anyone. The visits it
 * ties to are the demo's own past ones, as the demo never books one for today or later.
 */

export interface DemoOutreachSeries {
  id: string; dueDate: string;
  /** What a notice can be sent to; null for what the customer does not have or opted out of. */
  text: string | null; email: string | null;
  /** The customer's demo visits that are over, the latest first. */
  visits: readonly { jobId: string; orderNumber: number; date: string; status: "SCHEDULED" | "COMPLETED" }[];
}
export interface DemoCycle {
  seriesId: string; dueDate: string; jobId: string | null; reminders: { everyDays: number; most: number } | null;
  closed: { outcome: "SKIPPED" | "ENDED"; reason: string; note: string | null; on: string } | null;
  /** `on` is the day it was sent, or is to be sent. */
  messages: { number: number; channel: Channel; recipient: string; status: MessageStatus; problem: string | null; on: string }[];
  events: { kind: "CALL" | "BOOKED"; outcome: CallOutcome | null; note: string | null; orderNumber: number | null; on: string }[];
}

type Role = "notSent" | "noAnswer" | "reminded" | "called" | "bounced" | "textFailed" | "silent" | "unanswered" | "scheduled" | "skipped" | "ended" | null;
const ROLES: readonly Role[] = [null, "notSent", "reminded", "noAnswer", null, "called", "bounced", "silent", null, "textFailed", "unanswered", "scheduled", null, "skipped", "reminded", "ended"];
const MOST_BOOKED = 4, MOST_DONE = 8;
/** Whether a customer can be told it: a notice needs a way to reach them, and a failed one the way that failed. */
function canHave(role: Role, { text, email }: DemoOutreachSeries): boolean {
  switch (role) {
    case "bounced": return email !== null;
    case "textFailed": return text !== null;
    case "notSent": case "reminded": case "silent": case "scheduled": return text !== null || email !== null;
    default: return true;
  }
}

export function planDemoOutreach(series: readonly DemoOutreachSeries[], today: string): DemoCycle[] {
  const ago = (days: number) => addCalendarDays(today, -days);
  const booked = series.filter(item => item.visits.some(visit => visit.status === "SCHEDULED")).slice(0, MOST_BOOKED).map(item => item.id);
  const done = series.filter(item => item.visits.some(visit => visit.status === "COMPLETED" && visit.date >= ago(80))).slice(0, MOST_DONE).map(item => item.id);
  // A role this customer cannot have waits for the next one who can.
  let left: Role[] = [];
  const nextRole = (item: DemoOutreachSeries): Role => {
    if (left.length === 0) left = [...ROLES];
    const at = left.findIndex(role => canHave(role, item));
    return at === -1 ? null : left.splice(at, 1)[0] ?? null;
  };
  return series.flatMap(item => {
    const cycle = (dueDate: string, changed: Partial<DemoCycle>): DemoCycle => ({ seriesId: item.id, dueDate, jobId: null, reminders: null, closed: null, messages: [], events: [], ...changed });
    const call = (outcome: CallOutcome, note: string, on: string) => ({ kind: "CALL" as const, outcome, note, orderNumber: null, on });
    const notice = (number: number, on: string, status: MessageStatus = "DELIVERED", failed: Channel | null = null, problem: string | null = null) => (["TEXT", "EMAIL"] as const).flatMap(channel => {
      const recipient = channel === "TEXT" ? item.text : item.email;
      return recipient === null ? [] : [{ number, channel, recipient, on, ...(channel === failed ? { status: "FAILED" as const, problem } : { status, problem: null }) }];
    });
    const finished = done.includes(item.id) ? item.visits.find(visit => visit.status === "COMPLETED") : undefined;
    const before = finished === undefined || finished.date === item.dueDate ? [] : [cycle(finished.date, { jobId: finished.jobId, messages: notice(1, addCalendarDays(finished.date, -12)), events: [{ kind: "BOOKED", outcome: null, note: null, orderNumber: finished.orderNumber, on: addCalendarDays(finished.date, -10) }] })];

    const waiting = booked.includes(item.id) ? item.visits.find(visit => visit.status === "SCHEDULED") : undefined;
    if (waiting !== undefined) return [...before, cycle(item.dueDate, { jobId: waiting.jobId, events: [call("SPOKE", "Asked for the first time we had.", addCalendarDays(waiting.date, -6)), { kind: "BOOKED", outcome: null, note: null, orderNumber: waiting.orderNumber, on: addCalendarDays(waiting.date, -6) }] })];
    const role = nextRole(item), reminders = { everyDays: 3, most: 3 };
    const now = ((): Partial<DemoCycle> | null => {
      switch (role) {
        case "notSent": return { messages: notice(1, ago(1), "NOT_SENT") };
        case "noAnswer": return { events: [call("NO_ANSWER", "Rang out, try again in the evening.", ago(1))] };
        case "called": return { events: [call("MESSAGE", "Left our number and the due date.", ago(1))] };
        case "unanswered": return { events: [call("NO_ANSWER", "No answer.", ago(12)), call("MESSAGE", "Left a message with a neighbor's business.", ago(8))] };
        case "reminded": return { reminders, messages: [...notice(1, ago(4)), ...notice(2, ago(1))] };
        case "silent": return { reminders, messages: [...notice(1, ago(13)), ...notice(2, ago(10)), ...notice(3, ago(7))] };
        case "bounced": return { reminders, messages: notice(1, ago(2), "DELIVERED", "EMAIL", "The email address does not exist.") };
        case "textFailed": return { reminders, messages: notice(1, ago(2), "DELIVERED", "TEXT", "The number cannot get texts.") };
        case "scheduled": return { messages: notice(1, addCalendarDays(today, 2), "SCHEDULED") };
        case "ended": return { closed: { outcome: "ENDED", reason: SKIP_REASONS[1], note: "Sold the house. The new owners were given our number.", on: ago(3) } };
        case "skipped": case null: return null;
      }
    })();
    return [...before, ...(now === null ? [] : [cycle(item.dueDate, now)]), ...(role === "skipped" ? [cycle(addCalendarDays(item.dueDate, -90), { closed: { outcome: "SKIPPED", reason: SKIP_REASONS[0], note: "Away for the season.", on: ago(9) } })] : [])];
  });
}
