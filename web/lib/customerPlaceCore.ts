import { z } from "zod";
import { openAccountNumber } from "./customerSections";

/**
 * Where someone was in the Customers section, so the Customers icon brings them back to it from another section
 * (app/customers/CustomerPlace.tsx). The browser keeps one per dealership, as an account number is a dealership's own.
 */
export const customerPlace = z.object({
  /** The customer's page, with its query: the billing view, the service or the transactions that were chosen. */
  href: z.string().refine(href => openAccountNumber(href.split("?")[0] ?? null) !== null, "Not a customer's page"),
  scrollY: z.number().nonnegative(),
  /** The parts of the page that fold, by name, as they were left: a fold moves everything below it. */
  open: z.record(z.string(), z.boolean()),
});
export type CustomerPlace = z.infer<typeof customerPlace>;

/** The browser storage key a dealership's place is kept under. */
export const customerPlaceKey = (clientId: string) => `waterflex.customers.place.${clientId}`;

/** A stored place, or null when nothing valid is stored: never stored, forgotten, or written by something else. */
export function parseCustomerPlace(raw: string | null): CustomerPlace | null {
  if (raw === null) return null;
  try {
    const parsed = customerPlace.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

/** The place once `href` is scrolled to `scrollY`. Another page starts with none of the last one's folds. */
export function scrolledTo(was: CustomerPlace | null, href: string, scrollY: number): CustomerPlace {
  // A page pulled past its top reports a negative place.
  return { href, scrollY: Math.max(0, scrollY), open: was?.href === href ? was.open : {} };
}

/** The place once a part of `href` is folded or opened; null when another page is kept, whose place is not this part's. */
export function foldedAt(was: CustomerPlace | null, href: string, part: string, open: boolean): CustomerPlace | null {
  return was?.href === href ? { ...was, open: { ...was.open, [part]: open } } : null;
}
