import { Prisma } from "@prisma/client";
import type { SeriesInput } from "./recurringContracts";
import { prisma } from "./prisma";
import { dayOf } from "./customerDataCore";
import { nextDue, type Recurrence } from "./recurringDemandCore";
import { NEVER, ownFields, planEnded, PREFERRED_TIMES, visitText, type PlanEnd, type PreferredTime, type VisitDetails } from "./recurringPlanCore";
import { suggestedMinutes } from "./reasonCodesCore";
import { Refused, written, type Failure } from "./refusedWrite";
import { CATEGORY_SELECT, REASON_CODE_SELECT, reasonCodeRef, type ReasonCodeRef } from "./reasonCodeCategories";

/**
 * A customer's recurring work orders: the series of the recurring demand page, as the customer's own pages show, add,
 * change and end them. A customer has at most one series for each first reason code, so an ended one is started again
 * in its place.
 */

type Db = Prisma.TransactionClient;
const utcDay = (value: string) => new Date(`${value}T00:00:00.000Z`);
/** What a save of the client's templates holds alone, and a save of a series shares. */
export const templateLock = (clientId: string) => `recurring-template:${clientId}`;

/** A recurring visit's reason codes, each with its category. */
const withCategory = { include: { category: { select: CATEGORY_SELECT } } } as const;
export const CODES_INCLUDE = { service: withCategory, reasonCodes: { include: { reasonCode: withCategory }, orderBy: { position: "asc" } } } as const satisfies Prisma.RecurringSeriesInclude;
export const SERIES_INCLUDE = { ...CODES_INCLUDE, template: { select: { id: true, name: true, active: true } },
  preferredTechnician: { select: { id: true, name: true, active: true } } } satisfies Prisma.RecurringSeriesInclude;
export type StoredSeries = Prisma.RecurringSeriesGetPayload<{ include: typeof SERIES_INCLUDE }>;

type SeriesDates = Pick<StoredSeries, "intervalUnit" | "intervalCount" | "startDate" | "lastVisitDate" | "skippedDue">;
export const recurrenceOf = (row: SeriesDates): Recurrence => ({ intervalUnit: row.intervalUnit, intervalCount: row.intervalCount, startDate: dayOf(row.startDate),
  lastVisitDate: row.lastVisitDate === null ? null : dayOf(row.lastVisitDate), skippedDue: row.skippedDue === null ? null : dayOf(row.skippedDue) });
export const endOf = (row: Pick<StoredSeries, "endDate" | "endAfterVisits" | "visitsDone">): PlanEnd => ({ endDate: row.endDate === null ? null : dayOf(row.endDate), endAfterVisits: row.endAfterVisits, visitsDone: row.visitsDone });
/** Whether a series still has a visit coming: nobody ended it, and neither did its own end. */
export const isRunning = (row: SeriesDates & Pick<StoredSeries, "active" | "endDate" | "endAfterVisits" | "visitsDone">): boolean => row.active && !planEnded(nextDue(recurrenceOf(row)), endOf(row));

function preferredTime(value: string | null): PreferredTime | null {
  if (value !== null && value !== "MORNING" && value !== "AFTERNOON") throw new Error(`${value} is not a time of day a visit can prefer`);
  return value;
}

/** A row's visit details, read alike from a template and a series. */
export function visitDetailsOf(row: { service: { code: string }; reasonCodes: readonly { reasonCode: { code: string } }[] } & Pick<StoredSeries, "workOrderType" | "durationMin" | "customerRequest" | "callFirst" | "showBalance" | "intervalUnit" | "intervalCount">): VisitDetails {
  return { workOrderType: row.workOrderType, reasonCodes: [row.service.code, ...row.reasonCodes.map(item => item.reasonCode.code)], durationMin: row.durationMin, customerRequest: row.customerRequest,
    callFirst: row.callFirst === true, showBalance: row.showBalance === true, intervalUnit: row.intervalUnit, intervalCount: row.intervalCount };
}

/** One of a customer's recurring work orders, as its row and its window show it. */
export interface CustomerSeries extends VisitDetails, PlanEnd {
  id: string;
  template: { id: string; name: string } | null;
  codes: ReasonCodeRef[];
  /** What a visit is planned to take; null when the codes give no usable time and none was allotted. */
  minutes: number | null;
  purchaseOrder: string | null;
  firstVisitDate: string;
  lastVisitDate: string | null;
  /** The due date last skipped, which the next one is counted from. */
  skippedDue: string | null;
  dueDate: string;
  running: boolean;
  preferredTechnician: { id: string; name: string } | null;
  preferredTime: PreferredTime | null;
  /** Everything the window can change, to tell a newer change when it is saved. */
  revision: string;
}

export function customerSeriesOf(row: StoredSeries): CustomerSeries {
  const codes = [row.service, ...row.reasonCodes.map(item => item.reasonCode)], details = visitDetailsOf(row), end = endOf(row), recurrence = recurrenceOf(row), time = preferredTime(row.preferredTime);
  return { id: row.id, ...details, ...end, template: row.template === null ? null : { id: row.template.id, name: row.template.name }, codes: codes.map(reasonCodeRef),
    minutes: row.durationMin ?? suggestedMinutes(codes), purchaseOrder: row.purchaseOrder, firstVisitDate: recurrence.startDate, lastVisitDate: recurrence.lastVisitDate, skippedDue: recurrence.skippedDue ?? null, dueDate: nextDue(recurrence), running: isRunning(row),
    preferredTechnician: row.preferredTechnician === null ? null : { id: row.preferredTechnician.id, name: row.preferredTechnician.name }, preferredTime: time,
    revision: JSON.stringify([row.active, row.templateId, visitText(details), row.purchaseOrder, recurrence.startDate, end.endDate, end.endAfterVisits, row.preferredTechnicianId, time]) };
}

/** The technician and time of day the customer prefers, "Lee Q, Morning"; null for neither. */
export const prefersText = ({ preferredTechnician, preferredTime: time }: Pick<CustomerSeries, "preferredTechnician" | "preferredTime">): string | null =>
  [preferredTechnician?.name, time === null ? undefined : PREFERRED_TIMES[time]].filter(Boolean).join(", ") || null;

/** A customer's recurring work orders: the running ones, next due first, then the ended. */
export async function customerSeries(clientId: string, accountId: string): Promise<CustomerSeries[]> {
  const rows = await prisma.recurringSeries.findMany({ where: { clientId, accountId }, include: SERIES_INCLUDE });
  return rows.map(customerSeriesOf).sort((a, b) => Number(b.running) - Number(a.running) || a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
}

/** The reason codes to choose from: the active ones, and any retired one that a recurring visit still has, named as such. */
export async function recurringCodes(clientId: string) {
  const rows = await prisma.serviceCatalog.findMany({ where: { clientId, OR: [{ active: true }, { recurringSeries: { some: {} } }, { recurringReasonCodes: { some: {} } }, { recurringTemplates: { some: {} } }, { recurringTemplateCodes: { some: {} } }] },
    orderBy: [{ active: "desc" }, { sortOrder: "asc" }, { name: "asc" }], select: { ...REASON_CODE_SELECT, estDurationMin: true, bufferPct: true, active: true } });
  return rows.map(({ active, estDurationMin, bufferPct, ...row }) => ({ ...reasonCodeRef({ ...row, name: active ? row.name : `${row.name}, retired` }), estDurationMin, bufferPct }));
}

/** What the recurring window offers: the templates, technicians, reason codes and work order types to choose from. */
export async function seriesChoices(clientId: string) {
  const [templates, technicians, types, codes] = await Promise.all([
    prisma.recurringTemplate.findMany({ where: { clientId, active: true }, orderBy: { name: "asc" }, include: { service: { select: { code: true } }, reasonCodes: { select: { reasonCode: { select: { code: true } } }, orderBy: { position: "asc" } } } }),
    prisma.technician.findMany({ where: { clientId, active: true }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true } }), workOrderTypes(clientId), recurringCodes(clientId)]);
  return { templates: templates.map(row => ({ id: row.id, name: row.name, ...visitDetailsOf(row) })), technicians, types, codes };
}
export type SeriesChoices = Awaited<ReturnType<typeof seriesChoices>>;

/** The work order types the client already uses, to suggest while one is typed. */
export async function workOrderTypes(clientId: string): Promise<string[]> {
  const [jobs, series, templates] = await Promise.all([
    prisma.job.findMany({ where: { customer: { clientId }, workOrderType: { not: null } }, distinct: ["workOrderType"], select: { workOrderType: true } }),
    prisma.recurringSeries.findMany({ where: { clientId, workOrderType: { not: null } }, distinct: ["workOrderType"], select: { workOrderType: true } }),
    prisma.recurringTemplate.findMany({ where: { clientId }, distinct: ["workOrderType"], select: { workOrderType: true } })]);
  return [...new Set([...jobs, ...series, ...templates].flatMap(row => row.workOrderType === null ? [] : [row.workOrderType]))].sort((a, b) => a.localeCompare(b));
}

/** The chosen codes' IDs in order. A retired code stays only where it already was. */
export async function reasonCodeIds(tx: Db, clientId: string, codes: readonly string[], kept: readonly string[]): Promise<{ first: string; extra: { position: number; reasonCodeId: string }[] }> {
  const known = await tx.serviceCatalog.findMany({ where: { clientId, code: { in: [...codes] } }, select: { id: true, code: true, active: true } });
  const [first, ...rest] = codes.map(code => {
    const found = known.find(item => item.code === code && (item.active || kept.includes(item.code)));
    if (found === undefined) throw new Refused(409, `Reason code ${code} is no longer offered. Choose another.`);
    return found.id;
  });
  if (first === undefined) throw new Refused(400, "Choose a reason code.");
  return { first, extra: rest.map((reasonCodeId, index) => ({ position: index + 2, reasonCodeId })) };
}

/** Gives back times still reserved for a due date these series no longer have. A booked time has its work order and stays. */
export async function releaseOutdated(tx: Db, seriesIds: readonly string[]) {
  const rows = await tx.recurringSeries.findMany({ where: { id: { in: [...seriesIds] } }, include: { reservations: { where: { status: "RESERVED" }, select: { id: true, dueDate: true } } } });
  const outdated = rows.flatMap(row => { const due = isRunning(row) ? nextDue(recurrenceOf(row)) : null; return row.reservations.filter(item => dayOf(item.dueDate) !== due).map(item => item.id); });
  if (outdated.length > 0) await tx.reservation.updateMany({ where: { id: { in: outdated }, status: "RESERVED" }, data: { status: "RELEASED" } });
}

/** Opens a due date again that was skipped, ended or visited before, when a plan is set back to it. */
const reopenCycle = async (tx: Db, seriesId: string, dueDate: string) => {
  const cycle = { seriesId, dueDate: utcDay(dueDate) };
  await tx.outreachCycle.updateMany({ where: { ...cycle, outcome: { not: null } }, data: { outcome: null, reason: null, note: null, closedBy: null, closedAt: null } });
  await tx.outreachCycle.updateMany({ where: { ...cycle, job: { status: "COMPLETED" } }, data: { jobId: null } });
};

const CHANGED = "This recurring work order was changed elsewhere. Load their changes, then save again.";

/** Adds a customer's recurring work order (`seriesId` null), or changes one. */
export const saveSeries = (clientId: string, accountNumber: string, seriesId: string | null, input: SeriesInput): Promise<{ id: string; dueDate: string } | Failure> => written(async tx => {
  // The templates stay as they are read here, two people cannot add the same service at once, and a visit finalized
  // meanwhile waits, so its date is not written over.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${templateLock(clientId)}))`;
  await tx.$queryRaw`SELECT 1 FROM account WHERE "clientId" = ${clientId} AND "accountNumber" = ${accountNumber} FOR UPDATE`;
  await tx.$queryRaw`SELECT 1 FROM recurring_series s JOIN account a ON a.id = s."accountId" WHERE a."clientId" = ${clientId} AND a."accountNumber" = ${accountNumber} ORDER BY s.id FOR UPDATE OF s`;
  const account = await tx.account.findUnique({ where: { clientId_accountNumber: { clientId, accountNumber } }, select: { id: true } });
  if (account === null) throw new Refused(404, "There is no such account for this dealership.");
  const existing = seriesId === null ? null : await tx.recurringSeries.findFirst({ where: { id: seriesId, accountId: account.id }, include: SERIES_INCLUDE });
  if (seriesId !== null && existing === null) throw new Refused(404, "This recurring work order is no longer there.");
  const before = existing === null ? null : customerSeriesOf(existing);
  if (before !== null && before.revision !== input.revision) throw new Refused(409, CHANGED);
  if (before?.running === false) throw new Refused(409, "This recurring work order has ended. Create a new one to start it again.");

  const { templateId, reasonCodes, firstVisitDate, endDate, endAfterVisits, preferredTechnicianId, preferredTime: time, purchaseOrder, revision: _seen, ...rest } = input;
  const template = templateId === null ? null : await tx.recurringTemplate.findFirst({ where: { id: templateId, clientId }, include: { service: { select: { code: true } }, reasonCodes: { select: { reasonCode: { select: { code: true } } }, orderBy: { position: "asc" } } } });
  if (templateId !== null && (template === null || (!template.active && existing?.templateId !== templateId))) throw new Refused(409, "That template is no longer offered. Choose another.");
  if (preferredTechnicianId !== null && preferredTechnicianId !== existing?.preferredTechnicianId
    && await tx.technician.findFirst({ where: { id: preferredTechnicianId, clientId, active: true }, select: { id: true } }) === null) throw new Refused(409, "That technician is no longer active. Choose another.");

  const codes = await reasonCodeIds(tx, clientId, reasonCodes, before?.reasonCodes ?? []);
  const same = await tx.recurringSeries.findUnique({ where: { accountId_serviceId: { accountId: account.id, serviceId: codes.first } }, include: SERIES_INCLUDE });
  if (same !== null && same.id !== seriesId) {
    if (isRunning(same)) throw new Refused(409, `This customer already has a recurring work order for ${same.service.code} ${same.service.name}. Change that one, or choose another first reason code.`);
    if (existing !== null) throw new Refused(409, `This customer had a recurring work order for ${same.service.code} ${same.service.name} that ended. Create a new one for it, and end this one.`);
  }

  const lastVisitDate = before?.lastVisitDate ?? null, startDate = lastVisitDate === null || before === null ? firstVisitDate : before.firstVisitDate;
  const visitsDone = endAfterVisits === null ? null : before?.visitsDone ?? 0;
  // A skip stands until the first visit's date is set again; a plan started again has none.
  const skippedDue = before !== null && startDate === before.firstVisitDate ? before.skippedDue : null;
  const dueDate = nextDue({ intervalUnit: rest.intervalUnit, intervalCount: rest.intervalCount, startDate, lastVisitDate, skippedDue });
  if (visitsDone !== null && endAfterVisits !== null && visitsDone >= endAfterVisits) throw new Refused(400, `${visitsDone} of its visits are already done. Give a larger number, or end the plan.`);
  if (planEnded(dueDate, { ...NEVER, endDate })) throw new Refused(400, before === null ? "The end date is before the first visit." : "The end date is before the next visit is due. Give a later date, or end the plan.");

  const data = { ...rest, templateId, ownFields: template === null ? [] : ownFields(visitDetailsOf(template), { ...rest, reasonCodes }), serviceId: codes.first, purchaseOrder, startDate: utcDay(startDate),
    lastVisitDate: lastVisitDate === null ? null : utcDay(lastVisitDate), skippedDue: skippedDue === null ? null : utcDay(skippedDue), endDate: endDate === null ? null : utcDay(endDate), endAfterVisits, visitsDone, preferredTechnicianId, preferredTime: time, active: true };
  const target = existing ?? same;
  if (target !== null) await tx.recurringReasonCode.deleteMany({ where: { seriesId: target.id } });
  const saved = target === null ? await tx.recurringSeries.create({ data: { ...data, clientId, accountId: account.id, reasonCodes: { create: codes.extra } } })
    : await tx.recurringSeries.update({ where: { id: target.id }, data: { ...data, reasonCodes: { create: codes.extra } } });
  await releaseOutdated(tx, [saved.id]);
  await reopenCycle(tx, saved.id, dueDate);
  return { id: saved.id, dueDate };
});

/** Ends a customer's recurring work order: no more visits come due, and a time only reserved for it is given back. */
export const endSeries = (clientId: string, accountNumber: string, seriesId: string): Promise<{ ended: true } | Failure> => written(async tx => {
  const { count } = await tx.recurringSeries.updateMany({ where: { id: seriesId, clientId, account: { accountNumber } }, data: { active: false } });
  if (count === 0) throw new Refused(404, "This recurring work order is no longer there.");
  await releaseOutdated(tx, [seriesId]);
  return { ended: true };
});
