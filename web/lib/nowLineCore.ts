/**
 * The current time line on the day calendar: whether it is drawn and where. Pure, so it is unit tested; the calendar
 * reads the clock and calls it each minute.
 */

import { required } from "./contracts";
import { calendarDateInTz } from "./date";

/**
 * Where the line sits on `date`'s timeline, in minutes after the metro's local midnight, or null when it has no place
 * there: the day on screen is not the metro's today, or the time is before or after the hours the calendar shows.
 */
export function nowMinute(date: string, timezone: string, timelineStart: number, timelineEnd: number, now: Date): number | null {
  if (calendarDateInTz(now, timezone) !== date) return null;
  const minute = minuteInTz(now, timezone);
  if (minute < timelineStart || minute > timelineEnd) return null;
  return minute;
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

/** Milliseconds from `now` to the start of the next minute, when the line next moves. */
export function msToNextMinute(now: Date): number {
  return 60_000 - (now.getTime() % 60_000);
}
