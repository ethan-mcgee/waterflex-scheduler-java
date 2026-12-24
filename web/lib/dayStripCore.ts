/** How days are named and shown in a row, with something on its way along them: a lunch check's days, and an overnight run's. */

const SHORT_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
/** "Tue, Jan 12", read as the date itself rather than a moment in some time zone. */
export function shortDay(date: string): string {
  return SHORT_DAY.format(new Date(`${date}T12:00:00Z`));
}

/** The first of the `shown` days a long row has in sight, so that day number `day` is among them, near the middle. */
export function firstShown(total: number, day: number, shown: number): number {
  return Math.max(0, Math.min(day - Math.floor(shown / 2), total - shown));
}
