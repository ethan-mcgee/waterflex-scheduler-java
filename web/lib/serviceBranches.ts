import { prisma } from "./prisma";
import type { DepotPlace } from "./recurrenceCore";

/** A branch of a client, with how far its service reaches (nearestDepot in recurrenceCore.ts). */
export interface ServiceBranch extends DepotPlace { name: string }

/** The client's branches, by name. */
export async function serviceBranches(clientId: string): Promise<ServiceBranch[]> {
  const rows = await prisma.depot.findMany({ where: { dealership: { clientId } }, orderBy: { name: "asc" }, select: { id: true, name: true, lat: true, lng: true, metro: { select: { serviceRadiusMi: true } } } });
  return rows.map(({ metro, ...branch }) => ({ ...branch, radiusMi: metro.serviceRadiusMi }));
}
