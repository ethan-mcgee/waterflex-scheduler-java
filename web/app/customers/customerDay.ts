import { prisma } from "@/lib/prisma";
import type { CustomerDay } from "@/lib/customerContracts";
import { formatTimeRange } from "@/lib/date";
import { minuteOn } from "@/lib/dayColumnsCore";
import { haversineMiles } from "@/lib/geo";
import { workOrderLabel } from "@/lib/workOrdersDayCore";
import { loadCalendar } from "@/app/work-orders/schedule/loadCalendar";

/** The client's metro whose branch is nearest the place; the first by name when the place is unknown. Null without a branch. */
async function nearestMetro(clientId: string, place: { lat: number; lng: number } | null) {
  const depots = await prisma.depot.findMany({ where: { dealership: { clientId } }, orderBy: [{ metro: { name: "asc" } }, { name: "asc" }], select: { lat: true, lng: true, metro: { select: { id: true, name: true, timezone: true } } } });
  const miles = (depot: { lat: number; lng: number }) => place === null ? 0 : haversineMiles(place.lat, place.lng, depot.lat, depot.lng);
  return depots.reduce<(typeof depots)[number] | null>((nearest, depot) => nearest === null || miles(depot) < miles(nearest) ? depot : nearest, null)?.metro ?? null;
}

/** One day of the schedule nearest a customer, as the calendar reads it, cut down to what is looked at. */
export async function loadCustomerDay(clientId: string, place: { lat: number; lng: number } | null, date: string): Promise<CustomerDay | null> {
  const metro = await nearestMetro(clientId, place);
  if (metro === null) return null;
  const calendar = await loadCalendar(clientId, metro, date);
  const technicians = calendar.technicians.flatMap(technician => {
    const day = technician.days[date];
    if (day === undefined || !day.member) return [];
    const shift = day.available && day.shiftStartMin !== null && day.shiftEndMin !== null ? { startMin: day.shiftStartMin, endMin: day.shiftEndMin } : null;
    return [{ id: technician.id, name: technician.name, color: technician.color, photoUrl: technician.photoUrl, shift }];
  });
  const shown = new Set(technicians.map(technician => technician.id));
  return { metro, date, technicians,
    visits: calendar.appointments.filter(visit => visit.date === date && shown.has(visit.technicianId)).map(visit => ({ id: visit.id, technicianId: visit.technicianId,
      startMin: minuteOn(new Date(visit.plannedStart), date, metro.timezone), endMin: minuteOn(new Date(visit.plannedEnd), date, metro.timezone),
      time: formatTimeRange(visit.plannedStart, visit.plannedEnd, metro.timezone, "en-US"), customerName: visit.customerName, accountNumber: visit.accountNumber, label: workOrderLabel(visit.workOrder), postalCode: visit.postalCode, request: visit.workOrder.customerRequest,
      color: visit.serviceColor.color, text: visit.serviceColor.text })),
    absences: calendar.absences.filter(absence => absence.date === date && shown.has(absence.technicianId)).map(({ technicianId, startMin, endMin }) => ({ technicianId, startMin, endMin })) };
}
