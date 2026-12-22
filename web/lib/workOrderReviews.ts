import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "./prisma";
import { dayOf } from "./customerDataCore";
import { productChoices } from "./customerDeliveries";
import { shapeWorkOrder, VISIT_INCLUDE, type CustomerWorkOrder } from "./customers";
import { formatTimeRange } from "./date";
import { parseItemPrice, parseQuantity } from "./deliveryCore";
import { centsToDecimal } from "./moneyCore";
import { nextDue } from "./recurringDemandCore";
import { afterVisit, planEnded } from "./recurringPlanCore";
import { endOf, isRunning, recurrenceOf, releaseOutdated } from "./recurringSeries";
import { Refused, written, type Failure } from "./refusedWrite";
import type { reviewFinalize, reviewSave } from "./reviewContracts";
import type { CodeRef } from "./reasonCodeCategories";
import { minuteOfDay } from "./workOrdersDayCore";
import { chargeAmounts, clockMinutes, clockText, dueAfterVisit, PAGE_SIZE, pageCount, priceText, quantityText, storedDraft, type ArchiveFilter, type ReviewDraft } from "./workOrderReviewCore";

/**
 * Visits after their time has passed: the outstanding ones waiting for a review, the archive of finalized ones, and
 * the review itself. A review is kept in the portal only; WaterFlex is not told of it, nor billed for its charges.
 */

type Db = Prisma.TransactionClient;
const fullName = ({ firstName, lastName }: { firstName: string; lastName: string }) => `${firstName} ${lastName}`;

/** One work order in the outstanding list or the archive. */
export interface ListedWorkOrder extends CustomerWorkOrder {
  customer: string;
  /** Null for a customer booked from a typed address, who has no account and so no customer pages. */
  accountNumber: string | null;
  /** Someone has started its review. */
  reviewed: boolean;
}

const LIST_INCLUDE = { ...VISIT_INCLUDE, customer: { select: { firstName: true, lastName: true, account: { select: { accountNumber: true } } } } } satisfies Prisma.JobInclude;
const listed = (job: Prisma.JobGetPayload<{ include: typeof LIST_INCLUDE }>, zone: string): ListedWorkOrder => ({ ...shapeWorkOrder(job, zone), reviewed: job.review !== null,
  customer: fullName(job.customer), accountNumber: job.customer.account?.accountNumber ?? null });

/** Booked visits whose planned time is over and that nobody has finalized. */
const outstanding = (clientId: string, now: Date) => ({ customer: { clientId }, status: "SCHEDULED", appointment: { is: { cancelledAt: null, plannedEnd: { lte: now } } } }) satisfies Prisma.JobWhereInput;

export interface WorkOrderPage { orders: ListedWorkOrder[]; total: number; page: number; pages: number }
/** One page of a list; a page past the end, as after the last one on it was finalized, is the last. */
async function listPage(where: Prisma.JobWhereInput, orderBy: Prisma.JobOrderByWithRelationInput[], asked: number, zone: string): Promise<WorkOrderPage> {
  const total = await prisma.job.count({ where }), pages = pageCount(total), page = Math.min(asked, pages);
  const jobs = await prisma.job.findMany({ where, include: LIST_INCLUDE, orderBy, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE });
  return { orders: jobs.map(job => listed(job, zone)), total, page, pages };
}

/** When the next booked visit's planned time is over, so an open list can add it then: no write announces that. */
export async function nextOutstandingAt(clientId: string, now: Date): Promise<string | null> {
  const next = await prisma.appointment.findFirst({ where: { cancelledAt: null, plannedEnd: { gt: now }, job: { status: "SCHEDULED", customer: { clientId } } }, orderBy: { plannedEnd: "asc" }, select: { plannedEnd: true } });
  return next === null ? null : next.plannedEnd.toISOString();
}

/** The outstanding visits, the longest waiting first. */
export const outstandingWorkOrders = (clientId: string, zone: string, page: number, now: Date): Promise<WorkOrderPage> =>
  listPage(outstanding(clientId, now), [{ appointment: { plannedStart: "asc" } }, { orderNumber: "asc" }], page, zone);

const archived = (clientId: string, filter: ArchiveFilter) => {
  const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
  return { customer: { clientId }, status: "COMPLETED", ...(filter.type === null ? {} : { workOrderType: filter.type }),
    appointment: { is: { cancelledAt: null, ...(filter.technician === null ? {} : { technicianId: filter.technician }),
      serviceDate: { ...(filter.from === null ? {} : { gte: day(filter.from) }), ...(filter.to === null ? {} : { lte: day(filter.to) }) } } } } satisfies Prisma.JobWhereInput;
};
const LATEST_FIRST: Prisma.JobOrderByWithRelationInput[] = [{ appointment: { plannedStart: "desc" } }, { orderNumber: "desc" }];

/** Finalized work orders, the latest visit first. */
export const archivedWorkOrders = (clientId: string, zone: string, filter: ArchiveFilter, page: number): Promise<WorkOrderPage> =>
  listPage(archived(clientId, filter), LATEST_FIRST, page, zone);
/** Every one that matches, for the export. */
export async function allArchived(clientId: string, zone: string, filter: ArchiveFilter): Promise<ListedWorkOrder[]> {
  return (await prisma.job.findMany({ where: archived(clientId, filter), include: LIST_INCLUDE, orderBy: LATEST_FIRST })).map(job => listed(job, zone));
}

/** What the archive can be narrowed to: the technicians and types its work orders have. */
export async function archiveChoices(clientId: string) {
  const all = archived(clientId, { technician: null, type: null, from: null, to: null });
  const [technicians, types] = await Promise.all([
    prisma.technician.findMany({ where: { clientId, appointments: { some: { cancelledAt: null, job: { status: "COMPLETED" } } } }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true } }),
    prisma.job.findMany({ where: { ...all, workOrderType: { not: null } }, distinct: ["workOrderType"], orderBy: { workOrderType: "asc" }, select: { workOrderType: true } })]);
  return { technicians, types: types.flatMap(row => row.workOrderType === null ? [] : [row.workOrderType]) };
}

/** A visit's recurring services: what the customer has on a schedule, and when each is next due if this visit counts for it; null when it would be the plan's last. */
export interface CountedSeries { id: string; name: string; dueDate: string; nextDue: string | null }
async function countedSeries(db: Db, clientId: string, jobId: string, visitDate: string): Promise<CountedSeries[]> {
  const job = await db.job.findUniqueOrThrow({ where: { id: jobId }, select: { serviceId: true, reasonCodes: { select: { reasonCodeId: true } }, reservation: { select: { seriesId: true } }, customer: { select: { accountId: true } } } });
  const { accountId } = job.customer;
  if (accountId === null) return [];
  const codes = [job.serviceId, ...job.reasonCodes.map(item => item.reasonCodeId)];
  const rows = await db.recurringSeries.findMany({ where: { clientId, accountId, active: true, OR: [{ serviceId: { in: codes } }, { outreachCycles: { some: { jobId } } }, ...(job.reservation === null ? [] : [{ id: job.reservation.seriesId }])] },
    orderBy: { startDate: "asc" }, include: { service: { select: { code: true, name: true } } } });
  return rows.flatMap(row => {
    const recurrence = recurrenceOf(row), next = dueAfterVisit(recurrence, visitDate);
    if (next === null || !isRunning(row)) return [];
    return [{ id: row.id, name: `${row.service.code} ${row.service.name}`, dueDate: nextDue(recurrence), nextDue: planEnded(next, afterVisit(endOf(row))) ? null : next }];
  });
}

const REVIEW_INCLUDE = { results: { orderBy: { position: "asc" }, include: { resultCode: { select: { code: true, name: true } } } }, equipment: { orderBy: { position: "asc" } }, charges: { orderBy: { position: "asc" } } } satisfies Prisma.WorkOrderReviewInclude;
type StoredReview = Prisma.WorkOrderReviewGetPayload<{ include: typeof REVIEW_INCLUDE }>;

function draftOf(review: StoredReview): ReviewDraft {
  if ((review.startMin === null) !== (review.endMin === null)) throw new Error(`Review ${review.jobId} has only half of its times`);
  return storedDraft({ start: review.startMin === null ? "" : clockText(review.startMin), end: review.endMin === null ? "" : clockText(review.endMin),
    resultCodes: review.results.map(row => row.resultCode.code), notes: review.notes ?? "",
    equipment: review.equipment.map(row => ({ equipmentId: row.equipmentId ?? "", description: row.description, condition: row.condition ?? "", purchaseDate: row.purchaseDate === null ? "" : dayOf(row.purchaseDate),
      price: row.price?.toFixed(2) ?? "", warranty: row.warranty ?? "", vendorInvoiceNumber: row.vendorInvoiceNumber ?? "" })),
    charges: review.charges.map(row => ({ productId: row.productId ?? "", description: row.description, quantity: quantityText(row.quantity.toFixed(2)), unitPrice: priceText(row.unitPrice.toFixed(4)) })) });
}

/** Everything the review window needs for one visit. */
export async function openReview(clientId: string, orderNumber: number, zone: string, now: Date) {
  const job = await prisma.job.findFirst({ where: { ...outstanding(clientId, now), orderNumber }, include: { ...LIST_INCLUDE, review: { include: REVIEW_INCLUDE }, customer: { select: { firstName: true, lastName: true, accountId: true, account: { select: { accountNumber: true } } } } } });
  const visit = job?.appointment ?? null;
  if (job === null || visit === null) return null;
  const { accountId, account } = job.customer, visitDate = dayOf(visit.serviceDate), shaped = shapeWorkOrder(job, zone);
  const draft = job.review === null ? null : draftOf(job.review);
  const [resultCodes, equipment, { products, taxExempt }, series] = await Promise.all([
    prisma.resultCode.findMany({ where: { clientId, OR: [{ active: true }, { code: { in: draft?.resultCodes ?? [] } }] }, orderBy: [{ name: "asc" }, { code: "asc" }], select: { code: true, name: true } }),
    accountId === null ? [] : prisma.equipment.findMany({ where: { clientId, accountId }, orderBy: [{ description: "asc" }, { externalId: "asc" }], select: { id: true, description: true, serialNumber: true, condition: true } }),
    productChoices(clientId, accountId), countedSeries(prisma, clientId, job.id, visitDate)]);
  return { jobId: job.id, orderNumber: job.orderNumber, version: job.review?.version ?? 0, draft, customer: fullName(job.customer), accountNumber: account?.accountNumber ?? null,
    visitDate, technician: visit.technician.name, plannedText: formatTimeRange(visit.plannedStart.toISOString(), visit.plannedEnd.toISOString(), zone, "en-US"),
    planned: { start: clockText(minuteOfDay(visit.plannedStart.toISOString(), zone)), end: clockText(minuteOfDay(visit.plannedEnd.toISOString(), zone)) },
    metroId: shaped.visit?.metroId ?? null, reasonCodes: shaped.workOrder.reasonCodes, resultCodes, equipment, products, taxExempt, series };
}
export type OpenReview = NonNullable<Awaited<ReturnType<typeof openReview>>>;

/** Why a work order asked for by number is not outstanding, in a sentence, for a window it closed under. */
export async function notOutstanding(clientId: string, orderNumber: number): Promise<string> {
  const job = await prisma.job.findFirst({ where: { orderNumber, customer: { clientId } }, select: { status: true, review: { select: { finalizedBy: true } } } });
  if (job === null) return `This dealership has no work order ${orderNumber}.`;
  if (job.status === "COMPLETED") return `Work order ${orderNumber} was finalized${job.review?.finalizedBy == null ? "" : ` by ${job.review.finalizedBy}`}.`;
  return job.status === "CANCELLED" ? `Work order ${orderNumber} was cancelled.` : `Work order ${orderNumber} has no visit waiting for a review.`;
}

const STALE = "This review was changed elsewhere. Load their changes, then save again.";

/** Writes the whole review over the version it was read at. The job is locked, so two saves, or a save and a finalize, take turns. */
async function writeReview(tx: Db, clientId: string, jobId: string, { version, draft: given }: z.infer<typeof reviewSave>, now: Date) {
  await tx.$queryRaw`SELECT 1 FROM job WHERE id = ${jobId} FOR UPDATE`;
  const job = await tx.job.findFirst({ where: { id: jobId, customer: { clientId } }, select: { status: true, orderNumber: true, customer: { select: { accountId: true } },
    appointment: { select: { serviceDate: true, plannedEnd: true, cancelledAt: true } }, review: { select: { version: true, results: { select: { resultCodeId: true } } } } } });
  if (job === null) throw new Refused(404, "Work order not found.");
  if (job.status === "COMPLETED") throw new Refused(409, `Work order ${job.orderNumber} was already finalized.`);
  if (job.status !== "SCHEDULED" || job.appointment === null || job.appointment.cancelledAt !== null) throw new Refused(409, `Work order ${job.orderNumber} is no longer on the schedule.`);
  if (job.appointment.plannedEnd > now) throw new Refused(409, "This visit's planned time has not passed yet.");
  if ((job.review?.version ?? 0) !== version) throw new Refused(409, STALE);

  const draft = storedDraft(given), codes = draft.resultCodes.filter(code => code !== "");
  const known = await tx.resultCode.findMany({ where: { clientId, code: { in: codes } }, select: { id: true, code: true, active: true } });
  // A code retired since it was chosen stays with the review that already has it.
  const kept = new Set(job.review?.results.map(row => row.resultCodeId));
  const results = codes.map((code, index) => {
    const found = known.find(item => item.code === code && (item.active || kept.has(item.id)));
    if (found === undefined) throw new Refused(409, `Result code ${code} is no longer offered. Choose another.`);
    return { jobId, position: index + 1, resultCodeId: found.id };
  });
  const { accountId } = job.customer, equipmentIds = draft.equipment.flatMap(row => row.equipmentId === "" ? [] : [row.equipmentId]), productIds = draft.charges.flatMap(row => row.productId === "" ? [] : [row.productId]);
  const [owned, products, billing] = await Promise.all([
    accountId === null ? [] : tx.equipment.findMany({ where: { clientId, accountId, id: { in: equipmentIds } }, select: { id: true } }),
    tx.product.findMany({ where: { clientId, id: { in: productIds } }, select: { id: true, taxable: true } }),
    accountId === null ? null : tx.accountBilling.findUnique({ where: { accountId }, select: { taxExempt: true } })]);
  if (equipmentIds.some(id => !owned.some(row => row.id === id))) throw new Refused(409, "This customer's equipment changed. Choose it again.");
  if (productIds.some(id => !products.some(row => row.id === id))) throw new Refused(409, "A product is no longer sold. Choose another.");

  const fields = { startMin: clockMinutes(draft.start), endMin: clockMinutes(draft.end), notes: draft.notes === "" ? null : draft.notes, version: version + 1, updatedAt: now };
  await tx.workOrderReview.upsert({ where: { jobId }, create: { jobId, ...fields }, update: fields });
  await tx.workOrderResult.deleteMany({ where: { jobId } });
  await tx.workOrderEquipment.deleteMany({ where: { jobId } });
  await tx.workOrderCharge.deleteMany({ where: { jobId } });
  const orNull = (value: string) => value === "" ? null : value;
  await tx.workOrderResult.createMany({ data: results });
  await tx.workOrderEquipment.createMany({ data: draft.equipment.map((row, index) => ({ jobId, position: index + 1, equipmentId: orNull(row.equipmentId), description: row.description, condition: orNull(row.condition),
    purchaseDate: row.purchaseDate === "" ? null : new Date(`${row.purchaseDate}T00:00:00.000Z`), price: orNull(row.price), warranty: orNull(row.warranty), vendorInvoiceNumber: orNull(row.vendorInvoiceNumber) })) });
  await tx.workOrderCharge.createMany({ data: draft.charges.map((row, index) => {
    const quantity = parseQuantity(row.quantity), unitPrice = parseItemPrice(row.unitPrice);
    const amounts = chargeAmounts(row, billing?.taxExempt === true || products.find(product => product.id === row.productId)?.taxable === false);
    if (quantity === null || unitPrice === null || amounts === null) throw new Refused(400, "Give each charge a quantity and a unit price.");
    return { jobId, position: index + 1, productId: orNull(row.productId), description: row.description, quantity, unitPrice, extendedPrice: centsToDecimal(amounts.extended), tax: amounts.tax === null ? null : centsToDecimal(amounts.tax) };
  }) });
  return { orderNumber: job.orderNumber, version: version + 1, visitDate: dayOf(job.appointment.serviceDate) };
}

/** Saves a review as a draft, between its steps. */
export const saveReview = (clientId: string, jobId: string, input: z.infer<typeof reviewSave>, now: Date): Promise<{ version: number } | Failure> =>
  written(async tx => ({ version: (await writeReview(tx, clientId, jobId, input, now)).version }));

/**
 * Saves the review and completes its work order: the job moves to the archive, and each recurring series the visit
 * counts for has it as its last visit, so its next one is due from this day. All of it happens or none does. The
 * technician's day is not marked changed, so a plan already made for it stays valid.
 */
/**
 * Records a finished visit on the due dates it is counted for, for the outreach page's Completed tab. A due date with
 * another visit still booked keeps that one. A series it is not counted for is still due, so it lets go of this visit.
 */
async function recordVisit(tx: Db, jobId: string, counted: readonly CountedSeries[]) {
  const uncounted = { jobId, seriesId: { notIn: counted.map(series => series.id) } };
  await tx.outreachCycle.updateMany({ where: uncounted, data: { jobId: null } });
  await tx.reservation.updateMany({ where: uncounted, data: { status: "RELEASED", jobId: null } });
  for (const { id: seriesId, dueDate } of counted) {
    if (await tx.outreachCycle.count({ where: { seriesId, jobId } }) > 0) continue;
    const due = { seriesId, dueDate: new Date(`${dueDate}T00:00:00.000Z`) };
    await tx.outreachCycle.createMany({ data: [due], skipDuplicates: true });
    await tx.outreachCycle.updateMany({ where: { ...due, OR: [{ jobId: null }, { job: { status: "CANCELLED" } }] }, data: { jobId } });
  }
}

export const finalizeReview = (clientId: string, jobId: string, { finalizedBy, seriesIds, ...review }: z.infer<typeof reviewFinalize>, now: Date): Promise<{ orderNumber: number } | Failure> => written(async tx => {
  const { orderNumber, visitDate } = await writeReview(tx, clientId, jobId, review, now);
  const offered = await countedSeries(tx, clientId, jobId, visitDate);
  if (seriesIds.some(id => !offered.some(series => series.id === id))) throw new Refused(409, "This customer's recurring visits changed elsewhere. Check them, then finalize again.");
  await recordVisit(tx, jobId, offered.filter(series => seriesIds.includes(series.id)));
  await tx.recurringSeries.updateMany({ where: { clientId, id: { in: seriesIds } }, data: { lastVisitDate: new Date(`${visitDate}T00:00:00.000Z`) } });
  await tx.recurringSeries.updateMany({ where: { clientId, id: { in: seriesIds }, visitsDone: { not: null } }, data: { visitsDone: { increment: 1 } } });
  await releaseOutdated(tx, seriesIds);
  await tx.workOrderReview.update({ where: { jobId }, data: { finalizedAt: now, finalizedBy } });
  await tx.job.update({ where: { id: jobId }, data: { status: "COMPLETED" } });
  return { orderNumber };
});

export interface FinishedReview { start: number | null; end: number | null; notes: string | null; finalizedBy: string | null; finalizedAt: Date | null; results: CodeRef[]; equipment: StoredReview["equipment"]; charges: StoredReview["charges"] }
/** What a finalized work order's review says; null for one completed without a review. */
export async function finishedReview(clientId: string, jobId: string): Promise<FinishedReview | null> {
  const review = await prisma.workOrderReview.findFirst({ where: { jobId, finalizedAt: { not: null }, job: { customer: { clientId } } }, include: REVIEW_INCLUDE });
  return review === null ? null : { start: review.startMin, end: review.endMin, notes: review.notes, finalizedBy: review.finalizedBy, finalizedAt: review.finalizedAt,
    results: review.results.map(row => row.resultCode), equipment: review.equipment, charges: review.charges };
}
