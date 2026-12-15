import { test } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";

/**
 * A client's clock is its main branch's time zone, and a client with no branch has none: the pages that need "today" or
 * the 6 a.m. freeze (lunch, overnight run times, time off) refuse until one exists. The browser schema starts with no
 * branch, so a spec that uses those pages gives the default client a Central branch for its run, unless it already has
 * one, and removes only what it added.
 */
export function withDefaultClientClock(label: string): void {
  const prisma = createPrismaClient();
  let added: { metroId: string; dealershipId: string; depotId: string } | null = null;
  test.beforeAll(async () => {
    const existing = await prisma.depot.count({ where: { dealership: { clientId: DEFAULT_CLIENT_ID } } });
    if (existing > 0) return;
    const metro = await prisma.metro.create({ data: { name: `${label} clock metro`, timezone: "America/Chicago" } });
    const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `${label} clock dealership` } });
    const depot = await prisma.depot.create({ data: { dealershipId: dealership.id, metroId: metro.id, name: `${label} clock depot`, lat: 41.2565, lng: -95.9345 } });
    added = { metroId: metro.id, dealershipId: dealership.id, depotId: depot.id };
  });
  test.afterAll(async () => {
    if (added !== null) {
      await prisma.depot.delete({ where: { id: added.depotId } });
      await prisma.dealership.delete({ where: { id: added.dealershipId } });
      await prisma.metro.delete({ where: { id: added.metroId } });
      added = null;
    }
    await prisma.$disconnect();
  });
}
