/**
 * The current time line on the day calendar: whether it is drawn and where. Pure, so it is unit tested; the calendar
 * reads the clock and calls it each minute.
 */

import { required } from "./contracts";
import { calendarDateInTz } from "./date";

/** Where the line sits, in minutes after the metro's local midnight, and the time its tag reads. */
export interface NowMark { minute: number; label: string }

/**
 * The current time on `date`'s timeline in the metro's time zone, or null when the line has no place there: the day on
 * screen is not the metro's today, or the time is before or after the hours the calendar shows.
 */
export function nowMark(date: string, timezone: string, timelineStart: number, timelineEnd: number, now: Date): NowMark | null {
  if (calendarDateInTz(now, timezone) !== date) return null;
  const minute = minuteInTz(now, timezone);
  if (minute < timelineStart || minute > timelineEnd) return null;
  return { minute, label: clockLabel(minute) };
}

/** Minutes after local midnight in `timezone`. A missing hour or minute is a mistake, never read as midnight. */
export function minuteInTz(value: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(value);
  const part = (type: "hour" | "minute") => {
    const read = Number(required(parts.find(item => item.type === type)?.value, `Clock ${type} in ${timezone}`));
    if (!Number.isInteger(read)) throw new Error(`Clock ${type} in ${timezone} is not a whole number`);
    return read;
  };
  return part("hour") * 60 + part("minute");
}

/** A clock reading with its minutes always shown, as the tag reads it: "9:05 AM", "12:00 PM". */
export function clockLabel(minute: number): string {
  const hour = Math.floor(minute / 60) % 24;
  return `${hour % 12 || 12}:${String(minute % 60).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

/** Milliseconds from `now` to the start of the next minute, when the line next moves. */
export function msToNextMinute(now: Date): number {
  return 60_000 - (now.getTime() % 60_000);
}
