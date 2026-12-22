import { Prisma } from "@prisma/client";
import { clientTimeZone } from "./clientTimeZone";
import type { z } from "zod";
import type { categoryChange, needsQualifying, reasonCodeChange, reasonCodeCreate } from "./contracts";
import { todayInTz } from "./date";
import { nextColor, categoryColor, type CategoryColor } from "./categoryColors";
import { byOrder, planMove, UNCATEGORIZED } from "./reasonCodeCategories";
import { catalogCodes, closeQualifications, heldQualifications, lockQualifications } from "./reasonCodeQualifications";
import { Refused, written, type Failure } from "./refusedWrite";

/** A client's reason code categories and the codes in them, as Settings and the import change them. */

type Tx = Prisma.TransactionClient;
export type BookedVisit = z.infer<typeof needsQualifying>["visits"][number];

/** A move that would leave booked visits with technicians not qualified for them. Nothing of it is saved. */
export class VisitsNeedQualifying extends Error {
  constructor(readonly visits: BookedVisit[]) { super("Booked visits would have a technician who is not qualified for them."); }
}

const taken = (name: string) => new Refused(409, `There is already a category named ${name}.`);

/** A name no other category of the client has, whatever its capitals, and not the one codes in no category are shown under. */
async function nameIsFree(tx: Tx, clientId: string, name: string, id: string | null): Promise<void> {
  if (name.toLowerCase() === UNCATEGORIZED.toLowerCase()) throw new Refused(400, `${UNCATEGORIZED} is what codes without a category are called. Choose another name.`);
  const same = await tx.reasonCodeCategory.findFirst({ where: { clientId, name: { equals: name, mode: "insensitive" }, ...(id === null ? {} : { id: { not: id } }) }, select: { name: true } });
  if (same !== null) throw taken(same.name);
}

async function ownCategory(tx: Tx, clientId: string, id: string) {
  const category = await tx.reasonCodeCategory.findFirst({ where: { clientId, id } });
  if (category === null) throw new Refused(404, "This category was deleted elsewhere.");
  return category;
}

/** Adds a category after the others. Without a color it takes one the client uses least. */
export async function addCategoryIn(tx: Tx, clientId: string, name: string, color: CategoryColor | null): Promise<{ id: string }> {
  await nameIsFree(tx, clientId, name, null);
  const others = await tx.reasonCodeCategory.findMany({ where: { clientId }, select: { color: true, sortOrder: true } });
  return tx.reasonCodeCategory.create({ data: { clientId, name, color: color ?? nextColor(others.map(item => categoryColor(item.color))),
    sortOrder: others.reduce((last, item) => Math.max(last, item.sortOrder), -1) + 1 }, select: { id: true } });
}

export const addCategory = (clientId: string, name: string, color: CategoryColor): Promise<{ id: string } | Failure> => written(async tx => {
  await lockQualifications(tx, clientId);
  return addCategoryIn(tx, clientId, name, color);
});

/** Renames or recolors a category, unless someone changed it since `was` was read. */
export const changeCategory = (clientId: string, id: string, { name, color, was }: z.infer<typeof categoryChange>): Promise<{ id: string } | Failure> => written(async tx => {
  await lockQualifications(tx, clientId);
  const category = await ownCategory(tx, clientId, id);
  if (category.name !== was.name || category.color !== was.color) throw new Refused(409, `${category.name} was changed elsewhere. Load the changes, then save again.`);
  await nameIsFree(tx, clientId, name, id);
  await tx.reasonCodeCategory.update({ where: { id }, data: { name, color } });
  return { id };
});

/** Moves a category one place up or down, from where it stands now. At the end of the list it stays. */
export const shiftCategory = (clientId: string, id: string, by: -1 | 1): Promise<{ id: string } | Failure> => written(async tx => {
  await lockQualifications(tx, clientId);
  await ownCategory(tx, clientId, id);
  const order = (await tx.reasonCodeCategory.findMany({ where: { clientId }, select: { id: true, name: true, sortOrder: true } })).sort(byOrder);
  const from = order.findIndex(item => item.id === id), moved = order[from], other = order[from + by];
  if (moved === undefined || other === undefined) return { id };
  order[from] = other; order[from + by] = moved;
  for (const [place, item] of order.entries()) if (item.sortOrder !== place) await tx.reasonCodeCategory.update({ where: { id: item.id }, data: { sortOrder: place } });
  return { id };
});

/** Deletes a category no code is in, retired codes included. */
export const deleteCategory = (clientId: string, id: string): Promise<{ id: string } | Failure> => written(async tx => {
  await lockQualifications(tx, clientId);
  const category = await ownCategory(tx, clientId, id), codes = await tx.serviceCatalog.count({ where: { clientId, categoryId: id } });
  if (codes > 0) throw new Refused(409, `${category.name} still has ${codes} reason ${codes === 1 ? "code" : "codes"}. Move ${codes === 1 ? "it" : "them"} to another category first.`);
  await tx.reasonCodeCategory.delete({ where: { id } });
  return { id };
});

/**
 * Puts codes in a category, or in none, with the technicians who go with it (planMove). A booked visit never loses its
 * qualified technician: unless each such technician is in `qualify`, the move is refused with the visits
 * (VisitsNeedQualifying), and those in it are qualified for the whole category. The client's qualifications are locked.
 */
export async function moveCodesIn(tx: Tx, clientId: string, codes: readonly string[], categoryId: string | null, qualify: readonly string[]): Promise<{ moved: number }> {
  if (categoryId !== null) await ownCategory(tx, clientId, categoryId);
  // The technicians too, as a booking or a change of one technician's qualifications locks them.
  await tx.$queryRaw`SELECT id FROM technician WHERE "clientId" = ${clientId} ORDER BY id FOR UPDATE`;
  const [catalog, held] = await Promise.all([catalogCodes(tx, clientId), heldQualifications(tx, clientId)]);
  const ids = codes.map(code => {
    const found = catalog.find(item => item.code === code);
    if (found === undefined) throw new Refused(404, `There is no reason code ${code}.`);
    return found.id;
  });
  const needed = await visitsLosing(tx, clientId, planMove(catalog, held, ids, categoryId, []).lost);
  if (needed.some(visit => !qualify.includes(visit.technicianId))) throw new VisitsNeedQualifying(needed);
  const { moving, gained, lost } = planMove(catalog, held, ids, categoryId, [...new Set(needed.map(visit => visit.technicianId))]);
  if (moving.length === 0) return { moved: 0 };
  await tx.serviceCatalog.updateMany({ where: { clientId, id: { in: moving } }, data: { categoryId } });
  if (lost.length > 0) await tx.technicianQualification.deleteMany({ where: { OR: lost } });
  if (gained.length > 0) await tx.technicianQualification.createMany({ data: gained, skipDuplicates: true });
  return { moved: moving.length };
}

/** The visits still to be made whose technician is about to lose the visit's reason code, soonest first. */
async function visitsLosing(tx: Tx, clientId: string, lost: ReadonlyArray<{ technicianId: string; serviceId: string }>): Promise<BookedVisit[]> {
  if (lost.length === 0) return [];
  const zone = await clientTimeZone(clientId, tx);
  if (zone === null) return [];
  const rows = await tx.appointment.findMany({ orderBy: [{ plannedStart: "asc" }, { id: "asc" }],
    where: { cancelledAt: null, serviceDate: { gte: new Date(`${todayInTz(zone)}T00:00:00.000Z`) }, OR: lost.map(({ technicianId, serviceId }) => ({ technicianId, job: { serviceId, status: "SCHEDULED" } })) },
    select: { serviceDate: true, technician: { select: { id: true, name: true } }, job: { select: { orderNumber: true, customer: { select: { firstName: true, lastName: true } }, service: { select: { code: true, name: true } } } } } });
  return rows.map(({ serviceDate, technician, job }) => ({ orderNumber: job.orderNumber, customer: `${job.customer.firstName} ${job.customer.lastName}`.trim(), date: serviceDate.toISOString().slice(0, 10),
    technicianId: technician.id, technicianName: technician.name, code: job.service.code, codeName: job.service.name }));
}

/** Moves codes from Settings, all of them or none. */
export const moveCodes = (clientId: string, codes: readonly string[], categoryId: string | null, qualify: readonly string[]): Promise<{ moved: number } | Failure> => written(async tx => {
  await lockQualifications(tx, clientId);
  return moveCodesIn(tx, clientId, codes, categoryId, qualify);
});

/** Adds a code; the technicians qualified for its category are qualified for it too. Another client may use the same code. */
export const addCode = (clientId: string, input: z.infer<typeof reasonCodeCreate>): Promise<{ code: string } | Failure> => written(async tx => {
  await lockQualifications(tx, clientId);
  if (input.categoryId !== null) await ownCategory(tx, clientId, input.categoryId);
  if (await tx.serviceCatalog.count({ where: { clientId, code: input.code } }) > 0) throw new Refused(409, `Reason code ${input.code} already exists.`);
  await tx.serviceCatalog.create({ data: { ...input, clientId } });
  await closeQualifications(tx, clientId);
  return { code: input.code };
});

/**
 * Changes a code's label, minutes and buffer, retires or restores it, and with `move` puts it in another category. Work
 * orders that have a retired code keep it, and the time they were allotted.
 */
export const changeCode = (clientId: string, code: string, { move, ...values }: z.infer<typeof reasonCodeChange>): Promise<{ code: string } | Failure> => written(async tx => {
  await lockQualifications(tx, clientId);
  if ((await tx.serviceCatalog.updateMany({ where: { clientId, code }, data: values })).count === 0) throw new Refused(404, `There is no reason code ${code}.`);
  if (move !== undefined) await moveCodesIn(tx, clientId, [code], move.categoryId, move.qualify);
  return { code };
});
