/** The types a work order is given. Pure rules, unit tested. */

export const MAX_WORK_ORDER_TYPE = 80;

/** What most work orders are, offered also to a dealership that has used no type yet. */
const USUAL = ["Rental", "Warranty"];

/** The types to choose from: the ones the dealership uses, as it writes them, and the usual two when it does not have them. */
export function offeredTypes(used: readonly string[]): string[] {
  const known = new Map<string, string>();
  for (const type of [...used, ...USUAL]) {
    const name = type.trim(), key = name.toLowerCase();
    if (name !== "" && !known.has(key)) known.set(key, name);
  }
  return [...known.values()].sort((a, b) => a.localeCompare(b));
}
