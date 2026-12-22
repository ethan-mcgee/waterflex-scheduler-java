/**
 * Recurring outreach: telling customers that a recurring visit is due, and what came of it. A cycle is one due date of
 * one series. Where it stands is worked out here from what happened (messages, calls, its work order), never stored, so
 * a cancelled visit or a passed day moves it by itself. Pure rules, unit tested; the database side is in outreach.ts
 * and outreachActions.ts.
 *
 * Only a real contact counts: a notice recorded while sending is off, or a call nobody answered, leaves a customer
 * under Not Notified.
 */

import { shortDate, type WorkOrderState } from "./customerWorkOrdersCore";
import { addCalendarDays, mondayOfWeek } from "./date";
import { formatStoredPhone, tenDigitPhone } from "./phone";

export const OUTREACH_TABS = [{ key: "not-notified", label: "Not Notified" }, { key: "waiting", label: "Waiting for Reply" }, { key: "no-response", label: "No Response" },
  { key: "booked", label: "Booked" }, { key: "completed", label: "Completed" }] as const;
export type OutreachTab = (typeof OUTREACH_TABS)[number]["key"];

/** Where a cycle stands, and the tab that lists it. */
export const OUTREACH_STATUSES = {
  NOT_CONTACTED: { label: "Not Contacted", tab: "not-notified" }, NOT_SENT: { label: "Notice Not Sent", tab: "not-notified" }, NO_ANSWER: { label: "Called, No Answer", tab: "not-notified" },
  SCHEDULED: { label: "Send Scheduled", tab: "waiting" }, PROBLEM: { label: "Delivery Problem", tab: "waiting" }, WAITING: { label: "Waiting for Reply", tab: "waiting" },
  NO_RESPONSE: { label: "No Response", tab: "no-response" },
  TO_PLACE: { label: "Not on the Schedule", tab: "booked" }, TO_LOCATE: { label: "In Follow-Up", tab: "booked" }, TO_REVIEW: { label: "Visit to Review", tab: "booked" }, BOOKED: { label: "Visit Booked", tab: "booked" },
  DONE: { label: "Done", tab: "completed" }, SKIPPED: { label: "Skipped", tab: "completed" }, ENDED: { label: "Plan Ended", tab: "completed" },
} as const satisfies Readonly<Record<string, { label: string; tab: OutreachTab }>>;
export type OutreachStatus = keyof typeof OUTREACH_STATUSES;
export const tabOf = (status: OutreachStatus): OutreachTab => OUTREACH_STATUSES[status].tab;

/**
 * What each tab can be narrowed to, in days: how far ahead a visit is due or booked, or how far back it was closed. Null
 * is any date. Customers who were contacted or booked start with every date, so none of them is missed.
 */
export interface TabWindow { label: string; days: readonly (number | null)[]; first: number | null }
export const TAB_WINDOWS: Readonly<Record<OutreachTab, TabWindow>> = {
  "not-notified": { label: "Due Window", days: [30, 60, 90], first: 30 }, waiting: { label: "Due Window", days: [30, 60, 90, null], first: null },
  "no-response": { label: "Due Window", days: [30, 60, 90, null], first: null }, booked: { label: "Visit Date", days: [30, 60, 90, null], first: null },
  completed: { label: "Completed", days: [30, 90, 365], first: 90 },
};
/** A window as an address names it: its days, or "any". */
export const windowKey = (days: number | null): string => days === null ? "any" : String(days);
export function windowOf(tab: OutreachTab, key: string | null): number | null {
  const { days, first } = TAB_WINDOWS[tab], found = days.find(item => windowKey(item) === key);
  return found === undefined ? first : found;
}
export const windowText = (tab: OutreachTab, days: number | null): string => days === null ? "Any Date" : `${tab === "completed" ? "Last" : "Next"} ${days} Days`;

/** Whether a tab lists a row in its window. A time already reserved is always listed, and so is a visit without a day. */
export function inWindow(tab: OutreachTab, row: Pick<Grouped, "dueDate" | "visitDate" | "closedOn"> & { reserved: unknown }, days: number | null, today: string): boolean {
  if (days === null) return true;
  if (tab === "completed") return row.closedOn !== null && row.closedOn >= addCalendarDays(today, -days);
  const until = addCalendarDays(today, days);
  return tab === "booked" ? row.visitDate === null || row.visitDate <= until : row.reserved !== null || row.dueDate <= until;
}
/** A customer who was contacted and has not booked after this many days counts as No Response. */
export const REPLY_DAYS = 3;

export const CHANNELS = { TEXT: "Text", EMAIL: "Email" } as const;
export type Channel = keyof typeof CHANNELS;
export const MESSAGE_STATUSES = ["NOT_SENT", "SCHEDULED", "SENT", "DELIVERED", "FAILED", "CANCELLED"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const CALL_OUTCOMES = { SPOKE: "Spoke With the Customer", MESSAGE: "Left a Message", NO_ANSWER: "No Answer" } as const;
export type CallOutcome = keyof typeof CALL_OUTCOMES;
export const SKIP_REASONS = ["Customer Declined This Visit", "Customer Moved", "Customer Cancelled the Service", "Could Not Reach the Customer", "Already Serviced", "Other"] as const;

/** A text or email of a notice; `on` is the day it was sent, on the client's clock, or null before it is. */
export interface CycleMessage { number: number; channel: Channel; status: MessageStatus; on: string | null }
export interface CycleCall { outcome: CallOutcome; on: string }
export interface ReminderPlan { everyDays: number; most: number; stopped: boolean }
export interface CycleFacts {
  outcome: "SKIPPED" | "ENDED" | null;
  /** Its work order; `over` once its planned time has passed. */
  visit: { state: WorkOrderState; over: boolean } | null;
  messages: readonly CycleMessage[]; calls: readonly CycleCall[]; reminders: ReminderPlan | null;
}
export interface CycleStanding { status: OutreachStatus; lastContact: string | null; nextReminder: string | null; noticesSent: number }

const latest = (dates: readonly string[]): string | null => dates.reduce<string | null>((last, date) => last === null || date > last ? date : last, null);

/** Where a cycle stands today. */
export function standing({ outcome, visit, messages, calls, reminders }: CycleFacts, today: string): CycleStanding {
  const tried = messages.filter(item => item.status === "SENT" || item.status === "DELIVERED" || item.status === "FAILED");
  const reached = tried.flatMap(item => item.status === "FAILED" || item.on === null ? [] : [item.on]), heard = calls.filter(call => call.outcome !== "NO_ANSWER").map(call => call.on);
  const lastContact = latest([...reached, ...heard]), lastNotice = Math.max(0, ...tried.map(item => item.number)), noticesSent = new Set(tried.map(item => item.number)).size;
  const lastTried = latest(tried.flatMap(item => item.on === null ? [] : [item.on]));
  const nextReminder = reminders === null || reminders.stopped || lastTried === null || noticesSent >= reminders.most ? null : addCalendarDays(lastTried, reminders.everyDays);
  const is = (status: OutreachStatus): CycleStanding => ({ status, lastContact, nextReminder: tabOf(status) === "waiting" ? nextReminder : null, noticesSent });

  if (outcome !== null) return is(outcome);
  if (visit !== null && visit.state !== "CANCELLED") return is(visit.state === "COMPLETED" ? "DONE" : visit.state === "UNASSIGNED" ? "TO_PLACE" : visit.state === "FOLLOW_UP" ? "TO_LOCATE" : visit.over ? "TO_REVIEW" : "BOOKED");
  if (messages.some(item => item.status === "SCHEDULED")) return is("SCHEDULED");
  // A call since the failed notice reached the customer another way.
  const failed = tried.some(item => item.number === lastNotice && item.status === "FAILED" && !heard.some(on => item.on !== null && on >= item.on));
  if (failed) return is("PROBLEM");
  if (lastContact === null) return is(calls.length > 0 ? "NO_ANSWER" : messages.some(item => item.status === "NOT_SENT") ? "NOT_SENT" : "NOT_CONTACTED");
  return is((nextReminder !== null && nextReminder >= today) || today < addCalendarDays(lastContact, REPLY_DAYS) ? "WAITING" : "NO_RESPONSE");
}

/** What a row is grouped by. `visitDate` is null until its visit is placed, `closedOn` while it is open, and `sendsAt` unless a send is to come. */
export interface Grouped { status: OutreachStatus; dueDate: string; visitDate: string | null; closedOn: string | null; sendsAt: { at: string; text: string } | null }
export interface RowGroup<T> { key: string; label: string; tone: "late" | "attention" | null; rows: T[] }

/** "Dec 21 - 27", or "Dec 28 - Jan 3" across a month: a week from its Monday to its Sunday. */
export function weekSpan(monday: string): string {
  const month = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), sunday = addCalendarDays(monday, 6);
  return `${month(monday)} ${Number(monday.slice(8))} - ${month(monday) === month(sunday) ? "" : `${month(sunday)} `}${Number(sunday.slice(8))}`;
}

const group = <T>(key: string, label: string, rows: readonly T[], belongs: (row: T) => boolean, tone: RowGroup<T>["tone"] = null): RowGroup<T> => ({ key, label, tone, rows: rows.filter(belongs) });
const by = <T>(value: (row: T) => string) => (a: T, b: T) => value(a).localeCompare(value(b));
const filled = <T>(groups: readonly RowGroup<T>[], order: (a: T, b: T) => number) => groups.filter(item => item.rows.length > 0).map(item => ({ ...item, rows: item.rows.sort(order) }));

/** The rows of `open` dates in this week, next week and later; one without a date is in none of them. */
function weeksAhead<T>(rows: readonly T[], today: string, date: (row: T) => string | null, open: (row: T) => boolean): RowGroup<T>[] {
  const week = mondayOfWeek(today), next = addCalendarDays(week, 7), later = addCalendarDays(week, 14);
  const between = (from: string | null, to: string | null) => (row: T) => { const day = date(row); return open(row) && day !== null && (from === null || day >= from) && (to === null || day < to); };
  return [group("this-week", `This Week · ${weekSpan(week)}`, rows, between(null, next)), group("next-week", `Next Week · ${weekSpan(next)}`, rows, between(next, later)), group("later", "Later", rows, between(later, null))];
}

/** Rows by when they are due, the earliest first and the empty groups left out: overdue, this week, next week and later. */
function groupByDue<T extends { dueDate: string }>(rows: readonly T[], today: string): RowGroup<T>[] {
  return filled([group("overdue", "Overdue", rows, row => row.dueDate < today, "late"), ...weeksAhead(rows, today, row => row.dueDate, row => row.dueDate >= today)], by(row => row.dueDate));
}

/** Sends still to come, one group for each time they go out at, the soonest first: what was scheduled together is cancelled together. */
function bySend<T extends Grouped>(rows: readonly T[]): RowGroup<T>[] {
  const times = new Map(rows.flatMap(row => row.status === "SCHEDULED" ? [[row.sendsAt?.at ?? "", row.sendsAt?.text ?? null] as const] : []));
  return [...times].sort(([a], [b]) => a.localeCompare(b)).map(([at, text]) => group(`scheduled${at === "" ? "" : `-${at}`}`, text === null ? "Scheduled" : `Scheduled · Sends ${text}`, rows, row => row.status === "SCHEDULED" && (row.sendsAt?.at ?? "") === at));
}

/** A tab's rows in its groups, the empty ones left out: by due date, by what they wait for, by visit date or by when they closed. */
export function groupRows<T extends Grouped>(tab: OutreachTab, rows: readonly T[], today: string): RowGroup<T>[] {
  const week = mondayOfWeek(today), last = addCalendarDays(week, -7);
  if (tab === "waiting") return filled([...bySend(rows), group("problem", "Delivery Problem", rows, row => row.status === "PROBLEM", "attention"),
    group("waiting", "Waiting for the Customer", rows, row => row.status === "WAITING")], by(row => row.dueDate));
  if (tab === "booked") return filled([group("attention", "Needs Attention", rows, row => row.status !== "BOOKED", "attention"), ...weeksAhead(rows, today, row => row.visitDate, row => row.status === "BOOKED")], by(row => row.visitDate ?? row.dueDate));
  if (tab === "completed") return filled([group("this-week", `This Week · ${weekSpan(week)}`, rows, row => row.closedOn !== null && row.closedOn >= week),
    group("last-week", `Last Week · ${weekSpan(last)}`, rows, row => row.closedOn !== null && row.closedOn >= last && row.closedOn < week), group("earlier", "Earlier", rows, row => row.closedOn === null || row.closedOn < last)],
  (a, b) => (b.closedOn ?? "").localeCompare(a.closedOn ?? ""));
  return groupByDue(rows, today);
}

/** How a customer can be written to: a ten-digit number to text and an email, each unless they opted out of it. */
export interface Reach { text: string | null; email: string | null; label: string }
export function reachOf({ phone, email, textOptOut, emailOptOut }: { phone: string | null; email: string | null; textOptOut: boolean; emailOptOut: boolean }): Reach {
  const number = phone === null ? null : tenDigitPhone(phone), text = textOptOut ? null : number, mail = emailOptOut ? null : email;
  const label = text !== null && mail !== null ? "Text and Email" : text !== null ? "Text Only" : mail !== null ? "Email Only" : (number !== null && textOptOut) || (email !== null && emailOptOut) ? "Opted Out" : "No Phone or Email";
  return { text, email: mail, label };
}

export interface MessageText { textBody: string; emailSubject: string; emailBody: string }
export const MAX_TEXT = 320, MAX_EMAIL_SUBJECT = 120, MAX_EMAIL = 2000;
/** What a message can name; each is filled in for the customer it goes to. */
export const PLACEHOLDERS = ["company", "customer", "service", "due date", "address"] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
/** Until customers have a page to book on, a notice asks them to call. */
export const STANDARD_MESSAGE: MessageText = {
  textBody: "{company}: Hi {customer}, your {service} is due {due date}. Please call us to pick a time. Reply STOP to opt out.",
  emailSubject: "Time for your {service}",
  emailBody: "Hi {customer},\n\nYour {service} at {address} is due on {due date}. Please call us to pick a day and time that suits you.\n\nThank you,\n{company}",
};
const NAMED = /\{([^{}]*)\}/g;
const isPlaceholder = (name: string): name is Placeholder => PLACEHOLDERS.some(item => item === name);
export const fillMessage = (text: string, values: Readonly<Record<Placeholder, string>>): string => text.replace(NAMED, (whole, name: string) => isPlaceholder(name) ? values[name] : whole);
/** What is wrong with a message, or null: each part is needed, and it can only name what is filled in. */
export function messageProblem(message: MessageText): string | null {
  if (message.textBody.trim() === "" || message.emailSubject.trim() === "" || message.emailBody.trim() === "") return "Write the text message, the email subject and the email.";
  const unknown = Object.values<string>({ ...message }).flatMap(text => [...text.matchAll(NAMED)].map(match => match[1] ?? "")).find(name => !isPlaceholder(name));
  return unknown === undefined ? null : `{${unknown}} is not something a message can fill in.`;
}

/** "December 30, 2026", as a customer reads it. */
export const longDate = (date: string): string => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
/** What a message says for one customer's visit. */
export const messageValues = (company: string, visit: { customer: string; service: string; dueDate: string; address: string }): Record<Placeholder, string> =>
  ({ company, customer: visit.customer, service: visit.service, "due date": longDate(visit.dueDate), address: visit.address });

export interface HistoryEntry { id: string; at: string; title: string; detail: string | null; tone: "problem" | "quiet" | null }
/** A text or email as the history tells it. */
export function messageEntry(message: { id: string; number: number; channel: Channel; recipient: string; status: MessageStatus; problem: string | null; at: string; by: string }): HistoryEntry {
  const kind = CHANNELS[message.channel], by = `By ${message.by}`, { id, at } = message, recipient = message.channel === "TEXT" ? formatStoredPhone(message.recipient) : message.recipient;
  switch (message.status) {
    case "NOT_SENT": return { id, at, title: `${kind} Not Sent`, detail: `Sending was off, so ${recipient} got nothing. ${by}`, tone: "quiet" };
    case "SCHEDULED": return { id, at, title: `${kind} Scheduled`, detail: `To ${recipient}. ${by}`, tone: null };
    case "CANCELLED": return { id, at, title: `Scheduled ${kind} Cancelled`, detail: `To ${recipient}. It was scheduled by ${message.by}`, tone: "quiet" };
    case "FAILED": return { id, at, title: `${kind} Failed`, detail: `${message.problem ?? "No reason was given."} (${recipient})`, tone: "problem" };
    case "SENT": case "DELIVERED": return { id, at, title: `Notice ${message.number} ${message.status === "SENT" ? "Sent" : "Delivered"} by ${kind}`, detail: `To ${recipient}. ${by}`, tone: null };
  }
}

/** What staff can do for a due visit that its history keeps. */
export const EVENT_KINDS = ["CALL", "BOOKED", "REMINDERS_STOPPED", "SEND_CANCELLED"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
/** What staff did, as the history tells it. */
export function eventEntry(event: { id: string; kind: EventKind; outcome: CallOutcome | null; note: string | null; orderNumber: number | null; at: string; by: string | null }): HistoryEntry {
  const by = event.by === null ? null : `By ${event.by}`, { id, at } = event;
  if (event.kind === "CALL") return { id, at, title: `Call: ${event.outcome === null ? "Outcome Not Recorded" : CALL_OUTCOMES[event.outcome]}`, detail: [event.note, by].filter(Boolean).join(". ") || null, tone: event.outcome === "NO_ANSWER" ? "quiet" : null };
  return { id, at, title: event.kind === "BOOKED" ? `Work Order ${event.orderNumber ?? "Not Recorded"} Added` : event.kind === "SEND_CANCELLED" ? "Scheduled Send Cancelled" : "Reminders Stopped", detail: by, tone: null };
}

/** How far a cycle's reminders are: "2 of 3 sent, next 12/24/26". */
export function reminderText({ noticesSent, nextReminder }: Pick<CycleStanding, "noticesSent" | "nextReminder">, reminders: ReminderPlan | null): string | null {
  if (noticesSent === 0) return null;
  if (reminders === null) return `${noticesSent} sent`;
  return `${noticesSent} of ${reminders.most} sent${reminders.stopped ? ", reminders stopped" : nextReminder === null ? "" : `, next ${shortDate(nextReminder)}`}`;
}
