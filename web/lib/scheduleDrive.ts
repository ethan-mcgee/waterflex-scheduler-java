import { z } from "zod";
import { lunchOrder, UNHELD_REASONS, type LunchOrder } from "./lunchBreak";
import type { RouteInsertions } from "./insertionContract";
import { findGap, type Original, type Spot } from "./placementRules";

/**
 * The drive times the schedule draws around each visit (GET /api/schedule/drive), browser-safe so the page checks the
 * answer before it draws from it. Minutes are the scheduler's buffered minutes: the road time plus the client's travel
 * buffer, which is the time the schedule allows between one visit and the next.
 */

const id = z.string().min(1).max(128);
const anchor = z.enum(["HOME", "DEPOT"]);
const leg = z.object({ seconds: z.int().min(0), meters: z.int().min(0), minutes: z.int().min(0) }).strict();
// A working stretch (a day, or the part of it between approved absences): the start point, its stops, the end point.
const segment = z.object({ appointmentIds: z.array(id).min(1), legs: z.array(leg) }).strict()
  .refine(value => value.legs.length === value.appointmentIds.length + 1, "A working stretch has one leg more than it has stops");
// The technician's unpaid lunch as the scheduler places it around the planned starts (spec 1.13.0), with the client's
// lunch order it was placed under, which says on which side of the lunch the drive beside it is drawn.
const lunch = z.object({ start: z.iso.datetime(), end: z.iso.datetime(), order: lunchOrder }).strict()
  .refine(value => Date.parse(value.start) < Date.parse(value.end), "A lunch ends after it starts");
// A technician-day that does not hold at its planned starts (spec 1.13.0): no place its lunch order allows holds the
// lunch, a planned start cannot be kept, or the technician lacks a qualification. `window` is the lunch window the day
// carries, where the page marks the problem, or null when it carries none.
const unheld = z.object({ reason: z.enum(UNHELD_REASONS),
  window: z.object({ start: z.iso.datetime(), end: z.iso.datetime() }).strict()
    .refine(value => Date.parse(value.start) < Date.parse(value.end), "A lunch window ends after it starts").nullable() }).strict()
  .refine(value => value.reason !== "NO_ROOM_FOR_LUNCH" || value.window !== null, "A day without room for its lunch carries a lunch window");
// Every technician working the day, with the start and end points a placed visit would drive from and to; a day with no
// visits, or one the scheduler could not draw, has no stretches. Lunch is required and null when the day has none or
// does not hold at its planned starts; `unheld` is required and null unless the day does not hold, and never both.
const technicianDrive = z.object({ technicianId: id, departure: anchor, returnTo: anchor, segments: z.array(segment), lunch: lunch.nullable(),
  unheld: unheld.nullable() }).strict()
  .refine(value => value.lunch === null || value.unheld === null, "A day that does not hold has no timed lunch");

export const scheduleDrive = z.object({
  serviceDate: z.iso.date(),
  /**
   * The order of the client's lunch rule in effect on this date (the rule is dated), which says which visit each drive
   * between two visits is drawn with, with or without a lunch: the visit it leads to under lunch then drive, the visit
   * it leaves under drive then lunch.
   */
  lunchOrder,
  technicians: z.array(technicianDrive),
  /** Technician-days the scheduler could not draw, with its reason; their visits are shown without drive times. */
  skipped: z.array(z.object({ technicianId: id, message: z.string().min(1) }).strict()),
}).strict().refine(value => value.technicians.every(technician => technician.lunch === null || technician.lunch.order === value.lunchOrder),
  "Every lunch is timed under the client's lunch order");

export type ScheduleDrive = z.infer<typeof scheduleDrive>;
export type DriveAnchor = z.infer<typeof anchor>;

/** The drive into and out of one visit. A leg between two visits is the drive out of one and the drive into the other. */
export interface VisitDrive {
  /** The drive in: from the previous stop, or from the start point to the first visit of a working stretch. */
  before: { minutes: number; from: DriveAnchor | "PREVIOUS" };
  /** The drive out: to the next stop, or to the end point after the last visit of a working stretch. */
  after: { minutes: number; to: DriveAnchor | "NEXT" };
}

/** The legs drawn as part of one visit's block; null where the leg is drawn with the visit at its other end. */
export interface AttachedDrive { before: VisitDrive["before"] | null; after: VisitDrive["after"] | null }

/**
 * Which of a visit's legs its block draws, so every leg is drawn once, with the visit the client's lunch order ties it
 * to. Lunch then drive: a technician eats where a job ended and then drives on, so the drive belongs to the visit it
 * leads to. Drive then lunch: the technician drives on as a job ends and eats on arrival, so the drive belongs to the
 * visit it leaves. The legs from the start point and to the end point have a visit at one end only, so they are drawn
 * with it under either order.
 */
export function attachedDrive(drive: VisitDrive, order: LunchOrder): AttachedDrive {
  if (order === "LUNCH_THEN_DRIVE") return { before: drive.before, after: drive.after.to === "NEXT" ? null : drive.after };
  return { before: drive.before.from === "PREVIOUS" ? null : drive.before, after: drive.after };
}

/** The minutes of a visit's legs counted once across its day: its drive out, and its drive in only from the start point. */
export function ownDriveMinutes(drive: VisitDrive): number {
  return (drive.before.from === "PREVIOUS" ? 0 : drive.before.minutes) + drive.after.minutes;
}

/**
 * The drive into and out of every visit in the answer. Waiting for a window to open is the time left between one
 * visit's block and the next.
 */
export function visitDrives(drive: ScheduleDrive): Map<string, VisitDrive> {
  const drives = new Map<string, VisitDrive>();
  for (const technician of drive.technicians) {
    for (const stretch of technician.segments) {
      stretch.appointmentIds.forEach((appointmentId, index) => {
        const before = stretch.legs[index], after = stretch.legs[index + 1];
        if (before === undefined || after === undefined) throw new Error(`Stop ${appointmentId} is missing a drive beside it`);
        const last = index === stretch.appointmentIds.length - 1;
        drives.set(appointmentId, {
          before: { minutes: before.minutes, from: index === 0 ? technician.departure : "PREVIOUS" },
          after: { minutes: after.minutes, to: last ? technician.returnTo : "NEXT" },
        });
      });
    }
  }
  return drives;
}

/** A visit on the day timeline, in local minutes after midnight, with the drive drawn around it. */
export interface TimedVisit { id: string; start: number; end: number; drive: VisitDrive }

/** The one drive leg a lunch separates from its visit's block: drawn at the lunch's edge rather than the visit's. */
export interface LunchSplit { appointmentId: string; edge: "before" | "after" }

/**
 * Which drive leg, if any, the calendar draws on the far side of the lunch, so the day reads in the client's lunch
 * order. Every leg is otherwise drawn against the visit `attachedDrive` gives it to, which already leaves a lunch
 * between two visits clear of the drive: the drive starts after the lunch under lunch then drive, and ends before it
 * under drive then lunch. Only a leg to or from an end point can need moving.
 *
 * - LUNCH_THEN_DRIVE: a lunch after the last visit of a stretch is eaten there before the drive to the end point, so
 *   that drive starts when the lunch ends. A lunch before any visit is taken at the start point, before the drive out,
 *   which is already drawn against the first visit.
 * - DRIVE_THEN_LUNCH: a lunch before the first visit of a stretch is eaten there on arrival, so the drive in from the
 *   start point ends when the lunch starts. A lunch after the last visit is taken at the end point, after the drive
 *   back, which is already drawn against the last visit.
 *
 * @param visits the technician's visits that day in time order
 * @param lunch the lunch as the scheduler timed it, in the same local minutes
 */
export function lunchSplit(visits: readonly TimedVisit[], lunch: { start: number; end: number; order: LunchOrder }): LunchSplit | null {
  if (lunch.order === "LUNCH_THEN_DRIVE") {
    const before = visits.findLast(visit => visit.end <= lunch.start);
    return before === undefined || before.drive.after.to === "NEXT" ? null : { appointmentId: before.id, edge: "after" };
  }
  const after = visits.find(visit => visit.start >= lunch.end);
  return after === undefined || after.drive.before.from === "PREVIOUS" ? null : { appointmentId: after.id, edge: "before" };
}

/** Each drawn technician's buffered drive minutes for the day, every leg counted once; a day with no visits has none. */
export function driveMinutes(drive: ScheduleDrive): Map<string, number> {
  return new Map(drive.technicians.filter(technician => technician.segments.length > 0).map(technician => [technician.technicianId,
    technician.segments.reduce((total, stretch) => total + stretch.legs.reduce((sum, item) => sum + item.minutes, 0), 0)]));
}

/** Where each technician working the day starts and ends. */
export type Endpoints = ReadonlyMap<string, { departure: DriveAnchor; returnTo: DriveAnchor }>;

export function driveEndpoints(drive: ScheduleDrive): Endpoints {
  return new Map(drive.technicians.map(technician => [technician.technicianId, { departure: technician.departure, returnTo: technician.returnTo }]));
}

/** The drive drawn while a visit is being placed: the day's visits with their legs as they would be, and the placed visit's own. */
export interface DrivePreview { visits: Map<string, VisitDrive>; placed: VisitDrive | null }

/**
 * The drive around every visit as it would be with the subject at `spot`, from the cached insertion answer alone, so a
 * dispatcher can move it again and again without another request. A moved appointment leaves its place: the visit
 * before it now drives straight to the one after it, the answer's `replaced` leg, since the answer was computed without
 * it. At `spot`, the visit before drives to the subject (`toJob`) and the subject drives on (`fromJob`); a first or last
 * place drives from or to the technician's start or end point. Each leg is changed on both visits it joins. A leg the
 * answer cannot give is not drawn at all: both neighbors are shown without drive rather than with a leg that no longer
 * exists. `spot` null previews only the removal.
 */
export function previewDrives(visits: ReadonlyMap<string, VisitDrive>, endpoints: Endpoints, answer: RouteInsertions,
  original: Original | null, spot: Spot | null): DrivePreview {
  const next = new Map(visits);
  const update = (id: string | undefined, change: (drive: VisitDrive) => VisitDrive) => {
    if (id === undefined) return;
    const drive = next.get(id);
    if (drive !== undefined) next.set(id, change(drive));
  };
  if (original !== null) {
    next.delete(original.appointmentId);
    const { afterAppointmentId: after, beforeAppointmentId: before } = original;
    const closed = findGap(answer, { technicianId: original.technicianId, serviceDate: original.serviceDate,
      ...(after === undefined ? {} : { afterAppointmentId: after }), ...(before === undefined ? {} : { beforeAppointmentId: before }) });
    const leg = closed?.gap.replaced?.bufferedMinutes, ends = endpoints.get(original.technicianId);
    if (leg === undefined || ends === undefined) {
      if (after !== undefined) next.delete(after);
      if (before !== undefined) next.delete(before);
    } else {
      update(after, drive => ({ ...drive, after: { minutes: leg, to: before === undefined ? ends.returnTo : "NEXT" } }));
      update(before, drive => ({ ...drive, before: { minutes: leg, from: after === undefined ? ends.departure : "PREVIOUS" } }));
    }
  }
  if (spot === null) return { visits: next, placed: null };
  const found = findGap(answer, spot), ends = endpoints.get(spot.technicianId);
  const toJob = found?.gap.toJob?.bufferedMinutes, fromJob = found?.gap.fromJob?.bufferedMinutes;
  const { afterAppointmentId: after, beforeAppointmentId: before } = spot;
  if (toJob === undefined || fromJob === undefined || ends === undefined) {
    // No road route here: the visit before can no longer be said to drive to the visit after.
    if (after !== undefined) next.delete(after);
    if (before !== undefined) next.delete(before);
    return { visits: next, placed: null };
  }
  update(after, drive => ({ ...drive, after: { minutes: toJob, to: "NEXT" } }));
  update(before, drive => ({ ...drive, before: { minutes: fromJob, from: "PREVIOUS" } }));
  return { visits: next, placed: { before: { minutes: toJob, from: after === undefined ? ends.departure : "PREVIOUS" },
    after: { minutes: fromJob, to: before === undefined ? ends.returnTo : "NEXT" } } };
}

/** What a drive band says: "17 min from depot", "12 min from previous stop", "12 min to next stop", "15 min to home". */
export function driveLabel(minutes: number, place: { from: DriveAnchor | "PREVIOUS" } | { to: DriveAnchor | "NEXT" }): string {
  const name = (value: DriveAnchor) => value === "HOME" ? "home" : "depot";
  if ("from" in place) return place.from === "PREVIOUS" ? `${minutes} min from previous stop` : `${minutes} min from ${name(place.from)}`;
  return place.to === "NEXT" ? `${minutes} min to next stop` : `${minutes} min to ${name(place.to)}`;
}
