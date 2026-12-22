import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "./prisma";
import { calendarDateInTz } from "./date";
import { localMinute } from "./zonedTime";
import { requireClientTimeZone } from "./clientTimeZone";
import { WORK_ORDER_INCLUDE, workOrderFields } from "./workOrderFields";
import type { CodeRef } from "./reasonCodeCategories";
import type { WorkOrderFields } from "./workOrdersDayCore";
import { workOrderState, type WorkOrderState } from "./customerWorkOrdersCore";
import { nextTaskDue, type TaskRepeat } from "./customerTasksCore";
import type { activityCreate, profileSave, taskDetails } from "./customerContracts";

/**
 * A customer's records in the portal's own database: their work orders, tasks and activity log, and what the portal
 * keeps about the account. Every read and write names the client, so one dealership never reaches another's customer.
 */

type Failure = { status: number; error: string };
const fail = (status: number, error: string): Failure => ({ status, error });
const day = (value: Date) => value.toISOString().slice(0, 10);
const utcDay = (value: string) => new Date(`${value}T00:00:00.000Z`);

export interface CustomerWorkOrder {
  jobId: string;
  orderNumber: number;
  state: WorkOrderState;
  /** The day it was taken in, on the client's clock. */
  requestedOn: string;
  workOrder: WorkOrderFields;
  /** What the visit ended in, as its review says; none until it is reviewed. */
  resultCodes: CodeRef[];
  /** Whether its ticket shows what the customer owes. */
  showBalance: boolean;
  /** Its visit; null until it is placed on the calendar. A cancelled visit keeps the day it had. */
  visit: { serviceDate: string; plannedStart: string; plannedEnd: string; windowStart: string; windowEnd: string; technicianName: string;
    /** The metro whose schedule shows the visit; null when the technician had no branch that day. */
    metroId: string | null; cancellationReason: string | null } | null;
}

/** A technician's branches by date, to tell which metro's schedule shows a visit of theirs. */
export const TECHNICIAN_METROS = { depotAssignments: { orderBy: { effectiveDate: "asc" }, select: { effectiveDate: true, depot: { select: { metroId: true } } } } } as const satisfies Prisma.TechnicianSelect;
/** The metro whose schedule shows a visit; null when the technician had no branch that day. */
export const visitMetro = ({ serviceDate, technician }: { serviceDate: Date; technician: { depotAssignments: readonly { effectiveDate: Date; depot: { metroId: string } }[] } }): string | null =>
  technician.depotAssignments.filter(item => item.effectiveDate <= serviceDate).at(-1)?.depot.metroId ?? null;

/** What to load with a job to list it as a work order. */
export const VISIT_INCLUDE = { ...WORK_ORDER_INCLUDE, review: { select: { results: { orderBy: { position: "asc" }, select: { resultCode: { select: { code: true, name: true } } } } } }, appointment: { include: { technician: { select: { name: true, ...TECHNICIAN_METROS } } } } } satisfies Prisma.JobInclude;

export function shapeWorkOrder(job: Prisma.JobGetPayload<{ include: typeof VISIT_INCLUDE }>, zone: string): CustomerWorkOrder {
  const { appointment } = job;
  return { jobId: job.id, orderNumber: job.orderNumber, state: workOrderState(job.status, job.manualFollowUpStatus),
    requestedOn: calendarDateInTz(job.createdAt, zone), workOrder: workOrderFields(job), resultCodes: job.review?.results.map(row => row.resultCode) ?? [], showBalance: job.showBalance === true,
    visit: appointment === null ? null : { serviceDate: day(appointment.serviceDate), plannedStart: appointment.plannedStart.toISOString(),
      plannedEnd: appointment.plannedEnd.toISOString(), windowStart: appointment.windowStart.toISOString(), windowEnd: appointment.windowEnd.toISOString(),
      technicianName: appointment.technician.name, cancellationReason: appointment.cancellationReason,
      metroId: visitMetro(appointment) } };
}

/** The customer's work orders, the latest taken in first. */
export async function customerWorkOrders(clientId: string, accountId: string, zone: string): Promise<CustomerWorkOrder[]> {
  const jobs = await prisma.job.findMany({ where: { customer: { clientId, accountId } }, include: VISIT_INCLUDE, orderBy: [{ createdAt: "desc" }, { orderNumber: "desc" }] });
  return jobs.map(job => shapeWorkOrder(job, zone));
}

/** Has a work order's ticket show what the customer owes, or not. */
export async function setTicketBalance(clientId: string, accountNumber: string, jobId: string, showBalance: boolean): Promise<{ saved: true } | Failure> {
  const { count } = await prisma.job.updateMany({ where: { id: jobId, customer: { clientId, account: { accountNumber } } }, data: { showBalance } });
  return count === 0 ? fail(404, "This customer has no such work order.") : { saved: true };
}

export interface CustomerTask {
  id: string; type: string; assignee: string | null; dueDate: string; subject: string; description: string | null; repeat: TaskRepeat | null;
  createdBy: string; createdOn: string;
  /** Null while it is still to do. */
  done: { by: string; on: string } | null;
}

export interface CustomerActivity { id: string; type: string; occurredAt: string; callerName: string | null; description: string; createdBy: string }

/** The customer's tasks: those still to do by due date, then the finished ones, the latest first. */
export async function customerTasks(clientId: string, accountId: string, zone: string): Promise<CustomerTask[]> {
  const rows = await prisma.accountTask.findMany({ where: { accountId, account: { clientId } }, orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }] });
  const tasks = rows.map(row => {
    if ((row.repeatUnit === null) !== (row.repeatCount === null)) throw new Error(`Task ${row.id} has only half of its repeat`);
    if ((row.completedAt === null) !== (row.completedBy === null)) throw new Error(`Task ${row.id} has only half of its completion`);
    return { finishedAt: row.completedAt, task: { id: row.id, type: row.type, assignee: row.assignee, dueDate: day(row.dueDate), subject: row.subject, description: row.description,
      repeat: row.repeatUnit !== null && row.repeatCount !== null ? { unit: row.repeatUnit, count: row.repeatCount } : null,
      createdBy: row.createdBy, createdOn: calendarDateInTz(row.createdAt, zone),
      done: row.completedAt !== null && row.completedBy !== null ? { by: row.completedBy, on: calendarDateInTz(row.completedAt, zone) } : null } };
  });
  const finished = tasks.filter(item => item.finishedAt !== null).sort((a, b) => (b.finishedAt?.getTime() ?? 0) - (a.finishedAt?.getTime() ?? 0));
  return [...tasks.filter(item => item.finishedAt === null), ...finished].map(item => item.task);
}

/** What happened with the customer, the latest first. */
export async function customerActivities(clientId: string, accountId: string): Promise<CustomerActivity[]> {
  const rows = await prisma.accountActivity.findMany({ where: { accountId, account: { clientId } }, orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }] });
  return rows.map(row => ({ id: row.id, type: row.type, occurredAt: row.occurredAt.toISOString(), callerName: row.callerName, description: row.description, createdBy: row.createdBy }));
}

const NO_ACCOUNT = "There is no such account for this dealership.";
const accountId = async (db: Prisma.TransactionClient, clientId: string, accountNumber: string) =>
  (await db.account.findUnique({ where: { clientId_accountNumber: { clientId, accountNumber } }, select: { id: true } }))?.id ?? null;

/** Saves the remark and corrected contact details, unless someone saved them since `version` was read. */
export async function saveProfile(clientId: string, accountNumber: string, input: z.infer<typeof profileSave>): Promise<{ version: number } | Failure> {
  const id = await accountId(prisma, clientId, accountNumber);
  if (id === null) return fail(404, NO_ACCOUNT);
  const { version, ...fields } = input;
  const stale = fail(409, "This customer was changed elsewhere. Load their changes, then save again.");
  if (version === 0) {
    try { return { version: (await prisma.accountProfile.create({ data: { accountId: id, ...fields }, select: { version: true } })).version }; }
    catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return stale;
      throw error;
    }
  }
  const { count } = await prisma.accountProfile.updateMany({ where: { accountId: id, version }, data: { ...fields, version: version + 1, updatedAt: new Date() } });
  return count === 0 ? stale : { version: version + 1 };
}

const taskRow = (task: z.infer<typeof taskDetails>) => ({ type: task.type, assignee: task.assignee, dueDate: utcDay(task.dueDate), subject: task.subject,
  description: task.description, repeatUnit: task.repeat?.unit ?? null, repeatCount: task.repeat?.count ?? null });

export async function addTask(clientId: string, accountNumber: string, task: z.infer<typeof taskDetails>, createdBy: string): Promise<{ id: string } | Failure> {
  const id = await accountId(prisma, clientId, accountNumber);
  if (id === null) return fail(404, NO_ACCOUNT);
  return prisma.accountTask.create({ data: { accountId: id, ...taskRow(task), createdBy }, select: { id: true } });
}

/** Finishes a task. A repeating one makes the next in the same transaction, so it is never finished without a successor. */
export async function finishTask(clientId: string, accountNumber: string, taskId: string, completedBy: string): Promise<{ nextDueDate: string | null } | Failure> {
  return prisma.$transaction(async tx => {
    const task = await tx.accountTask.findFirst({ where: { id: taskId, account: { clientId, accountNumber } } });
    if (task === null) return fail(404, "This task was not found.");
    const { count } = await tx.accountTask.updateMany({ where: { id: taskId, completedAt: null }, data: { completedAt: new Date(), completedBy } });
    if (count === 0) return fail(409, "This task was already marked done.");
    if (task.repeatUnit === null || task.repeatCount === null) return { nextDueDate: null };
    const nextDueDate = nextTaskDue(day(task.dueDate), { unit: task.repeatUnit, count: task.repeatCount });
    await tx.accountTask.create({ data: { accountId: task.accountId, type: task.type, assignee: task.assignee, dueDate: utcDay(nextDueDate), subject: task.subject,
      description: task.description, repeatUnit: task.repeatUnit, repeatCount: task.repeatCount, createdBy: task.createdBy } });
    return { nextDueDate };
  });
}

/** How far ahead of the portal's clock an activity's time may be, for a desk whose clock runs a little fast. */
const CLOCK_SLACK_MS = 5 * 60_000;

/** Logs something that happened, with a task to follow it up when one was asked for, both or neither. */
export async function addActivity(clientId: string, accountNumber: string, input: z.infer<typeof activityCreate>, now: Date): Promise<{ id: string } | Failure> {
  const zone = await requireClientTimeZone(clientId);
  const [date, clock] = input.occurredAt.split("T");
  const [hour, minute] = (clock ?? "").split(":").map(Number);
  if (date === undefined || hour === undefined || minute === undefined || Number.isNaN(utcDay(date).getTime()) || day(utcDay(date)) !== date) return fail(400, "Enter the date and time of the activity.");
  const occurredAt = localMinute(date, hour * 60 + minute, false, zone);
  if (occurredAt.getTime() > now.getTime() + CLOCK_SLACK_MS) return fail(400, "An activity is logged once it has happened. Its time cannot be in the future.");
  return prisma.$transaction(async tx => {
    const id = await accountId(tx, clientId, accountNumber);
    if (id === null) return fail(404, NO_ACCOUNT);
    const activity = await tx.accountActivity.create({ data: { accountId: id, type: input.type, occurredAt, callerName: input.callerName,
      description: input.description, createdBy: input.createdBy }, select: { id: true } });
    if (input.task !== null) await tx.accountTask.create({ data: { accountId: id, ...taskRow(input.task), activityId: activity.id, createdBy: input.createdBy } });
    return activity;
  });
}
