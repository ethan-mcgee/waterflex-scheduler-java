import { prisma } from "./prisma";
import { ownsJob } from "./clientScope";

/**
 * Discards a work order still waiting for the calendar, as when the new work order form is closed after it was saved
 * and the dispatcher chooses not to keep it. The job is marked cancelled, so it leaves the Unassigned column; nothing
 * is deleted. A job that has been booked or placed, or that a recurring reservation holds, is refused: those are
 * cancelled from their visit or their series.
 */
export async function discardWaitingWorkOrder(clientId: string, jobId: string): Promise<{ discarded: true } | { status: number; error: string }> {
  if (!(await ownsJob(clientId, jobId))) return { status: 404, error: "Work order not found" };
  const discarded = await prisma.job.updateMany({ where: { id: jobId, status: "PENDING", appointment: { is: null }, reservation: { is: null } },
    data: { status: "CANCELLED" } });
  if (discarded.count === 0) return { status: 409, error: "This work order is no longer waiting in Unassigned, so it cannot be discarded here." };
  return { discarded: true };
}
