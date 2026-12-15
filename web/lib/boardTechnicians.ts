import { prisma } from "./prisma";
import { photoUrl } from "./technicianPhotoCore";
import { inMetroOnAny } from "./boardTechniciansCore";

/** A technician as the route map and dispatch board draw them (the shape of `BoardTechnician`). */
export interface MetroBoardTechnician {
  id: string;
  name: string;
  color: string;
  photoUrl: string | null;
  homeLat: number;
  homeLng: number;
  shiftStartMin: number;
  shiftEndMin: number;
}

/**
 * The client's active technicians who work in `metroId` on at least one of `days`, by name: the ones whose routes a
 * map of those days can show. Another client's technicians are never included.
 */
export async function metroBoardTechnicians(clientId: string, metroId: string, days: readonly Date[]): Promise<MetroBoardTechnician[]> {
  const candidates = await prisma.technician.findMany({
    where: { clientId, active: true },
    include: { photo: { select: { updatedAt: true } }, depotAssignments: { select: { effectiveDate: true, depot: { select: { metroId: true } } } } },
    orderBy: { name: "asc" },
  });
  return candidates
    .filter(tech => inMetroOnAny(tech.depotAssignments.map(assignment => ({ effectiveDate: assignment.effectiveDate, metroId: assignment.depot.metroId })), metroId, days))
    .map(tech => ({ id: tech.id, name: tech.name, color: tech.color, photoUrl: photoUrl(tech.id, tech.photo?.updatedAt ?? null),
      homeLat: tech.homeLat, homeLng: tech.homeLng, shiftStartMin: tech.shiftStartMin, shiftEndMin: tech.shiftEndMin }));
}
