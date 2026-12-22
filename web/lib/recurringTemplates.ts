import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { PORTAL_SOURCE } from "./deliveryCore";
import type { TemplateInput } from "./recurringContracts";
import { visitText, type TemplateField, type VisitDetails } from "./recurringPlanCore";
import { nextDue } from "./recurrenceCore";
import { CODES_INCLUDE, isRunning, reasonCodeIds, recurrenceOf, releaseOutdated, templateLock, visitDetailsOf } from "./recurringSeries";
import { suggestedMinutes } from "./reasonCodesCore";
import { Refused, written, type Failure } from "./refusedWrite";
import { reasonCodeRef, type ReasonCodeRef } from "./reasonCodeCategories";

/**
 * The client's recurring templates. A series made from one holds its own copy of every value; saving the template
 * writes the new values into the series that use it, but for the fields that were changed for that customer.
 */


export interface TemplateRow extends VisitDetails {
  id: string;
  name: string;
  active: boolean;
  codes: ReasonCodeRef[];
  /** What a visit is planned to take; null when the codes give no usable time and none was allotted. */
  minutes: number | null;
  /** The customers whose running recurring work order uses it, by name, with when each is next due. */
  customers: { seriesId: string; accountNumber: string; name: string; dueDate: string }[];
  /** Whether any series, ended ones too, was made from it: only an unused template can be deleted. */
  used: boolean;
  revision: string;
}

const revisionOf = (row: { name: string; active: boolean }, details: VisitDetails) => JSON.stringify([row.name, row.active, visitText(details)]);

/** Every template of the client, the ones offered first. */
export async function recurringTemplates(clientId: string): Promise<TemplateRow[]> {
  const rows = await prisma.recurringTemplate.findMany({ where: { clientId }, orderBy: [{ active: "desc" }, { name: "asc" }], include: { ...CODES_INCLUDE,
    series: { select: { id: true, account: { select: { accountNumber: true, name: true } }, active: true, intervalUnit: true, intervalCount: true, startDate: true, lastVisitDate: true, skippedDue: true, endDate: true, endAfterVisits: true, visitsDone: true } } } });
  return rows.map(row => {
    const codes = [row.service, ...row.reasonCodes.map(item => item.reasonCode)], details = visitDetailsOf(row);
    return { id: row.id, name: row.name, active: row.active, ...details, codes: codes.map(reasonCodeRef), minutes: row.durationMin ?? suggestedMinutes(codes),
      customers: row.series.filter(isRunning).map(item => ({ seriesId: item.id, accountNumber: item.account.accountNumber, name: item.account.name ?? `Account ${item.account.accountNumber}`, dueDate: nextDue(recurrenceOf(item)) })).sort((a, b) => a.name.localeCompare(b.name) || a.dueDate.localeCompare(b.dueDate)),
      used: row.series.length > 0, revision: revisionOf(row, details) };
  });
}

/** Two templates of one name could not be told apart where one is chosen, so a name is used once, whatever its capitals. */
async function nameIsFree(tx: Prisma.TransactionClient, clientId: string, name: string, id: string | null) {
  const taken = await tx.recurringTemplate.findFirst({ where: { clientId, name: { equals: name, mode: "insensitive" }, ...(id === null ? {} : { id: { not: id } }) }, select: { name: true, active: true } });
  if (taken !== null) throw new Refused(409, taken.active ? `There is already a template named ${taken.name}.` : `There is already a retired template named ${taken.name}. Restore it, or choose another name.`);
}

const fieldsOf = ({ workOrderType, durationMin, customerRequest, callFirst, showBalance, intervalUnit, intervalCount }: TemplateInput) => ({ workOrderType, durationMin, customerRequest, callFirst, showBalance, intervalUnit, intervalCount });

/** Adds a template. */
export const addTemplate = (clientId: string, input: TemplateInput): Promise<{ id: string; followed: number } | Failure> => written(async tx => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${templateLock(clientId)}))`;
  await nameIsFree(tx, clientId, input.name, null);
  const codes = await reasonCodeIds(tx, clientId, input.reasonCodes, []);
  const { id } = await tx.recurringTemplate.create({ data: { clientId, name: input.name, ...fieldsOf(input), serviceId: codes.first, source: PORTAL_SOURCE, reasonCodes: { create: codes.extra } } });
  return { id, followed: 0 };
});

/** Saves a template over the values it was opened with, and writes them into the running series that use it. */
export const saveTemplate = (clientId: string, id: string, input: TemplateInput): Promise<{ id: string; followed: number } | Failure> => written(async tx => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${templateLock(clientId)}))`;
  const row = await tx.recurringTemplate.findFirst({ where: { id, clientId }, include: CODES_INCLUDE });
  if (row === null) throw new Refused(404, "This template is no longer there.");
  const before = visitDetailsOf(row);
  if (revisionOf(row, before) !== input.revision) throw new Refused(409, "This template was changed elsewhere. Load their changes, then save again.");
  await nameIsFree(tx, clientId, input.name, id);
  const codes = await reasonCodeIds(tx, clientId, input.reasonCodes, before.reasonCodes), fields = fieldsOf(input);
  await tx.recurringTemplateCode.deleteMany({ where: { templateId: id } });
  await tx.recurringTemplate.update({ where: { id }, data: { name: input.name, ...fields, serviceId: codes.first, reasonCodes: { create: codes.extra } } });

  const series = (await tx.recurringSeries.findMany({ where: { templateId: id, clientId, active: true }, include: { account: { select: { accountNumber: true } } } })).filter(isRunning);
  const follows = (field: TemplateField) => ({ where: { id: { in: series.filter(item => !item.ownFields.includes(field)).map(item => item.id) } } });
  await tx.recurringSeries.updateMany({ ...follows("workOrderType"), data: { workOrderType: fields.workOrderType } });
  await tx.recurringSeries.updateMany({ ...follows("durationMin"), data: { durationMin: fields.durationMin } });
  await tx.recurringSeries.updateMany({ ...follows("customerRequest"), data: { customerRequest: fields.customerRequest } });
  await tx.recurringSeries.updateMany({ ...follows("callFirst"), data: { callFirst: fields.callFirst } });
  await tx.recurringSeries.updateMany({ ...follows("showBalance"), data: { showBalance: fields.showBalance } });
  await tx.recurringSeries.updateMany({ ...follows("interval"), data: { intervalUnit: fields.intervalUnit, intervalCount: fields.intervalCount } });

  // A customer has one series for each first reason code, so a new first code cannot be given to one who has it already.
  const recoded = series.filter(item => !item.ownFields.includes("reasonCodes")), ids = recoded.map(item => item.id);
  const clashes = await tx.recurringSeries.findMany({ where: { accountId: { in: recoded.map(item => item.accountId) }, serviceId: codes.first, id: { notIn: ids } }, select: { account: { select: { accountNumber: true } } }, orderBy: { account: { accountNumber: "asc" } } });
  if (clashes.length > 0) {
    const named = clashes.slice(0, 3).map(item => item.account.accountNumber).join(", "), more = clashes.length - 3;
    throw new Refused(409, `Reason code ${input.reasonCodes[0] ?? ""} cannot come first: ${clashes.length === 1 ? "account" : "accounts"} ${named}${more > 0 ? ` and ${more} more` : ""} already had a recurring work order of ${clashes.length === 1 ? "its" : "their"} own for it.`);
  }
  await tx.recurringReasonCode.deleteMany({ where: { seriesId: { in: ids } } });
  await tx.recurringSeries.updateMany({ where: { id: { in: ids } }, data: { serviceId: codes.first } });
  await tx.recurringReasonCode.createMany({ data: ids.flatMap(seriesId => codes.extra.map(extra => ({ seriesId, ...extra }))) });
  await releaseOutdated(tx, series.map(item => item.id));
  return { id, followed: series.length };
});

/** Retires a template, so it is no longer offered, or offers it again. The series made from it go on either way. */
export async function setTemplateActive(clientId: string, id: string, active: boolean): Promise<{ id: string; followed: number } | Failure> {
  const { count } = await prisma.recurringTemplate.updateMany({ where: { id, clientId }, data: { active } });
  return count === 0 ? { status: 404, error: "This template is no longer there." } : { id, followed: 0 };
}

/** Deletes a template no series was ever made from. */
export const deleteTemplate = (clientId: string, id: string): Promise<{ deleted: true } | Failure> => written(async tx => {
  const row = await tx.recurringTemplate.findFirst({ where: { id, clientId }, select: { _count: { select: { series: true } } } });
  if (row === null) throw new Refused(404, "This template is no longer there.");
  if (row._count.series > 0) throw new Refused(409, "Customers' recurring work orders were made from this template. Retire it instead.");
  await tx.recurringTemplate.delete({ where: { id } });
  return { deleted: true };
});
