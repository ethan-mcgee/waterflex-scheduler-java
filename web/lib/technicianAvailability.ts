import { addCalendarDays, todayInTz } from "./date";
import { standardWeek } from "./contracts";
import type { z } from "zod";

export type AvailabilityDay = z.infer<typeof standardWeek>[number];
export type AvailabilityVersion = { effectiveDate: Date; days: AvailabilityDay[] };

export function initialAvailability(shiftStartMin: number, shiftEndMin: number) {
  if (!Number.isInteger(shiftStartMin) || !Number.isInteger(shiftEndMin) || shiftStartMin < 0 || shiftEndMin > 1440 || shiftStartMin >= shiftEndMin)
    throw new Error("Invalid initial technician shift hours");
  return { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), days: { create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek, available: dayOfWeek >= 1 && dayOfWeek <= 5,
    shiftStartMin: dayOfWeek >= 1 && dayOfWeek <= 5 ? shiftStartMin : null,
    shiftEndMin: dayOfWeek >= 1 && dayOfWeek <= 5 ? shiftEndMin : null,
  })) } } };
}

export function dayOfWeek(date: string): number { return new Date(`${date}T00:00:00Z`).getUTCDay(); }

/**
 * The first date a weekly availability change takes effect: the day after the furthest weekday a customer can already
 * book, so no offered date changes underneath a booking. `capWeekdays` is the client's booking horizon cap
 * (`bookingHorizonWeekdays`, the fixed length or the dynamic horizon's limit), 1 to 15 weekdays from tomorrow in the
 * client's time zone.
 */
export function nextTemplateEffectiveDate(capWeekdays: number, timeZone: string, now = new Date()): string {
  if (!Number.isInteger(capWeekdays) || capWeekdays < 1 || capWeekdays > 15) throw new Error("Invalid booking horizon cap");
  let date = addCalendarDays(todayInTz(timeZone, now), 1);
  let weekdays = 0;
  while (weekdays < capWeekdays) {
    const weekday = dayOfWeek(date);
    if (weekday >= 1 && weekday <= 5) weekdays++;
    if (weekdays < capWeekdays) date = addCalendarDays(date, 1);
  }
  return addCalendarDays(date, 1);
}

export function validateVersions(versions: AvailabilityVersion[]): AvailabilityVersion[] {
  if (versions.length === 0) throw new Error("Technician weekly availability is missing");
  for (const version of versions) standardWeek.parse(version.days.map(day => ({
    dayOfWeek: day.dayOfWeek, available: day.available,
    shiftStartMin: day.shiftStartMin, shiftEndMin: day.shiftEndMin,
  })));
  return [...versions].sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime());
}

export function resolveWeeklyDay(versions: AvailabilityVersion[], date: string): AvailabilityDay {
  const effective = validateVersions(versions).filter(v => v.effectiveDate.toISOString().slice(0, 10) <= date).at(-1);
  if (!effective) throw new Error(`Technician weekly availability is missing for ${date}`);
  const day = effective.days.find(v => v.dayOfWeek === dayOfWeek(date));
  if (!day) throw new Error(`Technician weekly availability is incomplete for ${date}`);
  return day;
}
