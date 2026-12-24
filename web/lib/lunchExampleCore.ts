import type { LunchRule } from "./lunchBreak";

/**
 * The made-up day beside the lunch settings: the window a lunch may be in, and three routes with their lunch where the
 * order puts it. Like the page's other examples it never shows the client's own schedule (owner's decision, 2026-12-23).
 */

interface Span { start: number; end: number }
/** An appointment with the drives drawn on it: lunch stands between an appointment and the drive the order leaves it. */
export interface ExampleVisit extends Span { /** Minutes of driving before it and after it. */ before: number; after: number }
export interface ExampleRoute { name: string; visits: ExampleVisit[]; lunch: Span | null }
export interface ExampleLunch {
  /** The hours the example shows, on the hour. */
  hours: Span;
  /** The lunch window with the first and the last lunch it can hold; null while lunch is off. `split` when those overlap, and so stand side by side. */
  window: (Span & { early: Span; late: Span; split: boolean }) | null;
  routes: ExampleRoute[];
}

/** Three days of [minutes at a customer, minutes of driving to the next]. */
const ROUTES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [[80, 20], [90, 24], [90, 20], [60, 20], [60, 20], [60, 0]],
  [[80, 20], [40, 20], [60, 18], [75, 20], [60, 20], [60, 0]],
  [[80, 20], [55, 27], [83, 27], [60, 20], [60, 20], [60, 0]],
];
const DAY_STARTS = 500, SHOWN = { start: 600, end: 840 };
const onHalfHour = (minute: number) => Math.round(minute / 30) * 30;

/**
 * The days start in the morning; for a lunch far from midday they start earlier or later, so that the window always
 * falls among appointments and the example never shows a day without its lunch.
 */
function dayStart({ earliestStartMinute: from, latestEndMinute: to }: LunchRule): number {
  const middle = (from + to) / 2, midday = (SHOWN.start + SHOWN.end) / 2;
  return from >= SHOWN.start && to <= SHOWN.end + 60 ? DAY_STARTS : DAY_STARTS + onHalfHour(middle - midday);
}

/**
 * One route for the rule. Its lunch goes after the appointment that is nearest to letting it start inside the window, and
 * the whole day moves by the minutes that are missing, so an example technician never sits waiting for the window to open.
 */
function route(name: string, jobs: ReadonlyArray<readonly [number, number]>, start: number, rule: LunchRule): ExampleRoute {
  const { durationMinutes: length, earliestStartMinute: from, latestEndMinute: to } = rule, driveFirst = rule.order === "DRIVE_THEN_LUNCH";
  let at = start, best: { after: number; start: number; shift: number } | null = null;
  for (const [index, [minutes, drive]] of jobs.entries()) {
    at += minutes;
    const ready = driveFirst ? at + drive : at, lunch = Math.min(Math.max(ready, from), to - length), shift = lunch - ready;
    if (rule.enabled && index < jobs.length - 1 && (best === null || Math.abs(shift) < Math.abs(best.shift))) best = { after: index, start: lunch, shift };
    at += drive;
  }
  const visits: ExampleVisit[] = [];
  let before = 0;
  at = start + (best?.shift ?? 0);
  for (const [index, [minutes, drive]] of jobs.entries()) {
    const end = at + minutes, lunchNext = best?.after === index, after = lunchNext && driveFirst ? drive : 0;
    visits.push({ start: at, end, before, after });
    before = lunchNext && driveFirst ? 0 : drive;
    at = end + drive + (lunchNext ? length : 0);
  }
  return { name, visits, lunch: best === null ? null : { start: best.start, end: best.start + length } };
}

/** The example for a rule that can be saved. */
export function exampleLunch(rule: LunchRule): ExampleLunch {
  const { durationMinutes: length, earliestStartMinute: from, latestEndMinute: to } = rule;
  const start = dayStart(rule), shift = start - DAY_STARTS;
  const hours = { start: Math.max(0, Math.min(SHOWN.start + Math.floor(shift / 60) * 60, Math.floor((from - 30) / 60) * 60)), end: Math.min(1440, Math.max(SHOWN.end + Math.floor(shift / 60) * 60, Math.ceil((to + 20) / 60) * 60)) };
  return { hours, window: rule.enabled ? { start: from, end: to, early: { start: from, end: from + length }, late: { start: to - length, end: to }, split: 2 * length > to - from } : null,
    routes: ROUTES.map((jobs, index) => route(`Route ${index + 1}`, jobs, start, rule)) };
}

/** Where a span of the day stands on the hours shown, in percent, and what of it is shown; null when none of it is. */
export function shownPart(span: Span, hours: Span): { top: number; height: number } | null {
  const start = Math.max(span.start, hours.start), end = Math.min(span.end, hours.end), whole = hours.end - hours.start;
  return end <= start ? null : { top: (start - hours.start) / whole * 100, height: (end - start) / whole * 100 };
}

/** An appointment with its drives as one card: where the card stands, and how much of it each part takes, in percent. */
export interface ShownVisit { top: number; height: number; before: number; body: number; after: number }
export function shownVisit(visit: ExampleVisit, hours: Span): ShownVisit | null {
  const whole = shownPart({ start: visit.start - visit.before, end: visit.end + visit.after }, hours);
  if (whole === null) return null;
  const inside = (start: number, end: number) => Math.max(0, Math.min(end, hours.end) - Math.max(start, hours.start)), all = inside(visit.start - visit.before, visit.end + visit.after);
  const share = (start: number, end: number) => inside(start, end) / all * 100;
  return { ...whole, before: share(visit.start - visit.before, visit.start), body: share(visit.start, visit.end), after: share(visit.end, visit.end + visit.after) };
}

/** The hours that are named on an axis `px` tall: every one, or every second, third, fourth, sixth or twelfth where they would touch. */
export function hourStep(hours: Span, px: number): number {
  const count = (hours.end - hours.start) / 60;
  return [1, 2, 3, 4, 6].find(step => px / count * step >= 20) ?? 12;
}

/** "11:00 - 11:30 AM", as the Schedule writes a visit's time. */
export function timeRange({ start, end }: Span): string {
  const text = (minute: number) => ({ clock: `${Math.floor(minute / 60) % 12 || 12}:${String(minute % 60).padStart(2, "0")}`, half: Math.floor(minute / 60) % 24 < 12 ? "AM" : "PM" });
  const from = text(start), to = text(end);
  return `${from.clock}${from.half === to.half ? "" : ` ${from.half}`} - ${to.clock} ${to.half}`;
}
