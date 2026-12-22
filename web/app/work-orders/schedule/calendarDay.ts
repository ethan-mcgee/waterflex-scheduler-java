import type { ScheduleAppointment, ScheduleTechnician } from "./types";

// How the calendar reads a day: instants as minutes of the metro's own day, the hours it draws, and whose visits are whose.

export function localDate(dateKey: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(year || 1970, (month || 1) - 1, day || 1);
}

export function formatTime(value: string, timezone: string): string {
  return new Date(value).toLocaleTimeString(undefined, {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatMinuteOfDay(value: number): string {
  const hour = Math.floor(value / 60);
  const minute = value % 60;
  const period = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return minute === 0 ? `${displayHour} ${period}` : `${displayHour}:${String(minute).padStart(2, "0")} ${period}`;
}

export function minuteOfDay(value: string, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

export function scheduleDay(technician: ScheduleTechnician, dateKey: string) {
  const day = technician.days[dateKey];
  if (!day) throw new Error(`Missing technician availability for ${dateKey}`);
  if (day.available && (day.shiftStartMin == null || day.shiftEndMin == null || day.shiftStartMin >= day.shiftEndMin))
    throw new Error(`Invalid technician availability for ${dateKey}`);
  return day;
}

/** The whole hours one day is drawn over: the earliest shift's start to the latest one's end, or 8 AM to 5 PM with nobody on shift. */
export function timelineHours(technicians: readonly ScheduleTechnician[], dateKey: string): { timelineStart: number; timelineEnd: number } {
  const shifts = technicians.flatMap(technician => technician.days[dateKey] ?? []).flatMap(day =>
    day.member && day.available && day.shiftStartMin != null && day.shiftEndMin != null ? [{ start: day.shiftStartMin, end: day.shiftEndMin }] : []);
  return {
    timelineStart: shifts.length ? Math.floor(Math.min(...shifts.map(shift => shift.start)) / 60) * 60 : 8 * 60,
    timelineEnd: shifts.length ? Math.ceil(Math.max(...shifts.map(shift => shift.end)) / 60) * 60 : 17 * 60,
  };
}

/** The visits in each technician's column of each day, under "<technician>:<day>", in the order they are given. */
export function visitsByCell(appointments: readonly ScheduleAppointment[]): Map<string, ScheduleAppointment[]> {
  const cells = new Map<string, ScheduleAppointment[]>();
  for (const appointment of appointments) {
    const key = `${appointment.technicianId}:${appointment.date}`;
    const entries = cells.get(key) ?? [];
    entries.push(appointment);
    cells.set(key, entries);
  }
  return cells;
}

/** What a day's drive times depend on, as one text: they are asked again whenever one of its visits moves. */
export function visitsKey(appointments: readonly ScheduleAppointment[], dateKey: string): string {
  return appointments.filter(item => item.date === dateKey)
    .map(item => `${item.id}@${item.technicianId}@${item.plannedStart}@${item.plannedEnd}`).sort().join(",");
}
