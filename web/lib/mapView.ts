/**
 * Where the portal's maps come from, resolved on the server, since the browser cannot read the portal's settings: each
 * metro's tile set as the browser reaches it, and the active client's main metro and branch, where a map with nothing
 * to frame opens. A metro whose tile set is null has no map on this portal, and its maps report themselves unavailable
 * rather than show another region's streets. The main metro and center are null while the client has no branch.
 */
export interface MapView {
  /** Per metro: tiles are `<url>/{z}/{x}/{y}.mvt` and the tile set's metadata `<url>.json`. */
  tiles: Readonly<Record<string, string | null>>;
  mainMetroId: string | null;
  /** [lng, lat], MapLibre's order. */
  center: [number, number] | null;
}

/** The metro's tile set, or null when it has none (an unknown metro included). */
export function tilesOf(view: MapView, metroId: string | null): string | null {
  return metroId === null ? null : view.tiles[metroId] ?? null;
}
