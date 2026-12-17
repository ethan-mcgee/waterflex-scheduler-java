/** A technician's depot assignment as far as the boards need it: from which day, in which metro. */
export interface MetroAssignment {
  effectiveDate: Date;
  metroId: string;
}

/** The metro a technician works on `day`: their latest assignment in effect then, or null before their first one. */
export function metroOn(assignments: readonly MetroAssignment[], day: Date): string | null {
  let latest: MetroAssignment | null = null;
  for (const assignment of assignments) {
    if (assignment.effectiveDate.getTime() > day.getTime()) continue;
    if (latest === null || assignment.effectiveDate.getTime() > latest.effectiveDate.getTime()) latest = assignment;
  }
  return latest?.metroId ?? null;
}

/** Whether the technician works in `metroId` on at least one of `days`. */
export function inMetroOnAny(assignments: readonly MetroAssignment[], metroId: string, days: readonly Date[]): boolean {
  return days.some(day => metroOn(assignments, day) === metroId);
}

/** The start of a service date, as the boards compare it with assignment dates. */
export function dayStart(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}
