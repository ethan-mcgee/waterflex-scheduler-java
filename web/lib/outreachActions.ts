import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { contactOf, DEMO_SOURCE, shapeCustomer } from "./accountLookup";
import { intakeJob } from "./apiJobIntake";
import { dayOf } from "./customerDataCore";
import { messageSender, type MessageSender } from "./messageSender";
import { companyName, messageOf, messageRevision } from "./outreach";
import type { callRequest, cancelSendRequest, CycleRef, messageSave, notifyRequest, skipRequest, stopRequest, visitRequest } from "./outreachContracts";
import { fillMessage, messageValues, reachOf, STANDARD_MESSAGE, type Channel } from "./outreachCore";
import { prisma } from "./prisma";
import { customerSeriesOf, releaseOutdated, SERIES_INCLUDE } from "./recurringSeries";
import { Refused, written, type Failure } from "./refusedWrite";

/**
 * What staff do on the outreach page. Every action names the due date it is for, holds its series while it writes, and
 * is refused when that date moved on or its visit was booked meanwhile, so two people cannot book or skip it twice.
 */

type Db = Prisma.TransactionClient;
const utcDay = (value: string) => new Date(`${value}T00:00:00.000Z`);
const LIVE_JOB = { status: { in: ["PENDING", "SCHEDULED"] } } satisfies Prisma.JobWhereInput;

/** Holds these series until the write is over, so what someone else did to them a moment before is seen. */
const holdSeries = (tx: Db, clientId: string, ids: readonly string[]) => tx.$queryRaw`SELECT 1 FROM recurring_series WHERE "clientId" = ${clientId} AND id = ANY(${ids}) ORDER BY id FOR UPDATE`;

/** The series an action is for, each still due on the date it was read with and without a visit. `jobId` is the visit being booked. */
async function openCycles(tx: Db, clientId: string, items: readonly CycleRef[], jobId?: string) {
  const ids = items.map(item => item.seriesId);
  await holdSeries(tx, clientId, ids);
  const rows = await tx.recurringSeries.findMany({ where: { clientId, id: { in: ids } }, include: { ...SERIES_INCLUDE, account: { include: { profile: true } },
    outreachCycles: { where: { dueDate: { in: items.map(item => utcDay(item.dueDate)) } }, include: { job: { select: { id: true, orderNumber: true, status: true } }, messages: { select: { number: true } } } },
    reservations: { where: { status: "BOOKED", job: LIVE_JOB }, select: { dueDate: true, job: { select: { id: true, orderNumber: true } } } } } });
  return items.map(({ seriesId, dueDate }) => {
    const row = rows.find(item => item.id === seriesId);
    if (row === undefined) throw new Refused(404, "A recurring work order is no longer there.");
    const series = customerSeriesOf(row), customer = shapeCustomer(row.account), cycle = row.outreachCycles.find(item => dayOf(item.dueDate) === dueDate) ?? null;
    if (!series.running || series.dueDate !== dueDate) throw new Refused(409, `Account ${customer.accountNumber}'s next visit changed elsewhere. Check the list, then try again.`);
    const visit = cycle !== null && cycle.job !== null && (cycle.job.status === "PENDING" || cycle.job.status === "SCHEDULED") ? cycle.job : row.reservations.find(item => dayOf(item.dueDate) === dueDate)?.job ?? null;
    if (visit !== null && visit.id !== jobId) throw new Refused(409, `Account ${customer.accountNumber} already has a visit booked, work order ${visit.orderNumber}.`);
    return { series, row, customer, dueDate, linked: visit !== null, lastNumber: Math.max(0, ...(cycle?.messages ?? []).map(item => item.number)) };
  });
}

/** The rows that hold what happens for these due dates, made when they have none yet; by series. */
async function cycleRows(tx: Db, items: readonly CycleRef[]): Promise<(seriesId: string) => string> {
  const due = items.map(item => ({ seriesId: item.seriesId, dueDate: utcDay(item.dueDate) }));
  await tx.outreachCycle.createMany({ data: due, skipDuplicates: true });
  const ids = new Map((await tx.outreachCycle.findMany({ where: { OR: due }, select: { id: true, seriesId: true } })).map(row => [row.seriesId, row.id]));
  return seriesId => { const id = ids.get(seriesId); if (id === undefined) throw new Error(`Series ${seriesId} has no outreach cycle`); return id; };
}

/**
 * Notifies customers that their visit is due, by text and email as each can be reached. While sending is off every
 * notice is recorded as Not Sent. With a sender, a notice counts as failed until its provider took it, so one cut off
 * halfway is not mistaken for sent, and demo customers are still only recorded.
 */
export async function notifyCustomers(clientId: string, { items, by }: z.infer<typeof notifyRequest>, sender: MessageSender | null = messageSender()) {
  const company = await companyName(clientId);
  const recorded = await written(async tx => {
    const open = await openCycles(tx, clientId, items), templates = await tx.messageTemplate.findMany({ where: { clientId } }), now = new Date();
    const reached = open.map(item => ({ ...item, reach: reachOf({ ...contactOf(item.customer), textOptOut: item.customer.profile.textOptOut, emailOptOut: item.customer.profile.emailOptOut }) })).filter(item => item.reach.text !== null || item.reach.email !== null);
    const cycleId = await cycleRows(tx, reached.map(item => ({ seriesId: item.row.id, dueDate: item.dueDate })));
    const messages = await tx.outreachMessage.createManyAndReturn({ data: reached.flatMap(({ row, customer, dueDate, reach, lastNumber }) => {
      const text = messageOf(templates.find(item => item.serviceId === row.serviceId) ?? null), values = messageValues(company, { customer: customer.name ?? "there", service: row.service.name, dueDate, address: customer.line1 });
      const to = (channel: Channel, recipient: string | null, subject: string | null, body: string) => recipient === null ? [] : [{ cycleId: cycleId(row.id), number: lastNumber + 1, channel, recipient, subject, body: fillMessage(body, values), createdBy: by,
        ...(sender === null || row.account.source === DEMO_SOURCE ? { status: "NOT_SENT" } : { status: "FAILED", problem: "The send was cut off.", sentAt: now }) }];
      return [...to("TEXT", reach.text, null, text.textBody), ...to("EMAIL", reach.email, fillMessage(text.emailSubject, values), text.emailBody)];
    }) });
    return { messages, skipped: open.length - reached.length };
  });
  if ("error" in recorded) return recorded;
  const outcomes = new Map<string, Set<string>>();
  for (const { id, cycleId, channel, recipient, subject, body, status } of recorded.messages) {
    let outcome = status;
    if (sender !== null && status === "FAILED") {
      const answer = await sender({ channel: channel === "TEXT" ? "TEXT" : "EMAIL", recipient, subject, body }).catch(() => ({ sent: false as const, problem: "The provider could not be reached." }));
      outcome = answer.sent ? "SENT" : "FAILED";
      await prisma.outreachMessage.update({ where: { id }, data: { status: outcome, problem: answer.sent ? null : answer.problem, sentAt: new Date() } });
    }
    outcomes.set(cycleId, (outcomes.get(cycleId) ?? new Set()).add(outcome));
  }
  const all = [...outcomes.values()], failed = all.filter(item => item.has("FAILED")).length, sent = all.filter(item => item.has("SENT") && !item.has("FAILED")).length;
  return { notSent: all.length - failed - sent, sent, failed, skipped: recorded.skipped };
}

/** Records a call to a customer about their due visit. */
export const logCall = (clientId: string, { seriesId, dueDate, outcome, note, by }: z.infer<typeof callRequest>): Promise<{ changed: number } | Failure> => written(async tx => {
  const items = [{ seriesId, dueDate }];
  await openCycles(tx, clientId, items);
  await tx.outreachEvent.create({ data: { cycleId: (await cycleRows(tx, items))(seriesId), kind: "CALL", outcome, note, createdBy: by } });
  return { changed: 1 };
});

/** Stops the reminders still to come. One without any, or stopped by someone else first, is left as it is. */
export const stopReminders = (clientId: string, { items, by }: z.infer<typeof stopRequest>): Promise<{ changed: number } | Failure> => written(async tx => {
  await holdSeries(tx, clientId, items.map(item => item.seriesId));
  const stopped = await tx.outreachCycle.updateManyAndReturn({ where: { series: { clientId }, OR: items.map(item => ({ seriesId: item.seriesId, dueDate: utcDay(item.dueDate) })), remindEveryDays: { not: null }, remindersStoppedAt: null }, data: { remindersStoppedAt: new Date() }, select: { id: true } });
  await tx.outreachEvent.createMany({ data: stopped.map(({ id }) => ({ cycleId: id, kind: "REMINDERS_STOPPED", createdBy: by })) });
  return { changed: stopped.length };
});

/**
 * Calls off notices that are still to go out, so their customers can be notified again later. One that went out, or was
 * called off by someone else first, is left as it is; when that is all of them, the request is refused.
 */
export const cancelSends = (clientId: string, { items, by }: z.infer<typeof cancelSendRequest>): Promise<{ changed: number } | Failure> => written(async tx => {
  await holdSeries(tx, clientId, items.map(item => item.seriesId));
  const cancelled = await tx.outreachMessage.updateManyAndReturn({ where: { status: "SCHEDULED", cycle: { series: { clientId }, OR: items.map(item => ({ seriesId: item.seriesId, dueDate: utcDay(item.dueDate) })) } },
    data: { status: "CANCELLED" }, select: { cycleId: true } });
  const cycles = [...new Set(cancelled.map(item => item.cycleId))];
  if (cycles.length === 0) throw new Refused(409, `${items.length === 1 ? "This notice" : "These notices"} already went out or ${items.length === 1 ? "was" : "were"} cancelled. Check the list.`);
  await tx.outreachEvent.createMany({ data: cycles.map(cycleId => ({ cycleId, kind: "SEND_CANCELLED", createdBy: by })) });
  return { changed: cycles.length };
});

/** Skips the due visit, so the next comes an interval later, or ends the recurring plan. A time reserved for it is given back. */
export const skipCycles = (clientId: string, { items, what, reason, note, by }: z.infer<typeof skipRequest>): Promise<{ changed: number } | Failure> => written(async tx => {
  await openCycles(tx, clientId, items);
  const cycleId = await cycleRows(tx, items), ids = items.map(item => item.seriesId), cycles = ids.map(cycleId);
  await tx.outreachCycle.updateMany({ where: { id: { in: cycles } }, data: { outcome: what === "PLAN" ? "ENDED" : "SKIPPED", reason, note, closedBy: by, closedAt: new Date() } });
  await tx.outreachMessage.updateMany({ where: { cycleId: { in: cycles }, status: "SCHEDULED" }, data: { status: "CANCELLED" } });
  if (what === "PLAN") await tx.recurringSeries.updateMany({ where: { id: { in: ids } }, data: { active: false } });
  else for (const dueDate of new Set(items.map(item => item.dueDate))) await tx.recurringSeries.updateMany({ where: { id: { in: items.filter(item => item.dueDate === dueDate).map(item => item.seriesId) } }, data: { skippedDue: utcDay(dueDate) } });
  await releaseOutdated(tx, ids);
  return { changed: items.length };
});

/** A due visit that can be booked now, with its customer and what its plan says of it. */
export const dueVisit = (clientId: string, item: CycleRef) => written(async tx => {
  const [open] = await openCycles(tx, clientId, [item]);
  if (open === undefined) throw new Refused(404, "A recurring work order is no longer there.");
  return { series: open.series, customer: open.customer, service: open.row.service.name };
});

/**
 * Takes a due visit's work order in and ties it to its due date, so the visit counts as booked everywhere. The same
 * request sent again gives the job it made. When someone booked the visit in between, the new job is cancelled again.
 */
export async function bookVisit(clientId: string, { seriesId, dueDate, by, order }: z.infer<typeof visitRequest>): Promise<{ jobId: string } | Failure> {
  const items = [{ seriesId, dueDate }];
  const repeated = await prisma.job.findUnique({ where: { bookingRequestId: order.requestId }, select: { id: true } });
  const checked = await written(async tx => {
    const [open] = await openCycles(tx, clientId, items, repeated?.id);
    if (open?.customer.accountNumber !== order.accountNumber) throw new Refused(409, "This visit is for another customer.");
    return { checked: true };
  });
  if ("error" in checked) return checked;
  const intake = await intakeJob(clientId, order);
  if ("refusal" in intake) return { status: intake.refusal.status, error: intake.refusal.body.error };
  const { id: jobId, orderNumber } = intake.job;
  const linked = await written(async tx => {
    const [open] = await openCycles(tx, clientId, items, jobId);
    if (open?.linked === true) return { jobId };
    const cycleId = (await cycleRows(tx, items))(seriesId);
    await tx.outreachCycle.update({ where: { id: cycleId }, data: { jobId } });
    await tx.outreachMessage.updateMany({ where: { cycleId, status: "SCHEDULED" }, data: { status: "CANCELLED" } });
    await tx.outreachEvent.create({ data: { cycleId, kind: "BOOKED", orderNumber, createdBy: by } });
    await tx.reservation.updateMany({ where: { seriesId, dueDate: utcDay(dueDate), status: "RESERVED" }, data: { status: "RELEASED" } });
    return { jobId };
  });
  if ("error" in linked) await prisma.job.updateMany({ where: { id: jobId, status: "PENDING" }, data: { status: "CANCELLED" } });
  return linked;
}

/** Saves what a service's notices say. The standard message is kept as none of its own, so it follows the portal's. */
export const saveMessage = (clientId: string, serviceId: string, { revision, ...message }: z.infer<typeof messageSave>): Promise<{ saved: true } | Failure> => written(async tx => {
  await tx.$queryRaw`SELECT 1 FROM service_catalog WHERE "clientId" = ${clientId} AND id = ${serviceId} FOR UPDATE`;
  const service = await tx.serviceCatalog.findFirst({ where: { id: serviceId, clientId }, select: { messageTemplate: true } });
  if (service === null) throw new Refused(404, "This service is no longer there.");
  if (messageRevision(messageOf(service.messageTemplate)) !== revision) throw new Refused(409, "This message was changed elsewhere. Load their changes, then save again.");
  if (messageRevision(message) === messageRevision(STANDARD_MESSAGE)) await tx.messageTemplate.deleteMany({ where: { serviceId } });
  else await tx.messageTemplate.upsert({ where: { serviceId }, update: { ...message, updatedAt: new Date() }, create: { ...message, serviceId, clientId } });
  return { saved: true };
});
