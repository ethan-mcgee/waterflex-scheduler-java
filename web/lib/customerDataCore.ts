import type { CustomerKind } from "./customerImportCore";

/** How imported customer data reads on a page: when something is due, what a kind is called, and a filtered history. */

/** What each kind is called in a sentence: "Invoices have not been imported for this dealership yet." */
const KIND_NAMES: Readonly<Record<CustomerKind, string>> = { products: "Products", billing: "Billing details", balances: "Balances", invoices: "Invoices", "invoice-lines": "Invoice items", documents: "Statements and documents",
  deliveries: "Deliveries", "delivery-lines": "Delivery items", services: "Services", "service-stops": "Route stops", transactions: "Transactions", equipment: "Equipment records", prices: "Agreed prices", "price-breaks": "Price breaks",
  deposits: "Deposits", "custom-fields": "Custom fields" };

/** Why there is nothing to show: the dealership never imported the kind, or it did and this customer has none. */
export function nothingToShow(kind: CustomerKind, imported: boolean): string {
  return imported ? `${KIND_NAMES[kind]}: this customer has none.` : `${KIND_NAMES[kind]} have not been imported for this dealership yet.`;
}

/** A date column's day, as it is stored. */
export const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

const DAY_MS = 86_400_000;

/** How far off something scheduled for a day is, and whether that day has passed. */
export function dueText(day: string, today: string): { text: string; late: boolean } {
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
  if (days === 0) return { text: "today", late: false };
  const count = `${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
  return days > 0 ? { text: `in ${count}`, late: false } : { text: `${count} overdue`, late: true };
}

/** What a history is narrowed to; null leaves that part open. */
export interface HistoryFilter { statement: string | null; description: string | null; from: string | null; to: string | null }

/** Reads the filter from a page's address. A date that is not one is ignored, never guessed at. */
export function historyFilter(read: (name: string) => string | undefined): HistoryFilter {
  const day = (name: string) => {
    const written = read(name) ?? "", date = new Date(`${written}T00:00:00.000Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(written) && !Number.isNaN(date.getTime()) && dayOf(date) === written ? written : null;
  };
  const description = read("description")?.trim() ?? "";
  return { statement: day("statement"), description: description === "" ? null : description, from: day("from"), to: day("to") };
}

/** The filter as an address holds it, without the parts left open. */
export function historyQuery(filter: HistoryFilter): string {
  const query = new URLSearchParams(Object.entries(filter).flatMap(([name, value]) => value === null ? [] : [[name, String(value)]]));
  return query.size === 0 ? "" : `?${query.toString()}`;
}

/** One cell of a CSV. Text a spreadsheet would run as a formula is kept as text; a number keeps its sign. */
export function csvCell(value: string | null): string {
  if (value === null) return "";
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
export const csvText = (rows: readonly (readonly (string | null)[])[]): string => rows.map(row => `${row.map(csvCell).join(",")}\r\n`).join("");
