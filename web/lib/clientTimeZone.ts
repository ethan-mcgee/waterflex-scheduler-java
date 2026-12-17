import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { isTimeZone, timeZoneAt } from "./timeZone";

/**
 * Where the portal reads its clocks. Each metro has the zone of its depots, and a client's zone is its main dealership's:
 * the zone of the first depot of its first dealership. Every depot of a client must share that zone
 * (`depotZoneProblem`), so a client's day, its metros' days and the scheduler's 6 a.m. cutoff all follow one clock.
 * Stored shift, absence and lunch minutes are wall-clock minutes of that zone.
 */

type Db = Prisma.TransactionClient;

function checked(zone: string, what: string): string {
  if (!isTimeZone(zone)) throw new Error(`${what} has an unknown time zone ${zone}`);
  return zone;
}

/** A metro's time zone. Throws for a metro that does not exist or holds a zone the runtime does not know. */
export async function metroTimeZone(metroId: string, db: Db = prisma): Promise<string> {
  const metro = await db.metro.findUnique({ where: { id: metroId }, select: { timezone: true } });
  if (metro === null) throw new Error(`There is no metro ${metroId}`);
  return checked(metro.timezone, `Metro ${metroId}`);
}

/**
 * The client's main branch: the first depot of its first dealership, or null while the client has none. Its metro sets
 * the client's clock, address lookup and map.
 */
export async function clientMainDepot(clientId: string, db: Db = prisma) {
  return db.depot.findFirst({ where: { dealership: { clientId } },
    orderBy: [{ dealership: { createdAt: "asc" } }, { dealership: { id: "asc" } }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, lat: true, lng: true, metro: { select: { id: true, timezone: true } } } });
}

/** The client's time zone, or null while the client has no depot (and so no technicians or schedule). */
export async function clientTimeZone(clientId: string, db: Db = prisma): Promise<string | null> {
  const main = await clientMainDepot(clientId, db);
  return main === null ? null : checked(main.metro.timezone, `Metro ${main.metro.id}`);
}

/** Thrown when a client-level clock is needed before the client has a branch to read it from. */
export class NoClientTimeZone extends Error {
  readonly status = 409;
  constructor(clientId: string) { super(`Client ${clientId} has no branch yet, so its time zone is unknown; add a branch first`); this.name = "NoClientTimeZone"; }
}

/** The client's time zone where an operation cannot go on without one. */
export async function requireClientTimeZone(clientId: string, db: Db = prisma): Promise<string> {
  const zone = await clientTimeZone(clientId, db);
  if (zone === null) throw new NoClientTimeZone(clientId);
  return zone;
}

/**
 * Why a depot pin cannot be used, or null when it can: the pin must be in its metro's zone, and in the client's zone
 * when the client already has another depot.
 */
export async function depotZoneProblem(clientId: string, metroId: string, lat: number, lng: number, depotId: string | null,
  db: Db = prisma): Promise<string | null> {
  let zone: string;
  try { zone = timeZoneAt(lat, lng); } catch (error) { return error instanceof Error ? error.message : "The pin has no time zone"; }
  const metro = await metroTimeZone(metroId, db);
  if (zone !== metro) return `The pin is in ${zone}, but this metro runs on ${metro}. Choose a metro in the pin's time zone.`;
  const other = await db.depot.findFirst({ where: { dealership: { clientId }, ...(depotId === null ? {} : { id: { not: depotId } }) },
    select: { metro: { select: { timezone: true } } } });
  if (other !== null && other.metro.timezone !== zone)
    return `The pin is in ${zone}, but this client's branches run on ${other.metro.timezone}. A client keeps all its branches in one time zone.`;
  return null;
}
