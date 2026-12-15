import type { z } from "zod";
import { prisma } from "./prisma";
import type { workOrderContact } from "./contracts";

/**
 * The customer and address of one of the client's work orders, for the edit window to show. A pin is given only when
 * the address has both coordinates; one without the other is a broken row, said as such rather than shown as no pin.
 */
export async function readWorkOrderContact(clientId: string, jobId: string): Promise<z.infer<typeof workOrderContact> | { status: number; error: string }> {
  const job = await prisma.job.findFirst({ where: { id: jobId, customer: { clientId } }, select: {
    customer: { select: { firstName: true, lastName: true, email: true, phone: true, account: { select: { accountNumber: true } } } },
    address: { select: { line1: true, line2: true, city: true, state: true, postalCode: true, lat: true, lng: true } },
  } });
  if (job === null) return { status: 404, error: "Work order not found" };
  const { customer, address } = job;
  if ((address.lat === null) !== (address.lng === null)) return { status: 500, error: "This work order's address has only half a location. Confirm its pin again." };
  return { firstName: customer.firstName, lastName: customer.lastName, email: customer.email, phone: customer.phone,
    accountNumber: customer.account?.accountNumber ?? null,
    address: { line1: address.line1, line2: address.line2, city: address.city, state: address.state, postalCode: address.postalCode,
      pin: address.lat !== null && address.lng !== null ? { lat: address.lat, lng: address.lng } : null } };
}
