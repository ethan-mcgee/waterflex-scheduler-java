import { prisma } from "./prisma";

/**
 * The client's live version, as text: moved once by every committed transaction that changed any of the client's data
 * (migration 20261222120000_portal_live_version). A page reads it before its data, so a change made between the two
 * reads costs one extra reload and is never missed. A client with no row has had no change since the counter began,
 * which is the starting version "0", not missing data.
 */
export async function liveVersion(clientId: string): Promise<string> {
  const row = await prisma.portalLiveVersion.findUnique({ where: { clientId }, select: { version: true } });
  return row === null ? "0" : row.version.toString();
}
