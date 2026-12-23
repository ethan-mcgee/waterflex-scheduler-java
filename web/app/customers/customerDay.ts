import { prisma } from "@/lib/prisma";
import type { CustomerDay, CustomerMetro } from "@/lib/customerContracts";
import { haversineMiles } from "@/lib/geo";
import { loadCalendar } from "@/app/work-orders/schedule/loadCalendar";

/** The client's metro whose branch is nearest the place; the first by name when the place is unknown. Null without a branch. */
export async function nearestMetro(clientId: string, place: { lat: number; lng: number } | null): Promise<CustomerMetro | null> {
  const depots = await prisma.depot.findMany({ where: { dealership: { clientId } }, orderBy: [{ metro: { name: "asc" } }, { name: "asc" }], select: { lat: true, lng: true, metro: { select: { id: true, name: true, timezone: true } } } });
  const miles = (depot: { lat: number; lng: number }) => place === null ? 0 : haversineMiles(place.lat, place.lng, depot.lat, depot.lng);
  return depots.reduce<(typeof depots)[number] | null>((nearest, depot) => nearest === null || miles(depot) < miles(nearest) ? depot : nearest, null)?.metro ?? null;
}

/**
 * One day of the schedule nearest a customer, as the Schedule itself draws it. A technician the metro does not have that
 * day is left out, since the window it is shown in has less room than the Schedule; `names` still has them.
 */
export async function loadCustomerDay(clientId: string, place: { lat: number; lng: number } | null, date: string): Promise<CustomerDay | null> {
  const metro = await nearestMetro(clientId, place);
  if (metro === null) return null;
  const calendar = await loadCalendar(clientId, metro, date);
  const technicians = calendar.technicians.flatMap(technician => {
    const day = technician.days[date];
    return day === undefined || !day.member ? [] : [{ ...technician, days: { [date]: day } }];
  });
  const shown = new Set(technicians.map(technician => technician.id));
  const here = (item: { technicianId: string; date: string }) => item.date === date && shown.has(item.technicianId);
  const names = Object.fromEntries(calendar.technicians.map(technician => [technician.id, technician.name]));
  return { metro, date, version: calendar.version, names, technicians, appointments: calendar.appointments.filter(here), absences: calendar.absences.filter(here) };
}
