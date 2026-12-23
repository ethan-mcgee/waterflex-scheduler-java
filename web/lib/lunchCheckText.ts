import type { LunchRule } from "./lunchBreak";
import type { BlockedTechnician, LunchCheckProgress } from "./lunchCheck";
import { clockText, dayText } from "./optimizerExamplesCore";

/** What the window that checks a lunch change says, from the change and as much of the check as has come. */

/** A change being checked: the rule it takes the place of, and the one it puts in effect. */
export interface CheckedChange {
  kind: "RULE" | "CANCEL"; from: LunchRule; to: LunchRule;
  /** For a cancelled change: the rule it goes back to is today's, not another change still to come. */
  toToday: boolean;
}

/**
 * Where a check stands. `clear`: no booked day is in the way. `wait`: some are, and the change can start after them, or,
 * for a cancelled one, not be cancelled yet. `failed`: it did not finish. `stale`: the schedule moved since. `replaced`:
 * someone else changed the lunch break since, so this change would be on top of one nobody here has seen.
 */
export type CheckPhase = "running" | "clear" | "wait" | "failed" | "stale" | "replaced";

export interface CheckWords {
  title: string; line: string;
  /** The button that makes the change, and what it says while it does; null when there is nothing to press. */
  action: { text: string; busy: string } | null;
}

const SHORT_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
/** "Tue, Jan 12", read as the date itself rather than a moment in some time zone. */
export function shortDay(date: string): string {
  return SHORT_DAY.format(new Date(`${date}T12:00:00Z`));
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** `failure` is what the check said when it stopped by itself, or null when it only broke off. */
export function checkWords(change: CheckedChange, progress: LunchCheckProgress, phase: CheckPhase, failure: { message: string; busy: boolean } | null = null): CheckWords {
  const { from, to } = change, cancel = change.kind === "CANCEL", { start, days, end } = progress;
  const newLunch = from.enabled && to.enabled, starts = to.enabled ? "Start" : "Stop", theLunch = newLunch ? "the new lunch" : "lunch";
  const oldLunch = change.toToday ? "today's lunch" : "the lunch before it";
  if (phase === "stale") return { title: "The Schedule Changed", line: "The schedule changed after this check, so its answer is out of date. Nothing was saved.", action: null };
  if (phase === "replaced") return { title: "The Lunch Break Changed", line: "Someone else changed the lunch break after this check, so its answer is out of date. Nothing was saved.", action: null };
  if (phase === "failed") {
    const why = failure === null ? "The check stopped before it was done. Nothing was saved. Try again shortly."
      : failure.busy ? "The scheduler is busy, so the check stopped early. Nothing was saved. Try again shortly." : `${failure.message.replace(/[.]?$/, ".")} Nothing was saved.`;
    return { title: "The Check Did Not Finish", line: why, action: null };
  }
  const title = "Checking Booked Days";
  if (phase === "running" || start === null) {
    const next = start?.dates[days.length];
    if (next === undefined) return { title, line: start === null ? "Looking up the booked days." : "", action: null };
    return { title, line: to.enabled ? `Fitting ${cancel ? oldLunch : `a ${to.durationMinutes} min lunch`} into ${dayText(next)}.` : `Taking lunch out of ${dayText(next)}.`, action: null };
  }
  const blocked = days.filter(day => day.blocked.length > 0), last = blocked.at(-1), startDate = end?.kind === "done" ? end.startDate : start.immediateDate;
  const action = cancel ? { text: "Cancel the Change", busy: "Cancelling" } : { text: `${starts} ${shortDay(startDate)}`, busy: to.enabled ? "Starting" : "Stopping" };
  const canStart = `${newLunch ? "New Lunch" : "Lunch"} Can ${starts} ${shortDay(startDate)}`;
  if (last === undefined) {
    if (cancel) return { title: "The Change Can Be Cancelled", line: `Every booked day ${to.enabled ? `has room for ${oldLunch}` : "works without lunch"}. No appointments move.`, action };
    const soon = start.immediateDate === start.today, when = `${soon ? "Today's routes are not set yet" : "Today's routes were set at 6 AM"}, so it can ${lower(starts)} ${soon ? "today" : "tomorrow"}, ${dayText(startDate)}.`;
    return { title: canStart, line: `${start.dates.length === 0 ? "No days are booked, so nothing is in the way." : `Every booked day ${to.enabled ? "has room for it" : "works without it"}.`} ${when}`, action };
  }
  // A new order alone says which side of the drive the lunch now needs its room on.
  const side = newLunch && from.order !== to.order ? to.order === "DRIVE_THEN_LUNCH" ? " after the drive" : " before the drive" : "";
  const need = cancel ? oldLunch : `a ${to.durationMinutes} min lunch${side}`, lastDay = dayText(last.serviceDate), crowd = blocked.length === 1 ? last.blocked.length : 0;
  const fits = blocked.every(day => day.blocked.every(each => each.reason === "NO_ROOM_FOR_LUNCH"));
  const first = blocked[0], days2 = first === undefined || blocked.length !== 2 ? null : `${dayText(first.serviceDate)} and ${dayText(last.serviceDate)}`;
  const why = !fits ? blocked.length === 1 ? `${lastDay} no longer fits as planned ${to.enabled ? `with ${need}` : "without lunch"}.`
    : `${days2 ?? `${blocked.length} booked days, the last on ${lastDay},`} no longer fit as planned ${to.enabled ? `with ${need}` : "without lunch"}.`
    : crowd > 1 ? `${crowd} technicians have no room for ${need} on ${lastDay}.`
    : blocked.length === 1 ? `${lastDay} has no room for ${need}.`
    : `${days2 ?? `${blocked.length} booked days, the last on ${lastDay},`} have no room for ${need}.`;
  if (cancel) return { title: "The Change Can't Be Cancelled Yet", line: `${why} Move those appointments first, then cancel the change.`, action: null };
  const after = crowd > 1 ? "that day" : blocked.length === 1 ? "it" : days2 !== null ? "them" : "the last one";
  return { title: canStart, line: `${why} Booked appointments keep their times, so ${theLunch} can ${lower(starts)} after ${after}.`, action };
}

/** What a blocked technician's last column says: how much of the lunch there is room for, or that the day no longer fits. */
export function blockedText(blocked: BlockedTechnician, lunchMinutes: number): string {
  if (blocked.reason !== "NO_ROOM_FOR_LUNCH") return "No Longer Fits";
  const free = blocked.line?.freeMinutes ?? null;
  return free === null ? "No Room" : `${free === 0 ? "None" : free} of ${lunchMinutes} min`;
}

/** The hours over the technicians' lines, in percent of a line. One near an end keeps inside it. */
export function axisMarks({ start, end }: { start: number; end: number }): { at: number; text: string; side: "start" | "middle" | "end" }[] {
  const step = [60, 120, 180, 240, 360].find(minutes => (end - start) / minutes <= 5) ?? 360, marks = [];
  for (let minute = Math.ceil(start / step) * step; minute <= end; minute += step) marks.push(minute);
  // A window with no whole hour in it is named by where it starts.
  return (marks.length === 0 ? [start] : marks).map(minute => {
    const at = (minute - start) / (end - start) * 100;
    return { at, text: clockText(minute), side: at < 8 ? "start" : at > 92 ? "end" : "middle" };
  });
}

/** The booked days a strip of days shows at a time, and the first of them: the day the check is on, or the day a change starts, stays in sight. */
export const STRIP_DAYS = 15;
export function firstShown(total: number, day: number): number {
  return Math.max(0, Math.min(day - Math.floor(STRIP_DAYS / 2), total - STRIP_DAYS));
}
