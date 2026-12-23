import { date as dateContract, required } from "./contracts";
// Mirrors engine/app/scheduling/timeutil.py's local_midnight_utc /
// tomorrow_in_tz: converts a metro's local calendar day to the UTC instant
// the engine uses as `appointment.serviceDate`, without a date library.

export function localMidnightUtc(dateStr: string, tz: string): Date {
  dateContract.parse(dateStr);
  const parts = dateStr.split("-").map(Number);
  const [y, m, d] = [required(parts[0]), required(parts[1]), required(parts[2])];
  // The target, encoded naively as if it were already a UTC instant —
  // this is what we compare each guess's local wall-clock reading
  // against. It must stay fixed across iterations (not be re-derived from
  // the current guess), or each pass just re-applies the same offset.
  const targetAsUtc = Date.UTC(y, m - 1, d, 0, 0, 0);

  let guess = new Date(targetAsUtc);

  // Two-pass convergence: format the guess in `tz`, see what local
  // wall-clock time it produced, and correct by the difference between
  // that and the fixed target. One pass is enough unless the correction
  // crosses a DST boundary; two is safe.
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(guess);
    const get = (type: string) => Number(required(parts.find((p) => p.type === type)?.value, `Calendar ${type}`));
    const shownAsUtc = Date.UTC(
      get("year"),
      get("month") - 1,
      get("day"),
      get("hour") % 24,
      get("minute"),
      get("second")
    );
    const diff = shownAsUtc - targetAsUtc;
    guess = new Date(guess.getTime() - diff);
  }
  return guess;
}

export function tomorrowInTz(tz: string): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(required(parts.find((p) => p.type === type)?.value, `Calendar ${type}`));
  const todayUtcMidnight = Date.UTC(get("year"), get("month") - 1, get("day"));
  const tomorrow = new Date(todayUtcMidnight + 24 * 60 * 60 * 1000);
  return tomorrow.toISOString().slice(0, 10);
}

/** Add calendar days to a YYYY-MM-DD value without applying a timezone offset. */
export function addCalendarDays(dateStr: string, days: number): string {
  if (!Number.isInteger(days)) throw new Error("Calendar day offset must be an integer");
  const value = new Date(`${dateContract.parse(dateStr)}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Return the Monday that contains the supplied local calendar date. */
export function mondayOfWeek(dateStr: string): string {
  const value = new Date(`${dateContract.parse(dateStr)}T00:00:00Z`);
  const daysSinceMonday = (value.getUTCDay() + 6) % 7;
  value.setUTCDate(value.getUTCDate() - daysSinceMonday);
  return value.toISOString().slice(0, 10);
}

export function weekDates(monday: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addCalendarDays(monday, index));
}

export function calendarDateInTz(value: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const get = (type: string) => required(parts.find((part) => part.type === type)?.value, `Calendar ${type}`);
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function todayInTz(tz: string, now = new Date()): string {
  return calendarDateInTz(now, tz);
}

// Mirrors ScheduleCutoff.frozen in the scheduler service: a service day freezes at 06:00 in the metro's (and so the
// client's) time zone. The server stays the authority; this only keeps the picker from offering a day it will reject.
export function earliestMoveDate(timeZone: string, now = new Date()): string {
  const today = todayInTz(timeZone, now);
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" })
    .formatToParts(now).find(part => part.type === "hour")?.value);
  return Number.isFinite(hour) && hour >= 6 ? addCalendarDays(today, 1) : today;
}

// User-facing MM/DD/YYYY entry. Slashes are inserted while the text still looks like a date; anything else
// (letters, extra characters) is left as typed so the field can flag it instead of blocking the keystroke.
// A separator is only emitted once a digit follows it, so backspace can always delete the last digit.
export function maskUsDate(input: string): string {
  if (!/^[\d/]*$/.test(input)) return input;
  const digits = input.replace(/\D/g, "");
  if (digits.length > 8) return input;
  const month = digits.slice(0, 2);
  const day = digits.slice(2, 4);
  const year = digits.slice(4, 8);
  return [month, day, year].filter(part => part.length > 0).join("/");
}

export function formatUsDate(isoDate: string): string {
  dateContract.parse(isoDate);
  return `${isoDate.slice(5, 7)}/${isoDate.slice(8, 10)}/${isoDate.slice(0, 4)}`;
}

/** A date where there is little room, "12/14/26", as momentText writes the day of a moment. */
export function shortUsDate(isoDate: string): string {
  dateContract.parse(isoDate);
  return `${isoDate.slice(5, 7)}/${isoDate.slice(8, 10)}/${isoDate.slice(2, 4)}`;
}

// Returns YYYY-MM-DD for a real calendar date typed as MM/DD/YYYY, otherwise null.
export function parseUsDate(input: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(input.trim());
  if (!match) return null;
  const iso = `${match[3]}-${match[1]}-${match[2]}`;
  return dateContract.safeParse(iso).success ? iso : null;
}

/**
 * A visit's start and end as its card shows them, "1:30 - 3:30 PM": in the metro's time zone, with the day period written
 * once when both ends share it. A locale that writes no day period (a 24-hour clock) shows both times whole.
 */
export function formatTimeRange(start: string, end: string, timeZone: string, locale?: string): string {
  const format = new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" });
  const startDate = new Date(start), endDate = new Date(end);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) throw new Error(`A visit has an unreadable time: ${start} to ${end}`);
  const startParts = format.formatToParts(startDate);
  const period = (parts: Intl.DateTimeFormatPart[]) => parts.find(part => part.type === "dayPeriod")?.value;
  const startPeriod = period(startParts);
  const shared = startPeriod !== undefined && startPeriod === period(format.formatToParts(endDate));
  const startText = shared ? startParts.filter(part => part.type !== "dayPeriod").map(part => part.value).join("").trim() : format.format(startDate);
  return `${startText} - ${format.format(endDate)}`;
}

/**
 * A moment as the portal writes one, "12/22/26, 9:00 AM", on the clock of `timeZone`. Some browsers put a narrow space
 * before AM and PM and the server does not, so it is made a plain one and both draw the same text.
 */
export function momentText(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "2-digit", day: "2-digit", year: "2-digit", hour: "numeric", minute: "2-digit" }).format(new Date(value))
    .replaceAll("\u202f", " ");
}

/** "12 to 4 PM", "8 AM to 12 PM" or "9:30 to 11:30 AM": a window as it is said to a customer, in the metro's time. */
export function arrivalText(window: { start: string; end: string }, timezone: string): string {
  const said = (value: string) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).formatToParts(new Date(value));
    const of = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? "";
    return { clock: of("minute") === "00" ? of("hour") : `${of("hour")}:${of("minute")}`, half: of("dayPeriod") };
  };
  const start = said(window.start), end = said(window.end);
  return `${start.clock}${start.half === end.half ? "" : ` ${start.half}`} to ${end.clock} ${end.half}`;
}
