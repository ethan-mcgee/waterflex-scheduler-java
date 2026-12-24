import type { PublicSnapshot } from "./publicApi";
import type { RouteEvaluation, RouteGeometry } from "./schedulerApi";
import type { LunchOrder, UnheldReason } from "./lunchBreak";
import type { DriveAnchor, ScheduleDrive } from "./scheduleDrive";

/**
 * The pure server side of the schedule's drive times: the scheduler draws the day's routes in their current order
 * (POST /api/v1/routes/geometry), and each leg's road seconds become the minutes the schedule allows for it.
 */

/**
 * The minutes the scheduler allows for a leg, as Monetary.bufferedMinutes computes them: the road seconds raised by the
 * travel buffer percentage, rounded up to a whole minute, plus the buffer's fixed minutes. `pct` is the snapshot's
 * decimal text ("0.15"), worked in exact integers so the rounding matches the scheduler's.
 */
export function bufferedMinutes(seconds: number, pct: string, extraMinutes: number): number {
  if (!Number.isSafeInteger(seconds) || seconds < 0 || !Number.isSafeInteger(extraMinutes) || extraMinutes < 0)
    throw new Error("Invalid travel buffer inputs");
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(pct);
  if (match === null) throw new Error(`Invalid travel buffer percentage ${pct}`);
  const whole = match[1] ?? "0", fraction = match[2] ?? "";
  const scale = 10n ** BigInt(fraction.length);
  const raised = BigInt(seconds) * (BigInt(whole + fraction) + scale), perMinute = 60n * scale;
  return Number((raised + perMinute - 1n) / perMinute) + extraMinutes;
}

/** A working stretch as the scheduler drew it: its visits in order, and the drive before, between and after them. */
export type DrawnStretch = ScheduleDrive["technicians"][number]["segments"][number];

/**
 * The stretches the scheduler drew for each technician of one day, with the minutes the schedule allows for each drive.
 * Stops are taken in sequence order and shared out to the stretches in turn, each taking one stop fewer than it has
 * legs. A drawing that does not match the snapshot is a fault, never something to guess around.
 */
export function drawnStretches(serviceDate: string, snapshot: PublicSnapshot, drawn: RouteGeometry | null): Map<string, DrawnStretch[]> {
  const { travelBufferPct, travelBufferMinutes } = snapshot.rates;
  const working = new Set(snapshot.technicianDays.filter(day => day.serviceDate === serviceDate).map(day => day.technicianId));
  const stretches = new Map<string, DrawnStretch[]>();
  for (const route of drawn?.routes ?? []) {
    const { technicianId } = route;
    if (route.serviceDate !== serviceDate) throw new Error(`The scheduler drew ${technicianId} on ${route.serviceDate}, not ${serviceDate}`);
    if (!working.has(technicianId)) throw new Error(`The scheduler drew ${technicianId}, who does not work on ${serviceDate} in the snapshot`);
    if (route.stops.length === 0) continue;
    const stops = [...route.stops].sort((a, b) => a.sequence - b.sequence).map(stop => stop.appointmentId);
    const bySegment = new Map<number, RouteGeometry["routes"][number]["legs"]>();
    for (const leg of route.legs) bySegment.set(leg.segment, [...(bySegment.get(leg.segment) ?? []), leg]);
    let taken = 0;
    const segments = [...bySegment.entries()].sort(([a], [b]) => a - b).map(([segment, legs]) => {
      const ordered = [...legs].sort((a, b) => a.legIndex - b.legIndex);
      if (ordered.some((leg, index) => leg.legIndex !== index))
        throw new Error(`The scheduler drew ${technicianId}'s stretch ${segment} with missing or repeated legs`);
      const appointmentIds = stops.slice(taken, taken + ordered.length - 1);
      if (ordered.length < 2 || appointmentIds.length !== ordered.length - 1)
        throw new Error(`The scheduler drew ${technicianId}'s stretch ${segment} with more legs than stops`);
      taken += appointmentIds.length;
      return { appointmentIds, legs: ordered.map(leg => ({ seconds: leg.seconds, meters: leg.meters,
        minutes: bufferedMinutes(leg.seconds, travelBufferPct, travelBufferMinutes) })) };
    });
    if (taken !== stops.length) throw new Error(`The scheduler drew ${technicianId} with stops outside every stretch`);
    stretches.set(technicianId, segments);
  }
  return stretches;
}

/**
 * The schedule's drive times for one day from the scheduler's drawing of it: every technician working the day with the
 * start and end points a placed visit would use, and the stretches of those the scheduler drew. `drawn` is null for a
 * day with no visits, which has nothing to draw. `lunchOrder` is the client's lunch rule's order on `serviceDate` (the
 * rule is dated), which the page draws the day's drive by, with or without a lunch.
 */
export function scheduleDriveOf(serviceDate: string, snapshot: PublicSnapshot, drawn: RouteGeometry | null,
  anchors: (technicianId: string) => { departure: DriveAnchor; returnTo: DriveAnchor }, evaluated: RouteEvaluation | null,
  lunchOrder: LunchOrder): ScheduleDrive {
  const { timed: lunches, unheld } = lunchesOf(serviceDate, snapshot, evaluated);
  for (const [technicianId, lunch] of lunches)
    if (lunch.order !== lunchOrder) throw new Error(`${technicianId}'s lunch was timed under ${lunch.order}, not the client's ${lunchOrder}`);
  const working = snapshot.technicianDays.filter(day => day.serviceDate === serviceDate).map(day => day.technicianId);
  const stretches = drawnStretches(serviceDate, snapshot, drawn);
  return { serviceDate, lunchOrder, technicians: working.map(technicianId => ({ technicianId, ...anchors(technicianId), segments: stretches.get(technicianId) ?? [],
    lunch: lunches.get(technicianId) ?? null, unheld: unheld.get(technicianId) ?? null })),
    skipped: (drawn?.skippedTechnicianDays ?? []).filter(day => day.serviceDate === serviceDate)
      .map(day => ({ technicianId: day.technicianId, message: day.message })) };
}

/** A technician's lunch as the scheduler timed it, with the lunch order the day was sent with. */
export interface TimedLunch { start: string; end: string; order: LunchOrder }

/**
 * A technician-day that does not hold at its planned starts (spec 1.13.0 `unheldTechnicianDays`), with the lunch window
 * its day carries, or null when it carries none.
 */
export interface UnheldLunch { reason: UnheldReason; window: { start: string; end: string } | null }

/**
 * Each technician's lunch as the scheduler places it around the visits' planned starts (POST /api/v1/routes/evaluate
 * with keepPlannedStarts, spec 1.13.0). Only a technician-day that carries a lunch has one. Each technician-day holds or
 * not on its own: one that holds has its lunch timed, and one that does not (no place for its lunch, or planned starts
 * that cannot be kept) is listed in `unheld` with the reason and its lunch window, rather than a lunch being guessed. A
 * day whose appointments are repeated or unassigned is not timed at all, so it has neither. `evaluated` is null when no
 * technician has lunch that day. Each lunch keeps the order its day was sent with, the rule the scheduler placed it under.
 */
export function lunchesOf(serviceDate: string, snapshot: PublicSnapshot, evaluated: RouteEvaluation | null):
  { timed: Map<string, TimedLunch>; unheld: Map<string, UnheldLunch> } {
  const carried = new Map<string, NonNullable<PublicSnapshot["technicianDays"][number]["lunch"]>>();
  const working = new Set<string>();
  for (const day of snapshot.technicianDays) {
    if (day.serviceDate !== serviceDate) continue;
    working.add(day.technicianId);
    if (day.lunch !== undefined) carried.set(day.technicianId, day.lunch);
  }
  const timed = new Map<string, TimedLunch>(), unheld = new Map<string, UnheldLunch>();
  if (evaluated === null) {
    if (carried.size > 0) throw new Error(`The day ${serviceDate} has lunches but was not timed`);
    return { timed, unheld };
  }
  if (evaluated.unheldTechnicianDays === undefined) throw new Error(`The day ${serviceDate} was timed again instead of at its planned starts`);
  for (const day of evaluated.unheldTechnicianDays) {
    if (day.serviceDate !== serviceDate) throw new Error(`The scheduler listed ${day.technicianId} on ${day.serviceDate}, not ${serviceDate}`);
    if (!working.has(day.technicianId)) throw new Error(`The scheduler listed ${day.technicianId}, who does not work on ${serviceDate} in the snapshot`);
    const lunch = carried.get(day.technicianId);
    if (day.reason === "NO_ROOM_FOR_LUNCH" && lunch === undefined)
      throw new Error(`The scheduler found no room for ${day.technicianId}'s lunch, but the day carries none`);
    unheld.set(day.technicianId, { reason: day.reason, window: lunch === undefined ? null : { start: lunch.earliestStart, end: lunch.latestEnd } });
  }
  for (const route of evaluated.routes) {
    if (route.serviceDate !== serviceDate) throw new Error(`The scheduler timed ${route.technicianId} on ${route.serviceDate}, not ${serviceDate}`);
    if (route.lunch === undefined) {
      if (carried.has(route.technicianId)) throw new Error(`The scheduler timed ${route.technicianId} without the lunch the snapshot carries`);
      continue;
    }
    const lunch = carried.get(route.technicianId);
    if (lunch === undefined) throw new Error(`The scheduler timed a lunch for ${route.technicianId}, whose day carries none`);
    timed.set(route.technicianId, { start: route.lunch.start, end: route.lunch.end, order: lunch.order });
  }
  return { timed, unheld };
}
