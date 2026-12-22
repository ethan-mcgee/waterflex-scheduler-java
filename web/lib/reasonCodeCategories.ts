import { categoryColor, type CategoryColor } from "./categoryColors";

/**
 * A client sorts its reason codes into categories (Settings, Reason Codes). A category is drawn in one color everywhere
 * in the portal and is the unit a technician is qualified for: a technician holds every code of a category or none of
 * it, including codes put in it later. A code in no category is drawn in gray and qualified on its own.
 */

export interface CategoryRef { id: string; name: string; color: CategoryColor; sortOrder: number }

/** The longest name a category can have. */
export const MAX_CATEGORY_NAME = 60;

/** What a page calls the codes that are in no category. */
export const UNCATEGORIZED = "Uncategorized";

export const CATEGORY_SELECT = { id: true, name: true, color: true, sortOrder: true } as const;

/** A code as the portal names it: a reason code, or a result code. */
export interface CodeRef { code: string; name: string }
/** A reason code with the category it is in; null for none. */
export interface ReasonCodeRef extends CodeRef { category: CategoryRef | null }

/** What to read of a stored reason code to name it and draw it. */
export const REASON_CODE_SELECT = { code: true, name: true, category: { select: CATEGORY_SELECT } } as const;
export const reasonCodeRef = (row: CodeRef & { category: Parameters<typeof categoryRef>[0] }): ReasonCodeRef => ({ code: row.code, name: row.name, category: categoryRef(row.category) });

/** The category that colors a work order: its first reason code's. */
export function leadCategory(codes: readonly ReasonCodeRef[]): CategoryRef | null {
  const [first] = codes;
  if (first === undefined) throw new Error("A work order has no reason code");
  return first.category;
}

/** A stored category, its color checked; null for a code in none. */
export function categoryRef(row: { id: string; name: string; color: string; sortOrder: number } | null): CategoryRef | null {
  return row === null ? null : { id: row.id, name: row.name, color: categoryColor(row.color), sortOrder: row.sortOrder };
}

/** Categories in the order the client gave them. */
export const byOrder = (a: Pick<CategoryRef, "sortOrder" | "name" | "id">, b: Pick<CategoryRef, "sortOrder" | "name" | "id">) =>
  a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

export interface CategoryGroup<T> { category: CategoryRef | null; codes: T[] }

/** The codes under their categories, in the client's order, each keeping the order it was given in; those in none come last. */
export function groupByCategory<T extends { category: CategoryRef | null }>(codes: readonly T[]): CategoryGroup<T>[] {
  const groups = new Map<string | null, CategoryGroup<T>>();
  for (const item of codes) {
    const key = item.category?.id ?? null, group = groups.get(key);
    if (group === undefined) groups.set(key, { category: item.category, codes: [item] });
    else group.codes.push(item);
  }
  return [...groups.values()].sort((a, b) => a.category === null ? 1 : b.category === null ? -1 : byOrder(a.category, b.category));
}

/** The catalog as qualifications read it: every code of the client, retired ones included. */
export type CatalogCode = { id: string; categoryId: string | null };

/** What a technician is qualified for at once: a whole category, or one code in none. */
const unitOf = (code: CatalogCode): string => code.categoryId === null ? `code:${code.id}` : `category:${code.categoryId}`;

/**
 * The service IDs a technician holds once the given ones are widened to their whole categories: naming any code of a
 * category qualifies for all of it. `catalog` includes retired codes, so a code restored later is still held. An ID the
 * catalog does not have is refused rather than dropped.
 */
export function widenToCategories(serviceIds: readonly string[], catalog: readonly CatalogCode[]): string[] {
  const byId = new Map(catalog.map(item => [item.id, item]));
  const units = new Set(serviceIds.map(id => {
    const item = byId.get(id);
    if (item === undefined) throw new Error(`Reason code ${id} is not in the client's catalog`);
    return unitOf(item);
  }));
  return catalog.filter(item => units.has(unitOf(item))).map(item => item.id).sort();
}

/**
 * The qualifications missing for every technician to hold whole categories: a technician holding any code of a category
 * is given the rest of it. A code just added to a category so reaches the technicians already qualified for it.
 */
export function missingQualifications(catalog: readonly CatalogCode[], held: readonly Qualification[]): Qualification[] {
  const unitOfId = new Map(catalog.map(item => [item.id, unitOf(item)]));
  const holds = new Set(held.map(row => `${row.technicianId}\u0000${row.serviceId}`));
  const unitsHeld = new Set(held.flatMap(row => { const unit = unitOfId.get(row.serviceId); return unit === undefined ? [] : [`${row.technicianId}\u0000${unit}`]; }));
  const technicians = [...new Set(held.map(row => row.technicianId))].sort();
  return technicians.flatMap(technicianId => catalog
    .filter(item => unitsHeld.has(`${technicianId}\u0000${unitOf(item)}`) && !holds.has(`${technicianId}\u0000${item.id}`))
    .map(item => ({ technicianId, serviceId: item.id })));
}

export interface Qualification { technicianId: string; serviceId: string }

export interface MovePlan {
  /** The codes that change category, in the order they were given. */
  moving: string[];
  /** Qualifications the move gives and takes, so a technician still holds whole categories after it. */
  gained: Qualification[];
  lost: Qualification[];
}

/**
 * What moving codes to a category changes. Its technicians are qualified for the codes, and technicians who only had
 * them through the old category are not. A category nobody is qualified for, such as an empty one, takes the technicians
 * of the first moved code that has any, so a move never leaves a code with nobody. `keep` are technicians to qualify for the whole category as
 * well, because a visit they are booked for needs it. Codes moved to no category keep the technicians they have.
 */
export function planMove(catalog: readonly CatalogCode[], held: readonly Qualification[], serviceIds: readonly string[], categoryId: string | null, keep: readonly string[]): MovePlan {
  const byId = new Map(catalog.map(item => [item.id, item]));
  const moving = [...new Set(serviceIds)].filter(id => {
    const item = byId.get(id);
    if (item === undefined) throw new Error(`Reason code ${id} is not in the client's catalog`);
    return item.categoryId !== categoryId;
  });
  if (moving.length === 0 || categoryId === null) return { moving, gained: [], lost: [] };
  const holders = (id: string) => held.filter(row => row.serviceId === id).map(row => row.technicianId);
  const inside = catalog.filter(item => item.categoryId === categoryId).map(item => item.id);
  const lead = [inside.flatMap(holders), ...moving.map(holders)].find(ids => ids.length > 0) ?? [];
  const qualified = [...new Set([...lead, ...keep])].sort();
  const has = new Set(held.map(row => `${row.technicianId}\u0000${row.serviceId}`));
  return { moving,
    gained: qualified.flatMap(technicianId => [...inside, ...moving].filter(id => !has.has(`${technicianId}\u0000${id}`)).map(serviceId => ({ technicianId, serviceId }))),
    lost: moving.flatMap(serviceId => holders(serviceId).filter(id => !qualified.includes(id)).sort().map(technicianId => ({ technicianId, serviceId }))) };
}

/**
 * The category each code of a client without categories starts in, by the first character of the code, as WaterFlex
 * numbers its complaint codes by kind (R01 and R11). The categories are named by what their codes' labels share before
 * " - " ("RO - Leak" and "RO - Install" give "RO"), or else by the character, as the migration that added categories did.
 */
export function firstCategories(codes: ReadonlyArray<{ code: string; name: string }>): Array<{ name: string; codes: string[] }> {
  const letters = new Map<string, Array<{ code: string; name: string }>>();
  for (const item of codes) {
    const letter = item.code.trim().charAt(0).toUpperCase();
    if (letter === "") throw new Error("A reason code has no characters to group it by");
    letters.set(letter, [...(letters.get(letter) ?? []), item]);
  }
  const named = [...letters.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([letter, members]) => {
    const prefixes = new Set(members.map(item => item.name.includes(" - ") ? item.name.split(" - ")[0]?.trim() ?? "" : ""));
    const [prefix] = prefixes;
    return { letter, name: prefixes.size === 1 && prefix !== undefined && prefix !== "" ? prefix : letter, codes: members.map(item => item.code) };
  });
  const shared = (name: string) => named.filter(item => item.name.toLowerCase() === name.toLowerCase()).length > 1;
  return named.map(({ letter, name, codes: members }) => ({ name: shared(name) ? `${name} (${letter})` : name, codes: members }));
}
