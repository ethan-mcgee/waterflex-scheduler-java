import type { PublicSnapshot } from "./publicApi";
import type { DrawnStretch } from "./apiScheduleDriveCore";
import type { LunchOrder, UnheldReason } from "./lunchBreak";
import type { DayLine, DayPart } from "./lunchCheck";
import { required } from "./contracts";
import { zoneOffsetMs } from "./zonedTime";

/**
 * Why a booked technician-day has no room for a lunch, as the check of a lunch change shows it: the visits at their
 * planned starts, the drives between them, and the longest free time a lunch could have had. The scheduler decides
 * whether a day holds; this only works out the picture, by the scheduler's own rule (PlannedStartTiming): a lunch is
 * taken at the start point before the first drive, beside a visit on the side its order allows, or at the end point
 * after the last drive. Where the picture would not agree with the scheduler's answer, it says nothing about free time.
 */

const MINUTE_MS = 60_000;
interface Span { start: number; end: number }
/** A place a lunch could be taken in, and the drive that would move with it when it is not where it is drawn anyway. */
interface Place extends Span { drive?: { index: number } & Span }

/** An instant as minutes of `date` on the clock of `timeZone`, which is what a shift and a lunch window are written in. */
function wallMinute(instant: number, date: string, timeZone: string): number {
  return Math.round((instant + zoneOffsetMs(instant, timeZone) - Date.parse(`${date}T00:00:00Z`)) / MINUTE_MS);
}

/** The parts of a shift between its absences, in order. */
function workingIntervals(day: PublicSnapshot["technicianDays"][number]): Span[] {
  const intervals: Span[] = [];
  let from = Date.parse(day.shift.start);
  for (const absence of day.absences.map(({ start, end }) => ({ start: Date.parse(start), end: Date.parse(end) })).sort((a, b) => a.start - b.start)) {
    if (absence.start > from) intervals.push({ start: from, end: absence.start });
    from = Math.max(from, absence.end);
  }
  const end = Date.parse(day.shift.end);
  if (end > from) intervals.push({ start: from, end });
  return intervals;
}

const within = (part: Span, whole: Span) => part.start >= whole.start && part.end <= whole.end;

/** Every place the order allows a lunch in, among `visits` and their `drives` in the working interval `work`. */
function places(visits: readonly Span[], drives: readonly number[], work: Span, window: Span, order: LunchOrder): Place[] {
  const found: Place[] = [], add = (start: number, end: number, drive?: Place["drive"]) => found.push({ start: Math.max(start, window.start), end: Math.min(end, window.end), drive });
  const leg = (index: number) => required(drives[index], "A stretch's drive");
  const first = required(visits[0], "A stretch's first visit"), last = required(visits.at(-1), "A stretch's last visit");
  // Off the clock at the start point, before the first drive.
  add(window.start, first.start - leg(0));
  for (const [index, visit] of visits.entries()) {
    const before = visits[index - 1], next = visits[index + 1], drive = leg(index), after = leg(index + 1);
    if (order === "LUNCH_THEN_DRIVE") {
      const end = next === undefined ? work.end - after : next.start - after;
      add(visit.end, end, next === undefined ? { index: index + 1, start: Math.min(end, window.end), end: Math.min(end, window.end) + after } : undefined);
    } else {
      const start = before === undefined ? work.start + drive : before.end + drive;
      add(start, visit.start, before === undefined ? { index, start: Math.max(start, window.start) - drive, end: Math.max(start, window.start) } : undefined);
    }
  }
  // Off the clock at the end point, after the last drive.
  add(last.end + leg(visits.length), window.end);
  return found;
}

/**
 * One technician's day around lunch, on the `axis` the check shows (minutes of the day). Null when a visit has no place
 * in a working stretch, so the day cannot be drawn. `order` says on which side of a lunch each drive stands.
 */
export function lunchLine(snapshot: PublicSnapshot, technicianId: string, serviceDate: string, stretches: readonly DrawnStretch[], reason: UnheldReason, order: LunchOrder, axis: Span): DayLine | null {
  const { timeZone } = snapshot, day = snapshot.technicianDays.find(each => each.technicianId === technicianId && each.serviceDate === serviceDate);
  if (day === undefined) throw new Error(`${technicianId} does not work on ${serviceDate} in the snapshot`);
  const work = workingIntervals(day), lunch = reason === "NO_ROOM_FOR_LUNCH" ? day.lunch : undefined;
  if (reason === "NO_ROOM_FOR_LUNCH" && lunch === undefined) throw new Error(`${technicianId} has no room for a lunch the day does not carry`);
  const window = lunch === undefined ? null : { start: Date.parse(lunch.earliestStart), end: Date.parse(lunch.latestEnd) };
  const parts: Array<Span & { kind: DayPart["kind"] }> = [];
  let freeMinutes: number | null = null;
  for (const stretch of stretches) {
    const visits = stretch.appointmentIds.map(id => {
      const visit = snapshot.appointments.find(each => each.id === id);
      if (visit === undefined) throw new Error(`The scheduler drew visit ${id}, which is not in the snapshot`);
      const start = Date.parse(visit.plannedStart);
      return { start, end: start + visit.durationMinutes * MINUTE_MS };
    });
    const interval = work.find(each => visits.every(visit => within(visit, each)));
    if (interval === undefined) return null;
    const legs = stretch.legs.map(leg => leg.minutes * MINUTE_MS);
    // A drive between two visits ends as the next one starts, or begins as the last one ends, whichever side lunch leaves it.
    const drives = legs.map((length, index): Span => {
      const before = visits[index - 1], next = visits[index];
      if (next !== undefined && (before === undefined || order === "LUNCH_THEN_DRIVE")) return { start: next.start - length, end: next.start };
      if (before === undefined) throw new Error("A stretch has one more drive than it has visits");
      return { start: before.end, end: before.end + length };
    });
    if (window !== null && lunch !== undefined && within(window, interval)) {
      const roomiest = places(visits, legs, interval, window, order).reduce((best, place) => place.end - place.start > best.end - best.start ? place : best);
      const free = Math.max(0, Math.floor((roomiest.end - roomiest.start) / MINUTE_MS));
      // The scheduler found no room where this finds enough: something else is in the way, so no free time is claimed.
      if (free < lunch.durationMinutes) {
        freeMinutes = free;
        if (free > 0) {
          parts.push({ kind: "free", start: roomiest.start, end: roomiest.start + free * MINUTE_MS });
          if (roomiest.drive !== undefined) drives[roomiest.drive.index] = { start: roomiest.drive.start, end: roomiest.drive.end };
        }
      }
    }
    parts.push(...visits.map(visit => ({ kind: "visit" as const, ...visit })), ...drives.map(drive => ({ kind: "drive" as const, ...drive })));
  }
  const shown = parts.map(({ kind, start, end }) => ({ kind, start: Math.max(axis.start, wallMinute(start, serviceDate, timeZone)), end: Math.min(axis.end, wallMinute(end, serviceDate, timeZone)) }));
  return { parts: shown.filter(part => part.start < part.end).sort((a, b) => a.start - b.start || a.end - b.end), freeMinutes };
}
