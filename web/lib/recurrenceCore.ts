/**
 * How a repeating thing comes due, a customer's recurring work order or a task, and which branch serves a customer. Pure
 * rules, unit tested.
 */

import { addCalendarDays } from "./date";
import { haversineMiles } from "./geo";

export type RecurrenceUnit = "WEEK" | "MONTH";

export interface Recurrence {
  intervalUnit: RecurrenceUnit;
  intervalCount: number;
  /** "YYYY-MM-DD": the first due date, before any visit. */
  startDate: string;
  lastVisitDate: string | null;
  /** The due date last skipped; left out by what cannot be skipped, such as a task. */
  skippedDue?: string | null;
}

function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) throw new Error(`Not a date: ${date}`);
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12), targetMonth = index % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

/**
 * The next due date: the last visit plus the interval (a month keeps its day, or the month's last), or the start date.
 * A skipped due date counts as if its visit was done that day, unless a later visit moved the next one further.
 */
export function nextDue(series: Recurrence): string {
  const after = (date: string) => series.intervalUnit === "WEEK" ? addCalendarDays(date, 7 * series.intervalCount) : addMonths(date, series.intervalCount);
  const due = series.lastVisitDate === null ? series.startDate : after(series.lastVisitDate);
  if (series.skippedDue === undefined || series.skippedDue === null) return due;
  const afterSkip = after(series.skippedDue);
  return afterSkip > due ? afterSkip : due;
}

export interface DepotPlace { id: string; lat: number; lng: number; radiusMi: number }

/**
 * The branch that serves a place: the nearest depot whose metro's service radius reaches it, the rule booking uses to
 * accept a location. Null for a place no depot reaches.
 */
export function nearestDepot(point: { lat: number; lng: number }, depots: readonly DepotPlace[]): string | null {
  let best: { id: string; distance: number } | null = null;
  for (const depot of depots) {
    const distance = haversineMiles(point.lat, point.lng, depot.lat, depot.lng);
    if (distance <= depot.radiusMi && (best === null || distance < best.distance)) best = { id: depot.id, distance };
  }
  return best?.id ?? null;
}
