import type { PortalLink } from "./portalSections";

/**
 * The customer pages' addresses and menu. A customer is one of the client's WaterFlex accounts, and its pages live
 * under /customers/<account number>. The frame shows this menu in place of the section's while a customer is open.
 */

export const CUSTOMERS_HREF = "/customers";

/** Each page's place under the customer's own address; the board is the address itself. */
export const CUSTOMER_PAGES = [
  { page: "", label: "Customer Board" },
  { page: "billing", label: "Billing & Statements" },
  { page: "deliveries", label: "Deliveries" },
  { page: "work-orders", label: "Work Orders" },
  { page: "map", label: "Maps" },
  { page: "services", label: "Services" },
  { page: "transactions", label: "Transactions" },
  { page: "equipment", label: "Equipment" },
  { page: "details", label: "Customer Details" },
  { page: "tasks", label: "Tasks & Activities" },
] as const;
export type CustomerPage = (typeof CUSTOMER_PAGES)[number]["page"];

/** The address of one of a customer's pages, or of a record under it, such as a work order. */
export function customerHref(accountNumber: string, page: CustomerPage = "", record?: string | number): string {
  const parts = [CUSTOMERS_HREF, encodeURIComponent(accountNumber), ...(page === "" ? [] : [page]), ...(record === undefined ? [] : [encodeURIComponent(record)])];
  return parts.join("/");
}

/** An account number as an address holds it, or null when it is not one (a broken percent escape, or blank). */
export function accountNumberOf(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment).trim();
    return decoded === "" ? null : decoded;
  } catch { return null; }
}

/** The account whose pages a path is in; null for the search page and every path outside the customers section. */
export function openAccountNumber(pathname: string | null): string | null {
  if (pathname === null || !pathname.startsWith(`${CUSTOMERS_HREF}/`)) return null;
  const segment = pathname.slice(CUSTOMERS_HREF.length + 1).split("/")[0];
  return segment === undefined ? null : accountNumberOf(segment);
}

/** The customer's menu, and which of its links the path belongs to (a record belongs to the page that lists it). */
export function customerMenu(accountNumber: string, pathname: string): { links: PortalLink[]; current: PortalLink | null } {
  const page = pathname.split("/")[3] ?? "";
  const links = CUSTOMER_PAGES.map(item => ({ href: customerHref(accountNumber, item.page), label: item.label, page: item.page }));
  const current = links.find(link => link.page === page);
  return { links: links.map(({ href, label }) => ({ href, label })), current: current === undefined ? null : { href: current.href, label: current.label } };
}
