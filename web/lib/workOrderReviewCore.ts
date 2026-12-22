import { addressDay, addressQuery, addressText, type ReadAddress } from "./customerDataCore";
import { itemAmounts, parseItemPrice, parseQuantity, type ItemAmounts } from "./deliveryCore";
import { centsToDecimal, parseCents } from "./moneyCore";
import { nextDue, type Recurrence } from "./recurringDemandCore";

/**
 * Reviewing a visit once its time has passed: what the form holds, what each of its three steps needs before the next,
 * and which outstanding or archived work orders a page shows. The form and the server check with the same code. A value
 * nobody gave stays empty; the planned times are never taken for the actual ones.
 */

export const REVIEW_STEPS = ["repair", "equipment", "charges"] as const;
export type ReviewStep = (typeof REVIEW_STEPS)[number];
export const STEP_TITLES: Readonly<Record<ReviewStep, string>> = { repair: "Repair Update", equipment: "Equipment Update", charges: "Transaction Update" };

export const MAX_RESULT_CODES = 3;
export const MAX_REVIEW_ROWS = 20;
export const MAX_REVIEW_NOTES = 1024;
export const MAX_REVIEW_TEXT = 120;

/** The conditions offered. WaterFlex's export has its own words, so equipment whose record says another keeps it. */
export const CONDITIONS = ["New", "Good", "Worn", "Needs Repair", "Needs Replacement", "Removed"] as const;

export interface EquipmentDraft { equipmentId: string; description: string; condition: string; purchaseDate: string; price: string; warranty: string; vendorInvoiceNumber: string }
export interface ChargeDraft { productId: string; description: string; quantity: string; unitPrice: string }
/** The review as its form holds it: "" is not given. Times are "HH:MM" of the visit's day; result codes are in order, "" for none chosen. */
export interface ReviewDraft { start: string; end: string; resultCodes: string[]; notes: string; equipment: EquipmentDraft[]; charges: ChargeDraft[] }

export const emptyEquipment = (): EquipmentDraft => ({ equipmentId: "", description: "", condition: "", purchaseDate: "", price: "", warranty: "", vendorInvoiceNumber: "" });
export const emptyCharge = (): ChargeDraft => ({ productId: "", description: "", quantity: "", unitPrice: "" });
export const EMPTY_REVIEW: ReviewDraft = { start: "", end: "", resultCodes: [""], notes: "", equipment: [], charges: [] };

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after midnight, or null when the text is not a time of day. */
export function clockMinutes(text: string): number | null {
  const match = CLOCK.exec(text);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}
/** "09:30", as a time field takes it. */
export const clockText = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** A price of zero or more in whole cents, or null when the text is not one. */
export function parsePrice(text: string): number | null {
  const cents = parseCents(text);
  return cents === null || cents < 0 ? null : cents;
}

export const blankEquipment = (row: EquipmentDraft): boolean => Object.values<string>({ ...row }).every(value => value.trim() === "");
export const blankCharge = (row: ChargeDraft): boolean => Object.values<string>({ ...row }).every(value => value.trim() === "");

/** Why a step cannot be left yet, in the form's words; null when it can. */
export function stepProblem(step: ReviewStep, draft: ReviewDraft): string | null {
  if (step === "repair") {
    const start = clockMinutes(draft.start), end = clockMinutes(draft.end);
    if ((draft.start === "") !== (draft.end === "")) return "Give both the start and the end time, or leave both empty.";
    if (draft.start !== "" && (start === null || end === null || start >= end)) return "The end time must be after the start time.";
    const chosen = draft.resultCodes.filter(code => code !== "");
    if (chosen.length === 0) return "Choose at least one result code.";
    return new Set(chosen).size !== chosen.length ? "Choose each result code once." : null;
  }
  if (step === "equipment") {
    const rows = draft.equipment.filter(row => !blankEquipment(row));
    if (rows.some(row => row.description.trim() === "")) return "Choose the equipment, or describe it.";
    return rows.some(row => row.price.trim() !== "" && parsePrice(row.price) === null) ? "Enter the equipment's price as an amount, such as 249.00." : null;
  }
  const rows = draft.charges.filter(row => !blankCharge(row));
  if (rows.some(row => row.description.trim() === "")) return "Choose a product for each charge.";
  if (rows.some(row => parseQuantity(row.quantity) === null)) return "Enter a quantity above zero for each charge.";
  return rows.some(row => parseItemPrice(row.unitPrice) === null) ? "Enter a unit price for each charge, such as 6.97." : null;
}

/** Why the review cannot be saved from `step`: that step's problem first, then another step's, named. */
export function reviewProblem(draft: ReviewDraft, step: ReviewStep): string | null {
  const own = stepProblem(step, draft);
  if (own !== null) return own;
  for (const other of REVIEW_STEPS) {
    const problem = stepProblem(other, draft);
    if (problem !== null) return `${STEP_TITLES[other]}: ${problem}`;
  }
  return null;
}

/** A decimal as people write it: at least two places, and no more than it needs. "2.0000" is "2.00"; `whole` drops them all. */
function tidyDecimal(decimal: string, whole: boolean): string {
  const [units = "0", fraction = ""] = decimal.split(".");
  const kept = fraction.replace(/0+$/, "");
  return whole && kept === "" ? units : `${units}.${whole ? kept : kept.padEnd(2, "0")}`;
}
export const quantityText = (decimal: string): string => tidyDecimal(decimal, true);
export const priceText = (decimal: string): string => tidyDecimal(decimal, false);

/**
 * A draft without a problem as it reads once stored: blanks trimmed, empty rows left out, numbers written one way. The
 * page builds the same from the database, so a save coming back is not taken for someone else's change.
 */
export function storedDraft(draft: ReviewDraft): ReviewDraft {
  const codes = draft.resultCodes.filter(code => code !== "");
  return { start: draft.start, end: draft.end, resultCodes: codes.length === 0 ? [""] : codes, notes: draft.notes.trim(),
    equipment: draft.equipment.filter(row => !blankEquipment(row)).map(row => {
      const cents = parsePrice(row.price);
      return { equipmentId: row.equipmentId, description: row.description.trim(), condition: row.condition, purchaseDate: row.purchaseDate,
        price: cents === null ? "" : centsToDecimal(cents), warranty: row.warranty.trim(), vendorInvoiceNumber: row.vendorInvoiceNumber.trim() };
    }),
    charges: draft.charges.filter(row => !blankCharge(row)).map(row => {
      const quantity = parseQuantity(row.quantity), unitPrice = parseItemPrice(row.unitPrice);
      return { productId: row.productId, description: row.description.trim(), quantity: quantity === null ? row.quantity : quantityText(quantity), unitPrice: unitPrice === null ? row.unitPrice : priceText(unitPrice) };
    }) };
}

/** What a charge comes to; null until its quantity and price are both given. */
export function chargeAmounts(row: Pick<ChargeDraft, "quantity" | "unitPrice">, taxFree: boolean): ItemAmounts | null {
  const quantity = parseQuantity(row.quantity), unitPrice = parseItemPrice(row.unitPrice);
  return quantity === null || unitPrice === null ? null : itemAmounts(quantity, unitPrice, taxFree);
}

/**
 * When a recurring series is next due once a visit on `visitDate` counts for it, or null when the visit does not move
 * it: its last visit was that day or later.
 */
export function dueAfterVisit(series: Recurrence, visitDate: string): string | null {
  return series.lastVisitDate !== null && series.lastVisitDate >= visitDate ? null : nextDue({ ...series, lastVisitDate: visitDate });
}

export const PAGE_SIZE = 50;

/** The archive's filter, as its address holds it. */
export interface ArchiveFilter { technician: string | null; type: string | null; from: string | null; to: string | null }

/** Reads the filter from an address; a part that is not usable is left open. */
export const archiveFilter = (read: ReadAddress): ArchiveFilter =>
  ({ technician: addressText(read, "technician"), type: addressText(read, "type"), from: addressDay(read, "from"), to: addressDay(read, "to") });

/** The page asked for, from 1; anything else is the first. */
export function pageNumber(read: ReadAddress): number {
  const text = read("page") ?? "";
  return /^[1-9]\d{0,5}$/.test(text) ? Number(text) : 1;
}

/** The filter and page as an address holds them; page 1 is not written. */
export const archiveQuery = (filter: ArchiveFilter, page = 1): string => addressQuery({ ...filter, page: page > 1 ? String(page) : null });

/** How many pages `total` rows fill; an empty list still has one. */
export const pageCount = (total: number): number => Math.max(1, Math.ceil(total / PAGE_SIZE));
