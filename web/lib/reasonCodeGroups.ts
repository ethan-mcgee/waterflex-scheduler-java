// Reason codes are grouped by the first character of their code (R01 and R11 are both group R), the way WaterFlex
// numbers its complaint codes by kind. A group is drawn in one color on the schedule and is the unit a technician is
// qualified for: a technician holds every code of a group or none of it, including codes added to the group later.

/** The group of a code: its first character, upper case. A code is never empty, so every code has a group. */
export function reasonCodeGroup(code: string): string {
  const first = code.trim().charAt(0);
  if (first === "") throw new Error("A reason code has no characters to group it by");
  return first.toUpperCase();
}

export interface ReasonCodeGroup<T> { group: string; codes: T[] }

/** The codes in their groups, the groups in order and the codes within each in code order. */
export function groupReasonCodes<T extends { code: string }>(codes: readonly T[]): Array<ReasonCodeGroup<T>> {
  const groups = new Map<string, T[]>();
  for (const item of [...codes].sort((a, b) => a.code.localeCompare(b.code))) {
    const group = reasonCodeGroup(item.code);
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([group, members]) => ({ group, codes: members }));
}

/**
 * The service IDs a technician holds once the given ones are widened to their whole groups: naming any code of a group
 * qualifies for all of it. `catalog` is the client's whole catalog, retired codes included, so a code restored later is
 * still held. An ID the catalog does not have is refused rather than dropped.
 */
export function widenToGroups(serviceIds: readonly string[], catalog: ReadonlyArray<{ id: string; code: string }>): string[] {
  const byId = new Map(catalog.map(item => [item.id, item]));
  const groups = new Set(serviceIds.map(id => {
    const item = byId.get(id);
    if (item === undefined) throw new Error(`Reason code ${id} is not in the client's catalog`);
    return reasonCodeGroup(item.code);
  }));
  return catalog.filter(item => groups.has(reasonCodeGroup(item.code))).map(item => item.id).sort();
}

/**
 * The qualifications missing for every technician to hold whole groups: a technician holding any code of a group is
 * given the rest of it. A code just added to a group so reaches the technicians already qualified for the group.
 */
export function missingGroupQualifications(catalog: ReadonlyArray<{ id: string; code: string }>,
  held: ReadonlyArray<{ technicianId: string; serviceId: string }>): Array<{ technicianId: string; serviceId: string }> {
  const groupOf = new Map(catalog.map(item => [item.id, reasonCodeGroup(item.code)]));
  const holds = new Set(held.map(row => `${row.technicianId}\u0000${row.serviceId}`));
  const groupsHeld = new Set<string>();
  for (const row of held) {
    const group = groupOf.get(row.serviceId);
    if (group !== undefined) groupsHeld.add(`${row.technicianId}\u0000${group}`);
  }
  const technicians = [...new Set(held.map(row => row.technicianId))].sort();
  return technicians.flatMap(technicianId => catalog
    .filter(item => groupsHeld.has(`${technicianId}\u0000${reasonCodeGroup(item.code)}`) && !holds.has(`${technicianId}\u0000${item.id}`))
    .map(item => ({ technicianId, serviceId: item.id })));
}

/**
 * How a group is named on a chip: its character and what its codes share. "R · RO, 16 codes" when every label starts
 * with the same "RO - ", the code's own label for a group of one, the labels for a group of two, or a count.
 */
export function groupLabel(group: ReasonCodeGroup<{ code: string; name: string }>): string {
  const { codes } = group;
  const prefixes = new Set(codes.map(item => item.name.includes(" - ") ? item.name.split(" - ")[0]?.trim() ?? "" : ""));
  const [prefix] = prefixes;
  const shared = prefixes.size === 1 && prefix !== undefined && prefix !== "" ? prefix : null;
  const count = `${codes.length} ${codes.length === 1 ? "code" : "codes"}`;
  const described = shared !== null ? `${shared}, ${count}` : codes.length <= 2 ? codes.map(item => item.name).join(", ") : count;
  return `${group.group} · ${described}`;
}
