import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "./prisma";
import { requireClientTimeZone } from "./clientTimeZone";
import type { deliveryCreate } from "./customerContracts";
import { itemAmounts, type ItemAmounts, parseItemPrice, parseQuantity, PORTAL_SOURCE, ticketTotals } from "./deliveryCore";
import { todayInTz } from "./date";
import { centsToDecimal, plainDecimal } from "./moneyCore";

/**
 * Deliveries added in the portal. They are kept here only: WaterFlex is not told, and no import touches them, since
 * their source is the portal's own.
 */

type Failure = { status: number; error: string };
const fail = (status: number, error: string): Failure => ({ status, error });
const decimal = (cents: number | null) => cents === null ? null : centsToDecimal(cents);

/** The client's products at the price the customer pays. A customer without an account pays the list price. */
export async function productChoices(clientId: string, accountId: string | null) {
  const [products, prices, billing] = await Promise.all([
    prisma.product.findMany({ where: { clientId, active: true }, orderBy: [{ name: "asc" }, { externalId: "asc" }], select: { id: true, name: true, unitPrice: true, taxable: true } }),
    accountId === null ? [] : prisma.accountPrice.findMany({ where: { clientId, accountId }, select: { description: true, unitPrice: true, _count: { select: { breaks: true } } } }),
    accountId === null ? null : prisma.accountBilling.findUnique({ where: { accountId }, select: { taxExempt: true } })]);
  const taxExempt = billing?.taxExempt === true;
  return { taxExempt,
    products: products.map(product => {
      // The customer's own price, by the product's name, wins over the list price. One that depends on the quantity is left to be typed.
      const agreed = prices.find(price => price.description === product.name);
      const byQuantity = agreed !== undefined && agreed._count.breaks > 0;
      const price = byQuantity ? null : agreed?.unitPrice ?? product.unitPrice;
      return { id: product.id, name: product.name, unitPrice: price === null ? null : plainDecimal(price, 4), byQuantity, taxFree: taxExempt || product.taxable === false };
    }) };
}
export type ProductChoices = Awaited<ReturnType<typeof productChoices>>;

/** What a new delivery can be made of: the customer's services with their next regular date, and the client's products. */
export async function deliveryChoices(clientId: string, accountId: string) {
  const [services, products] = await Promise.all([
    prisma.accountService.findMany({ where: { clientId, accountId, terminationDate: null, type: { in: ["DELIVERY", "DELIVERY_RENTAL"] } }, orderBy: { externalId: "asc" }, select: { externalId: true, description: true, nextDate: true } }),
    productChoices(clientId, accountId)]);
  return { ...products, services: services.map(service => ({ number: service.externalId, description: service.description, nextDate: service.nextDate === null ? null : service.nextDate.toISOString().slice(0, 10) })) };
}
export type DeliveryChoices = Awaited<ReturnType<typeof deliveryChoices>>;

/** Adds a delivery for a customer. The same `requestId` sent again returns the delivery it made. */
export async function addDelivery(clientId: string, accountNumber: string, input: z.infer<typeof deliveryCreate>, now: Date): Promise<{ number: string } | Failure> {
  const account = await prisma.account.findUnique({ where: { clientId_accountNumber: { clientId, accountNumber } }, select: { id: true } });
  if (account === null) return fail(404, "There is no such account for this dealership.");
  const made = async () => {
    const delivery = await prisma.delivery.findUnique({ where: { requestId: input.requestId }, select: { accountId: true, externalId: true } });
    return delivery === null ? null : delivery.accountId === account.id ? { number: delivery.externalId } : fail(409, "This request was already used for another customer.");
  };
  const before = await made();
  if (before !== null) return before;
  if (input.date < todayInTz(await requireClientTimeZone(clientId), now)) return fail(400, "Choose today or a later day.");

  const { services, products, taxExempt } = await deliveryChoices(clientId, account.id);
  const service = input.serviceNumber === null ? null : services.find(item => item.number === input.serviceNumber);
  if (service === undefined) return fail(400, "This customer no longer has that service. Choose another.");
  if (input.skipNext && (service === null || service.nextDate === null)) return fail(400, "There is no regular delivery to skip.");
  const items: { description: string; quantity: string; unitPrice: string; amounts: ItemAmounts }[] = [];
  for (const item of input.items) {
    const quantity = parseQuantity(item.quantity), unitPrice = parseItemPrice(item.unitPrice);
    if (quantity === null || unitPrice === null) return fail(400, "Give each item a quantity and a unit price.");
    const product = item.productId === null ? null : products.find(entry => entry.id === item.productId);
    if (product === undefined) return fail(400, `${item.description} is no longer sold. Choose another product.`);
    items.push({ description: product?.name ?? item.description, quantity, unitPrice, amounts: itemAmounts(quantity, unitPrice, product?.taxFree ?? taxExempt) });
  }
  const { total } = ticketTotals(items.map(item => item.amounts));
  try {
    return await prisma.$transaction(async tx => {
      const [row] = await tx.$queryRaw<{ number: bigint }[]>`SELECT nextval('delivery_portal_number') AS number`;
      if (row === undefined) throw new Error("The delivery number sequence gave no number");
      const number = `P${row.number}`;
      await tx.delivery.create({ data: { clientId, accountId: account.id, source: PORTAL_SOURCE, externalId: number, requestId: input.requestId, status: "Scheduled",
        deliveryDate: new Date(`${input.date}T00:00:00.000Z`), serviceNumber: input.serviceNumber, skipsDate: input.skipNext && service?.nextDate != null ? new Date(`${service.nextDate}T00:00:00.000Z`) : null,
        message: input.message, truck: input.truck, poNumber: input.poNumber, total: decimal(total),
        lines: { create: items.map(({ description, quantity, unitPrice, amounts }, index) => ({ position: index + 1, description, quantity, unitPrice,
          extendedPrice: decimal(amounts.extended), tax: decimal(amounts.tax), total: decimal(amounts.total) })) } } });
      return { number };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") { const twin = await made(); if (twin !== null) return twin; }
    throw error;
  }
}

/** Removes a delivery that was added in the portal; one from WaterFlex is only changed there. */
export async function removeDelivery(clientId: string, accountNumber: string, number: string): Promise<{ removed: true } | Failure> {
  const { count } = await prisma.delivery.deleteMany({ where: { clientId, source: PORTAL_SOURCE, externalId: number, account: { accountNumber } } });
  return count === 0 ? fail(404, "This delivery was already removed, or was not added in the portal.") : { removed: true };
}
