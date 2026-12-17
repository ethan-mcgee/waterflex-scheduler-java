import type { ErrorEvent as MapErrorEvent, Map as MapLibreMap } from "maplibre-gl";
import { SATELLITE_ID, STREET_LAYER_IDS, type SatelliteLayer } from "@/lib/localMapStyle";
import type { FitBox } from "@/lib/mapFitCore";
import type { MapView } from "@/lib/mapView";

/**
 * Falling back from Google's satellite imagery to the portal's own streets. The portal's relay answers 429 when the
 * month's tiles are used up and 503 when imagery is not configured; either ends satellite on the map at once. Other
 * failures (Google slow or down) end it after a few tiles, so one lost tile does not change the whole map.
 */

const ENDING_STATUSES = new Set([429, 503]);
const FAILURES_BEFORE_FALLBACK = 3;

/** Once a map in this tab has fallen back, maps opened after it start on streets and ask for no imagery until a reload. */
let pausedInThisTab = false;

/**
 * The imagery a new map should draw: the portal's, inside the metro's coverage box, unless this tab has already fallen
 * back. A metro with no coverage yet (no depot) draws none.
 */
export function satelliteForNewMap(view: MapView, area: FitBox | null): SatelliteLayer | null {
  return pausedInThisTab || view.satellite === null || area === null ? null : { tileSize: view.satellite.tileSize, bounds: area };
}

/** Whether a map error came from the satellite source, so the maps' own error handling can leave it to the fallback. */
export function isSatelliteError(event: MapErrorEvent): boolean {
  return "sourceId" in event && event.sourceId === SATELLITE_ID;
}

function statusOf(error: unknown): number | null {
  return typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : null;
}

/** Shows the streets in place of the imagery on a map whose style has both. */
function showStreets(map: MapLibreMap): void {
  if (map.getLayer(SATELLITE_ID) !== undefined) map.removeLayer(SATELLITE_ID);
  if (map.getSource(SATELLITE_ID) !== undefined) map.removeSource(SATELLITE_ID);
  for (const id of STREET_LAYER_IDS) if (map.getLayer(id) !== undefined) map.setLayoutProperty(id, "visibility", "visible");
}

/**
 * Watches a satellite map's tile errors and, when they call for it, shows the streets and calls `onFallback` once.
 * Returns the cleanup, which also cancels a fallback not yet applied.
 */
export function watchSatellite(map: MapLibreMap, onFallback: () => void): () => void {
  let failures = 0, ended = false, stopped = false;
  const listener = (event: MapErrorEvent) => {
    if (ended || !isSatelliteError(event)) return;
    failures += 1;
    const status = statusOf(event.error);
    if ((status === null || !ENDING_STATUSES.has(status)) && failures < FAILURES_BEFORE_FALLBACK) return;
    ended = true;
    pausedInThisTab = true;
    // The source is removed after the error's own dispatch, not while its tile manager is still reporting.
    setTimeout(() => {
      if (stopped) return;
      showStreets(map);
      onFallback();
    }, 0);
  };
  map.on("error", listener);
  return () => { stopped = true; map.off("error", listener); };
}
