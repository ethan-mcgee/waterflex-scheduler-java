import { prisma } from "./prisma";
import { clientMainDepot } from "./clientTimeZone";
import { nominatimUrlFor, tilesUrlFor } from "./metroServices";
import type { MapView } from "./mapView";

/** Every metro's tile set, and the active client's main metro and branch, for the portal's maps. */
export async function clientMapView(clientId: string): Promise<MapView> {
  const [metros, main] = await Promise.all([prisma.metro.findMany({ select: { id: true } }), clientMainDepot(clientId)]);
  return {
    tiles: Object.fromEntries(metros.map(metro => [metro.id, tilesUrlFor(metro.id)])),
    mainMetroId: main?.metro.id ?? null,
    center: main === null ? null : [main.lng, main.lat],
  };
}

/**
 * The Nominatim a client's address searches use: its main branch's metro's. Null when the client has no branch yet, or
 * this portal serves several regions and lists none for that metro.
 */
export async function clientNominatimUrl(clientId: string): Promise<string | null> {
  const main = await clientMainDepot(clientId);
  return main === null ? null : nominatimUrlFor(main.metro.id);
}
