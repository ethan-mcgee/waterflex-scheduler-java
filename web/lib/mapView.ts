import type { FitBox } from "./mapFitCore";

/**
 * Where the portal's maps come from, resolved on the server, since the browser cannot read the portal's settings: each
 * metro's tile set as the browser reaches it, and the active client's main metro and branch, where a map with nothing
 * to frame opens. A metro whose tile set is null has no map on this portal, and its maps report themselves unavailable
 * rather than show another region's streets. The main metro and center are null while the client has no branch.
 */
export interface MapView {
  /** Per metro: tiles are `<url>/{z}/{x}/{y}.mvt` and the tile set's metadata `<url>.json`. */
  tiles: Readonly<Record<string, string | null>>;
  /**
   * Per metro: its coverage box, the depots' service circles plus the margin the street tiles are prepared with
   * (lib/mapLimitsCore.ts). A map is kept inside it and draws satellite imagery only there. Null for a metro with no
   * depot yet, whose maps are not limited and draw no imagery.
   */
  areas: Readonly<Record<string, FitBox | null>>;
  mainMetroId: string | null;
  /** [lng, lat], MapLibre's order. */
  center: [number, number] | null;
  /**
   * Google satellite imagery, drawn over the streets with them hidden, when this portal has a key, the month's tile cap
   * is not reached and Google gave a session: tiles are `/api/map/satellite/{z}/{x}/{y}`, `tileSize` pixels square.
   * Null draws the streets alone, as before.
   */
  satellite: { tileSize: number } | null;
}

/** The metro's tile set, or null when it has none (an unknown metro included). */
export function tilesOf(view: MapView, metroId: string | null): string | null {
  return metroId === null ? null : view.tiles[metroId] ?? null;
}

/** The metro's coverage box, or null when it has none (an unknown metro included). */
export function areaOf(view: MapView, metroId: string | null): FitBox | null {
  return metroId === null ? null : view.areas[metroId] ?? null;
}
