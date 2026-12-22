/** How a day is laid out in columns: minutes of the metro's own day, and where they fall between the first and last hour. */

const DAY = 1440;

/** The minute of its day an instant falls on in a time zone, held to `date`: 0 before that day and 1440 after it. */
export function minuteOn(instant: Date, date: string, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? "";
  const day = `${part("year")}-${part("month")}-${part("day")}`;
  return day < date ? 0 : day > date ? DAY : Number(part("hour")) * 60 + Number(part("minute"));
}

export interface Span { startMin: number; endMin: number }

/** The whole hours that hold every span, and at least 8 a.m. to 5 p.m. */
export function hoursOf(spans: readonly Span[]): { from: number; to: number } {
  return { from: Math.floor(Math.min(8 * 60, ...spans.map(span => span.startMin)) / 60), to: Math.ceil(Math.max(17 * 60, ...spans.map(span => span.endMin)) / 60) };
}

/** Where a span is drawn, in percent of the hours' height. */
export function placeSpan(span: Span, hours: { from: number; to: number }): { top: string; height: string } {
  const start = hours.from * 60, length = (hours.to - hours.from) * 60;
  const percent = (minutes: number) => `${Math.round(minutes / length * 10_000) / 100}%`;
  return { top: percent(span.startMin - start), height: percent(span.endMin - span.startMin) };
}

/** "8 AM", an hour of the day from 0 to 24. */
export const hourText = (hour: number): string => `${hour % 12 === 0 ? 12 : hour % 12} ${hour % 24 < 12 ? "AM" : "PM"}`;
/** "9:05 AM", a minute of the day. */
export const minuteText = (minute: number): string => `${Math.floor(minute / 60) % 12 === 0 ? 12 : Math.floor(minute / 60) % 12}:${String(minute % 60).padStart(2, "0")} ${minute % DAY < 720 ? "AM" : "PM"}`;
