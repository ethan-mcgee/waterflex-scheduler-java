import { parseUnitPrice } from "./moneyCore";

/**
 * A delivery added in the portal: what its items come to. The dialog and the server work it out with the same code, in
 * whole cents. The portal knows no tax rates, so the tax on a taxed item is unknown (null), never zero.
 */

/** The source of a delivery added here, which no import writes. */
export const PORTAL_SOURCE = "PORTAL";
export const MAX_ITEMS = 20;
export const MAX_ITEM_NAME = 120;
export const MAX_DELIVERY_MESSAGE = 200;

const QUANTITY = /^(\d{1,5})(?:\.(\d{1,2}))?$/;

/** A quantity above zero with at most two decimals, as the database takes it, or null when the text is not one. */
export function parseQuantity(text: string): string | null {
  const match = QUANTITY.exec(text.trim());
  if (match === null) return null;
  const quantity = `${Number(match[1])}.${(match[2] ?? "").padEnd(2, "0")}`;
  return quantity === "0.00" ? null : quantity;
}

/** A unit price of zero or more with at most four decimals and below 100,000, or null when the text is not one. */
export function parseItemPrice(text: string): string | null {
  const price = parseUnitPrice(text);
  return price === null || price.startsWith("-") || price.length > "99999.9999".length || Number(price) >= 100_000 ? null : price;
}

const scaled = (decimal: string, places: number) => {
  const [whole = "0", fraction = ""] = decimal.split(".");
  return BigInt(whole + fraction.padEnd(places, "0"));
};

export interface ItemAmounts { extended: number; tax: number | null; total: number | null }

/** What an item comes to, a half cent rounded up. `taxFree` when the product or the customer is not taxed. */
export function itemAmounts(quantity: string, unitPrice: string, taxFree: boolean): ItemAmounts {
  // Hundredths times ten-thousandths of a dollar are millionths; ten thousand of them make a cent.
  const extended = Number((scaled(quantity, 2) * scaled(unitPrice, 4) + 5_000n) / 10_000n);
  return taxFree ? { extended, tax: 0, total: extended } : { extended, tax: null, total: null };
}

/** The ticket's sums. Its total is unknown while any item's tax is. */
export function ticketTotals(items: readonly ItemAmounts[]): { beforeTax: number; total: number | null } {
  const beforeTax = items.reduce((sum, item) => sum + item.extended, 0);
  return { beforeTax, total: items.every(item => item.tax === 0) ? beforeTax : null };
}
