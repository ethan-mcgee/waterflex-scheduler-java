import { prisma } from "./prisma";
import { clientMainDepot } from "./clientTimeZone";
import { nominatimUrlFor, tilesUrlFor } from "./metroServices";
import type { MapView } from "./mapView";
import { coverageBounds } from "./coverage";
import { AREA_MARGIN_MI } from "./mapLimitsCore";
import { satelliteMapSetting } from "./satelliteTiles";
import { satelliteSettings } from "./satelliteTilesCore";

/** Every metro's tile set and coverage, the active client's main metro and branch, and Google's imagery when it is on, for the portal's maps. */
export async function clientMapView(clientId: string): Promise<MapView> {
  const [metros, main, satellite] = await Promise.all([
    prisma.metro.findMany({ select: { id: true, serviceRadiusMi: true, depots: { select: { lat: true, lng: true } } } }),
    clientMainDepot(clientId), satelliteMapSetting(prisma, satelliteSettings())]);
  return {
    tiles: Object.fromEntries(metros.map(metro => [metro.id, tilesUrlFor(metro.id)])),
    // The same box the metro's street tiles were prepared for; a metro with no depot has none.
    areas: Object.fromEntries(metros.map(metro => [metro.id, metro.depots.length === 0 ? null
      : coverageBounds(metro.depots.map(depot => ({ lat: depot.lat, lng: depot.lng, radiusMi: metro.serviceRadiusMi })), AREA_MARGIN_MI)])),
    mainMetroId: main?.metro.id ?? null,
    center: main === null ? null : [main.lng, main.lat],
    satellite,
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
