import type { Prisma } from "@prisma/client";
import { REASON_CODE_SELECT, reasonCodeRef } from "./reasonCodeCategories";
import type { WorkOrderFields } from "./workOrdersDayCore";

/** What to load with a job to describe its work order: its first code (the service) and its second and third. */
export const WORK_ORDER_INCLUDE = {
  service: { select: REASON_CODE_SELECT },
  reasonCodes: { orderBy: { position: "asc" }, include: { reasonCode: { select: REASON_CODE_SELECT } } },
} satisfies Prisma.JobInclude;

type JobWithWorkOrder = Prisma.JobGetPayload<{ include: typeof WORK_ORDER_INCLUDE }>;

/** A job's work order fields, its reason codes in order. */
export function workOrderFields(job: JobWithWorkOrder): WorkOrderFields {
  return {
    reasonCodes: [job.service, ...job.reasonCodes.map(item => item.reasonCode)].map(reasonCodeRef),
    workOrderType: job.workOrderType, purchaseOrder: job.purchaseOrder, technicianMessage: job.technicianMessage,
    customerRequest: job.customerRequest, callFirst: job.callFirst, durationMin: job.durationMin, allottedMin: job.allottedMin,
    suggestedDurationMin: job.suggestedDurationMin, durationOverridden: job.durationOverridden,
  };
}
