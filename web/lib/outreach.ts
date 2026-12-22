import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { contactOf, DEMO_SOURCE, shapeCustomer, type CustomerProfile } from "./accountLookup";
import { dayOf } from "./customerDataCore";
import { workOrderState } from "./customerWorkOrdersCore";
import { TECHNICIAN_METROS, visitMetro } from "./customers";
import { addCalendarDays, calendarDateInTz, formatTimeRange, localMidnightUtc } from "./date";
import { messageSender } from "./messageSender";
import { EVENT_KINDS, eventEntry, inWindow, messageEntry, MESSAGE_STATUSES, reachOf, STANDARD_MESSAGE, standing, TAB_WINDOWS, tabOf,
  type CallOutcome, type Channel, type CycleStanding, type Grouped, type HistoryEntry, type MessageText, type OutreachTab, type Reach, type ReminderPlan } from "./outreachCore";
import { prisma } from "./prisma";
import { nearestDepot } from "./recurrenceCore";
import { repeatText, visitPlan } from "./recurringPlanCore";
import { customerSeriesOf, prefersText, SERIES_INCLUDE } from "./recurringSeries";
import type { ReasonCodeRef } from "./reasonCodeCategories";
import { serviceBranches } from "./serviceBranches";
import { placeLine } from "./workOrdersDayCore";

/**
 * What the outreach page shows: each running series' next due date, and the due dates before it that have a visit
 * booked or were closed. Reads only; outreachActions.ts changes it.
 */

const JOB = { select: { id: true, orderNumber: true, status: true, manualFollowUpStatus: true, review: { select: { finalizedAt: true, finalizedBy: true } },
  appointment: { select: { serviceDate: true, plannedEnd: true, windowStart: true, windowEnd: true, technician: { select: { id: true, name: true, ...TECHNICIAN_METROS } } } } } } satisfies { select: Prisma.JobSelect };
const OUTREACH_INCLUDE = { ...SERIES_INCLUDE, account: { include: { profile: true } }, reservations: { where: { status: { not: "RELEASED" } }, select: { id: true, dueDate: true, status: true, serviceDate: true, startMin: true, endMin: true, job: JOB, technician: { select: { name: true } }, depot: { select: { metroId: true } } } },
  outreachCycles: { include: { messages: { orderBy: [{ number: "asc" }, { channel: "desc" }] }, events: { orderBy: { createdAt: "asc" } }, job: JOB } } } satisfies Prisma.RecurringSeriesInclude;
type OutreachSeries = Prisma.RecurringSeriesGetPayload<{ include: typeof OUTREACH_INCLUDE }>;
type StoredCycle = OutreachSeries["outreachCycles"][number];

/* The columns whose values a check constraint limits, read as those values. */
const channel = z.enum(["TEXT", "EMAIL"]) satisfies z.ZodType<Channel>, messageStatus = z.enum(MESSAGE_STATUSES), callOutcome = z.enum(["SPOKE", "MESSAGE", "NO_ANSWER"]) satisfies z.ZodType<CallOutcome>,
  eventKind = z.enum(EVENT_KINDS), cycleOutcome = z.enum(["SKIPPED", "ENDED"]);

export interface OutreachRow extends Grouped, CycleStanding {
  key: string;
  seriesId: string;
  accountNumber: string;
  /** The account's name, or its number when WaterFlex has none; `accountName` is null then. */
  customer: string;
  accountName: string | null;
  demo: boolean;
  /** The street, for a message, the city line with its ZIP, and the city and state alone. */
  address: string;
  city: string;
  place: string;
  postalCode: string;
  branch: string | null;
  workOrderType: string | null;
  codes: ReasonCodeRef[];
  serviceId: string;
  repeats: string;
  /** When the plan's next visit is due once this one is done with: skipped, for one still open. Null when this was its last. */
  nextDue: string | null;
  prefers: string | null;
  /** The visit's technician; while the visit is still to be booked, the technician the customer prefers. */
  technician: { id: string; name: string } | null;
  reach: Reach;
  /** What the contact window edits: the portal's corrections, over WaterFlex's own phone and email. */
  contact: { phone: string | null; email: string | null; profile: CustomerProfile };
  reminders: ReminderPlan | null;
  /** The last notice's failure, if it failed. */
  problem: string | null;
  /** Its work order. `day` is "Fri, Nov 1" and `time` its promised window; both are null until it is placed. */
  visit: { jobId: string; orderNumber: number; day: string | null; time: string | null; /** Where the schedule shows it, or the day that was reserved for it. */ schedule: { metroId: string; date: string } | null; finalizedBy: string | null } | null;
  /** Who took the work order in, and on what day; null when that was not kept. */
  booked: { on: string; by: string | null } | null;
  /** A technician's time reserved for it, to book or give back. */
  reserved: { id: string; day: string; time: string; technician: string } | null;
  closed: { reason: string; note: string | null } | null;
  history: HistoryEntry[];
}

export interface ServiceMessage extends MessageText { serviceId: string; name: string; standard: boolean; revision: string }
export interface OutreachData {
  /** Whether the client has any recurring work order running, or outreach from before. */
  plans: boolean;
  today: string; company: string; sending: boolean; tab: OutreachTab; /** The tab's window; null for any date. */ days: number | null;
  counts: Record<OutreachTab, number>; rows: OutreachRow[]; messages: ServiceMessage[];
  /** When the clock alone next changes the page: at midnight, or when a booked visit's time is over. */
  changesAt: string;
}

export const messageRevision = ({ textBody, emailSubject, emailBody }: MessageText) => JSON.stringify([textBody, emailSubject, emailBody]);
export const messageOf = (row: MessageText | null): MessageText => row === null ? STANDARD_MESSAGE : { textBody: row.textBody, emailSubject: row.emailSubject, emailBody: row.emailBody };
/** Who a notice says it is from: the client's first dealership. */
export async function companyName(clientId: string): Promise<string> {
  const client = await prisma.client.findUniqueOrThrow({ where: { id: clientId }, select: { name: true, dealerships: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1, select: { name: true } } } });
  return client.dealerships[0]?.name ?? client.name;
}
const isLive = (job: { status: string } | null | undefined) => job?.status === "PENDING" || job?.status === "SCHEDULED";

/** "Fri, Nov 1", for a "YYYY-MM-DD". */
const dayText = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** "Mon, Nov 4 at 8:00 AM". */
const sendText = (at: Date, zone: string) => `${dayText(calendarDateInTz(at, zone))} at ${at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone })}`;
/** Minutes of a day as a range, "9:00 - 9:45 AM". */
const minutesText = (from: number, to: number) => { const at = (minute: number) => new Date(Date.UTC(2000, 0, 1, 0, minute)).toISOString(); return formatTimeRange(at(from), at(to), "UTC", "en-US"); };
const timeText = (at: Date, zone: string) => at.toLocaleString("en-US", { dateStyle: "short", timeStyle: "short", timeZone: zone });
function historyOf(cycle: StoredCycle, zone: string): HistoryEntry[] {
  const { job } = cycle, entries = [
    ...cycle.messages.map(row => messageEntry({ id: row.id, number: row.number, channel: channel.parse(row.channel), recipient: row.recipient, status: messageStatus.parse(row.status), problem: row.problem, at: (row.sentAt ?? row.createdAt).toISOString(), by: row.createdBy })),
    ...cycle.events.map(row => eventEntry({ id: row.id, kind: eventKind.parse(row.kind), outcome: row.outcome === null ? null : callOutcome.parse(row.outcome), note: row.note, orderNumber: row.orderNumber, at: row.createdAt.toISOString(), by: row.createdBy })),
    ...(job === null || job.review === null || job.review.finalizedAt === null ? [] : [{ id: `${cycle.id}-done`, at: job.review.finalizedAt.toISOString(), title: "Visit Finalized", detail: `Work order ${job.orderNumber}${job.review.finalizedBy === null ? "" : `. By ${job.review.finalizedBy}`}`, tone: null }]),
    ...(cycle.outcome === null || cycle.closedAt === null ? [] : [{ id: `${cycle.id}-closed`, at: cycle.closedAt.toISOString(), title: cycle.outcome === "SKIPPED" ? "Visit Skipped" : "Recurring Plan Ended",
      detail: [cycle.reason, cycle.note, cycle.closedBy === null ? null : `By ${cycle.closedBy}`].filter(Boolean).join(". "), tone: null }])];
  return entries.sort((a, b) => b.at.localeCompare(a.at)).map(entry => ({ ...entry, at: timeText(new Date(entry.at), zone) }));
}

/** A client's outreach as its page shows it: one tab's rows, and how many each tab has. */
export async function loadOutreach(clientId: string, zone: string, tab: OutreachTab, days: number | null, now: Date): Promise<OutreachData> {
  const today = calendarDateInTz(now, zone);
  const [stored, branches, templates, company] = await Promise.all([
    prisma.recurringSeries.findMany({ where: { clientId, OR: [{ active: true }, { outreachCycles: { some: { OR: [{ outcome: { not: null } }, { jobId: { not: null } }] } } }] }, include: OUTREACH_INCLUDE }),
    serviceBranches(clientId), prisma.messageTemplate.findMany({ where: { clientId } }), companyName(clientId)]);
  const ends: Date[] = [];

  const rows = stored.flatMap(row => {
    const series = customerSeriesOf(row), customer = shapeCustomer(row.account), { phone, email } = contactOf(customer), { profile, location } = customer;
    const branchId = location === null ? null : nearestDepot(location, branches), { city, state, postalCode } = customer;
    const rowOf = (dueDate: string, cycle: StoredCycle | null, current: boolean): OutreachRow => {
      const reservation = current ? row.reservations.find(item => dayOf(item.dueDate) === dueDate) : undefined;
      // The due date a series has now is still open, so a finished visit on it was not counted for it.
      const job = [cycle?.job, reservation?.job].find(isLive) ?? (current ? null : cycle?.job) ?? null, appointment = job?.appointment ?? null;
      if (job?.status === "SCHEDULED" && appointment !== null && appointment.plannedEnd > now) ends.push(appointment.plannedEnd);
      const outcome = cycle === null || cycle.outcome === null ? null : cycleOutcome.parse(cycle.outcome), on = (at: Date | null) => at === null ? null : calendarDateInTz(at, zone);
      const messages = (cycle?.messages ?? []).map(item => ({ number: item.number, channel: channel.parse(item.channel), status: messageStatus.parse(item.status), on: on(item.sentAt), problem: item.problem }));
      const reminders = cycle === null || cycle.remindEveryDays === null || cycle.remindMost === null ? null : { everyDays: cycle.remindEveryDays, most: cycle.remindMost, stopped: cycle.remindersStoppedAt !== null };
      const stands = standing({ outcome, messages, reminders, calls: (cycle?.events ?? []).flatMap(item => item.kind === "CALL" ? [{ outcome: callOutcome.parse(item.outcome), on: calendarDateInTz(item.createdAt, zone) }] : []),
        visit: job === null ? null : { state: workOrderState(job.status, job.manualFollowUpStatus), over: appointment !== null && appointment.plannedEnd <= now } }, today);
      const sendsAt = cycle?.messages.find(item => item.status === "SCHEDULED")?.scheduledFor ?? null, visitDate = appointment === null ? null : dayOf(appointment.serviceDate);
      const metroId = appointment === null ? null : visitMetro(appointment), held = appointment === null && reservation?.status === "BOOKED" ? reservation : null;
      const schedule = metroId !== null && visitDate !== null ? { metroId, date: visitDate } : held === null ? null : { metroId: held.depot.metroId, date: dayOf(held.serviceDate) };
      const taken = cycle?.events.findLast(item => item.kind === "BOOKED" && item.orderNumber === job?.orderNumber);
      return { ...stands, key: `${row.id}:${dueDate}`, seriesId: row.id, dueDate, accountNumber: customer.accountNumber, customer: customer.name ?? `Account ${customer.accountNumber}`, accountName: customer.name, demo: row.account.source === DEMO_SOURCE,
        address: [customer.line1, customer.line2].filter(Boolean).join(", "), city: placeLine(city, state, postalCode), place: placeLine(city, state, null), postalCode, branch: branches.find(item => item.id === branchId)?.name ?? null,
        workOrderType: series.workOrderType, codes: series.codes, serviceId: row.serviceId, repeats: repeatText(series.intervalUnit, series.intervalCount),
        nextDue: !series.running ? null : current ? visitPlan({ intervalUnit: series.intervalUnit, intervalCount: series.intervalCount, startDate: series.firstVisitDate, lastVisitDate: series.lastVisitDate, skippedDue: dueDate }, series, 1).dates[0] ?? null : series.dueDate,
        prefers: prefersText(series),
        technician: appointment === null ? (["booked", "completed"].includes(tabOf(stands.status)) ? null : series.preferredTechnician) : { id: appointment.technician.id, name: appointment.technician.name }, reach: reachOf({ phone, email, textOptOut: profile.textOptOut, emailOptOut: profile.emailOptOut }), contact: { phone: customer.phone, email: customer.email, profile }, reminders,
        sendsAt: sendsAt === null ? null : { at: sendsAt.toISOString(), text: sendText(sendsAt, zone) }, problem: stands.status === "PROBLEM" ? messages.findLast(item => item.status === "FAILED")?.problem ?? null : null,
        visit: job === null ? null : { jobId: job.id, orderNumber: job.orderNumber, day: visitDate === null ? null : dayText(visitDate), time: appointment === null ? null : formatTimeRange(appointment.windowStart.toISOString(), appointment.windowEnd.toISOString(), zone, "en-US"),
          schedule, finalizedBy: job.review?.finalizedBy ?? null }, visitDate,
        booked: taken === undefined ? null : { on: calendarDateInTz(taken.createdAt, zone), by: taken.createdBy },
        reserved: reservation?.status === "RESERVED" ? { id: reservation.id, day: dayText(dayOf(reservation.serviceDate)), time: minutesText(reservation.startMin, reservation.endMin), technician: reservation.technician.name } : null,
        closedOn: outcome !== null ? on(cycle?.closedAt ?? null) : stands.status === "DONE" ? visitDate : null, closed: cycle === null || cycle.outcome === null || cycle.reason === null ? null : { reason: cycle.reason, note: cycle.note },
        history: cycle === null ? [] : historyOf(cycle, zone) };
    };
    const next = series.running ? row.outreachCycles.find(cycle => dayOf(cycle.dueDate) === series.dueDate) ?? null : null;
    return [...(series.running ? [rowOf(series.dueDate, next, true)] : []),
      ...row.outreachCycles.filter(cycle => cycle !== next).map(cycle => rowOf(dayOf(cycle.dueDate), cycle, false)).filter(item => tabOf(item.status) === "booked" || tabOf(item.status) === "completed")];
  });

  const inTab = (key: OutreachTab, within: number | null) => rows.filter(row => tabOf(row.status) === key && inWindow(key, row, within, today));
  const count = (key: OutreachTab) => inTab(key, key === tab ? days : TAB_WINDOWS[key].first).length;
  const shown = inTab(tab, days), services = new Map(stored.map(row => [row.serviceId, row.service.name]));
  const messages = [...new Set(shown.map(row => row.serviceId))].map(serviceId => {
    const own = templates.find(item => item.serviceId === serviceId) ?? null, message = messageOf(own);
    return { serviceId, name: services.get(serviceId) ?? "", ...message, standard: own === null, revision: messageRevision(message) };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const changesAt = [localMidnightUtc(addCalendarDays(today, 1), zone), ...ends].reduce((first, at) => at < first ? at : first);
  return { plans: rows.length > 0, today, company, sending: messageSender() !== null, tab, days, rows: shown, messages, changesAt: changesAt.toISOString(),
    counts: { "not-notified": count("not-notified"), waiting: count("waiting"), "no-response": count("no-response"), booked: count("booked"), completed: count("completed") } };
}
