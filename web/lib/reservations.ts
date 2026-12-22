import type { z } from "zod";
import { prisma } from "./prisma";
import type { reservationBookRequest } from "./contracts";
import { intakeJob } from "./apiJobIntake";

type Failure = { status: number; error: string };
const fail = (status: number, error: string): Failure => ({ status, error });

/**
 * The times staff reserved for due recurring customers when the portal had a demand calendar. No new ones are made; an
 * open one is booked or given back from its customer's row on the Recurring page.
 */

async function ownReservation(clientId: string, id: string) {
  return prisma.reservation.findFirst({ where: { id, series: { clientId } },
    include: { depot: { select: { metroId: true } }, series: { include: { account: true, service: true,
      reasonCodes: { include: { reasonCode: true }, orderBy: { position: "asc" } } } } } });
}

/** Gives a reserved time back. A booked one has a work order and is not released here. */
export async function releaseReservation(clientId: string, id: string): Promise<{ released: true } | Failure> {
  const reservation = await ownReservation(clientId, id);
  if (reservation === null) return fail(404, "Reservation not found.");
  if (reservation.status === "RELEASED") return { released: true };
  const { count } = await prisma.reservation.updateMany({ where: { id, status: "RESERVED" }, data: { status: "RELEASED" } });
  if (count === 0) return fail(409, "This reservation was booked. Cancel its work order instead.");
  return { released: true };
}

const placeHref = (metroId: string, date: string, jobId: string) =>
  `/work-orders/schedule?${new URLSearchParams({ metroId, date, placeJob: jobId }).toString()}`;

/**
 * Takes a reservation's work order in: the series' account, reason codes and type, with the contact the dispatcher
 * confirmed. The request ID is the reservation's, so a retry finds the same job. The job waits for the calendar; the
 * link places it on the reserved day, where the scheduler checks the time as for any other job.
 */
export async function bookReservation(clientId: string, id: string, contact: z.infer<typeof reservationBookRequest>) {
  const reservation = await ownReservation(clientId, id);
  if (reservation === null) return fail(404, "Reservation not found.");
  const date = reservation.serviceDate.toISOString().slice(0, 10);
  if (reservation.status === "RELEASED") return fail(409, "This reservation was released.");
  if (reservation.status === "BOOKED") {
    if (reservation.jobId === null) return fail(500, "A booked reservation has no work order.");
    return { jobId: reservation.jobId, placeHref: placeHref(reservation.depot.metroId, date, reservation.jobId) };
  }
  const { series } = reservation;
  const [extraFirst, extraSecond] = series.reasonCodes.map(item => item.reasonCode.code);
  const extraReasonCodes = [extraFirst, extraSecond].filter((code): code is string => code !== undefined);
  const intake = await intakeJob(clientId, { requestId: `recurring-reservation-${reservation.id}`, accountNumber: series.account.accountNumber, ...contact,
    serviceCode: series.service.code, ...(extraReasonCodes.length > 0 ? { extraReasonCodes } : {}),
    ...(series.workOrderType === null ? {} : { workOrderType: series.workOrderType }), ...(series.durationMin === null ? {} : { durationMin: series.durationMin }),
    ...(series.customerRequest === null ? {} : { customerRequest: series.customerRequest }), ...(series.purchaseOrder === null ? {} : { purchaseOrder: series.purchaseOrder }),
    ...(series.callFirst === null ? {} : { callFirst: series.callFirst }) });
  if ("refusal" in intake) return fail(intake.refusal.status, intake.refusal.body.error);
  if (series.showBalance !== null) await prisma.job.update({ where: { id: intake.job.id }, data: { showBalance: series.showBalance } });
  const { count } = await prisma.reservation.updateMany({ where: { id, status: "RESERVED" }, data: { status: "BOOKED", jobId: intake.job.id } });
  if (count === 0) {
    const now = await prisma.reservation.findUnique({ where: { id } });
    if (now?.status !== "BOOKED" || now.jobId !== intake.job.id) return fail(409, "This reservation changed while it was being booked. Reload the page.");
  }
  // A booked visit is not announced again.
  await prisma.outreachMessage.updateMany({ where: { cycle: { seriesId: reservation.seriesId, dueDate: reservation.dueDate }, status: "SCHEDULED" }, data: { status: "CANCELLED" } });
  return { jobId: intake.job.id, placeHref: placeHref(reservation.depot.metroId, date, intake.job.id) };
}
