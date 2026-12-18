/** How the dispatch board compares the current plan with an optimized one. Pure, so the board's numbers are tested. */

export type PlanChange = { appointmentId: string; fromTechnicianId: string; toTechnicianId: string; fromSequence: number; toSequence: number };
export type ChangeKind = "Reassigned" | "Resequenced" | "Retimed";
export type PlanTotals = { seconds: number; meters: number; costCents: number | null };
/** Each part is null when either plan lacks it; a missing number is never compared as zero. */
export type TotalsDelta = { seconds: number | null; meters: number | null; costCents: number | null };

/** The strongest change to a visit: another technician, then another place in the route, else only a new time. */
export function changeKind(change: PlanChange): ChangeKind {
  if (change.fromTechnicianId !== change.toTechnicianId) return "Reassigned";
  if (change.fromSequence !== change.toSequence) return "Resequenced";
  return "Retimed";
}

/** A change as one technician's route sees it: a visit now on the route ("in"), or one reassigned away from it ("out"). */
export type RouteChange<C extends PlanChange> = { change: C; direction: "in" | "out" };

/**
 * The changes grouped by the technician whose route they touch, in `technicianOrder` (a technician not in it follows, in
 * the order first met, never dropped). Each route lists the visits it now has, by their new stop, then the visits it
 * gives away, by their old stop; a reassigned visit appears under both technicians.
 */
export function changesByTechnician<C extends PlanChange>(changes: readonly C[], technicianOrder: readonly string[]): Array<{ technicianId: string; entries: Array<RouteChange<C>> }> {
  const routes = new Map<string, { into: C[]; away: C[] }>();
  const route = (technicianId: string) => {
    let found = routes.get(technicianId);
    if (found === undefined) { found = { into: [], away: [] }; routes.set(technicianId, found); }
    return found;
  };
  for (const change of changes) {
    route(change.toTechnicianId).into.push(change);
    if (change.fromTechnicianId !== change.toTechnicianId) route(change.fromTechnicianId).away.push(change);
  }
  const rank = new Map(technicianOrder.map((id, index) => [id, index]));
  const met = [...routes.keys()];
  const order = (id: string) => rank.get(id) ?? technicianOrder.length + met.indexOf(id);
  return met.sort((a, b) => order(a) - order(b)).map(technicianId => {
    const { into, away } = routes.get(technicianId) ?? { into: [], away: [] };
    return { technicianId, entries: [
      ...[...into].sort((a, b) => a.toSequence - b.toSequence).map(change => ({ change, direction: "in" as const })),
      ...[...away].sort((a, b) => a.fromSequence - b.fromSequence).map(change => ({ change, direction: "out" as const })),
    ] };
  });
}

/** How a technician's route sees one of its changes, as the What Changed list heads it. */
export type ChangeLabel = "Moved in" | "Moved out" | "New stop order" | "New time";
const LABEL_ORDER: readonly ChangeLabel[] = ["Moved in", "Moved out", "New stop order", "New time"];

export function changeLabel(entry: RouteChange<PlanChange>): ChangeLabel {
  if (entry.direction === "out") return "Moved out";
  const kind = changeKind(entry.change);
  return kind === "Reassigned" ? "Moved in" : kind === "Resequenced" ? "New stop order" : "New time";
}

/** A route's changes under one heading per label, in a fixed order; within a label the route's own order is kept. */
export function changesByLabel<C extends PlanChange>(entries: ReadonlyArray<RouteChange<C>>): Array<{ label: ChangeLabel; entries: Array<RouteChange<C>> }> {
  return LABEL_ORDER.map(label => ({ label, entries: entries.filter(entry => changeLabel(entry) === label) })).filter(group => group.entries.length > 0);
}

/**
 * Which parts of a visit's place the plan alters, so the list can darken only those: its technician, its stop (another
 * stop number, or any stop on another route) and its start, to the minute the list shows.
 */
export function changedParts(change: PlanChange & { fromStart: string; toStart: string }): { technician: boolean; stop: boolean; time: boolean } {
  const minute = (iso: string) => {
    const at = Date.parse(iso);
    if (Number.isNaN(at)) throw new Error(`Invalid start ${iso} for appointment ${change.appointmentId}`);
    return Math.floor(at / 60_000);
  };
  const technician = change.fromTechnicianId !== change.toTechnicianId;
  return { technician, stop: technician || change.fromSequence !== change.toSequence, time: minute(change.fromStart) !== minute(change.toStart) };
}

export function changedAppointmentIds(changes: readonly PlanChange[]): Set<string> {
  return new Set(changes.map(change => change.appointmentId));
}

/** Every technician whose route gains, loses or reorders a visit; a retimed visit leaves the route's line unchanged. */
export function changedRouteTechnicianIds(changes: readonly PlanChange[]): Set<string> {
  const ids = new Set<string>();
  for (const change of changes) {
    if (changeKind(change) === "Retimed") continue;
    ids.add(change.fromTechnicianId);
    ids.add(change.toTechnicianId);
  }
  return ids;
}

/** Technician-days the commit writes new versions of: every technician a change touches. */
export function touchedTechnicianIds(changes: readonly PlanChange[]): Set<string> {
  return new Set(changes.flatMap(change => [change.fromTechnicianId, change.toTechnicianId]));
}

export function totalsDelta(before: PlanTotals | null, after: PlanTotals | null): TotalsDelta {
  if (before === null || after === null) return { seconds: null, meters: null, costCents: null };
  return { seconds: after.seconds - before.seconds, meters: after.meters - before.meters,
    costCents: before.costCents === null || after.costCents === null ? null : after.costCents - before.costCents };
}

const MINUS = "−";

/** Drive time as "6h 42m", or "42 min" under an hour. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`Invalid duration ${seconds}`);
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Distance in miles: one decimal under ten miles, whole miles above. */
export function formatMiles(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) throw new Error(`Invalid distance ${meters}`);
  const miles = meters / 1609.344;
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles).toLocaleString("en-US")} mi`;
}

/** Whole dollars, as the board's tiles show cost. */
export function formatDollars(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`Invalid cents ${cents}`);
  const dollars = Math.round(Math.abs(cents) / 100).toLocaleString("en-US");
  return `${cents < 0 ? MINUS : ""}$${dollars}`;
}

/** A signed change for a delta pill, or "No change" when it rounds to nothing. */
export function formatDelta(kind: "seconds" | "meters" | "costCents", value: number): string {
  const sign = value < 0 ? MINUS : "+";
  const size = Math.abs(value);
  const text = kind === "seconds" ? formatDuration(size) : kind === "meters" ? formatMiles(size) : formatDollars(size);
  if (text === "0 min" || text === "0.0 mi" || text === "$0") return "No change";
  return `${sign}${text}`;
}
