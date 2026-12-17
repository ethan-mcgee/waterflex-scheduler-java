import type { Map as MapLibreMap } from "maplibre-gl";
import { boxBounds, type FitBox } from "@/lib/mapFitCore";
import { boxContainsBox, fillZoom, unionBox } from "@/lib/mapLimitsCore";

/**
 * Keeps a map inside its limit box (lib/mapLimitsCore.ts): it cannot be dragged outside it, nor zoomed out past the
 * zoom at which the box fills it. The zoom limit follows the map's size, so the zoom-out button stops exactly there.
 */

const limits = new WeakMap<MapLibreMap, { box: FitBox; detach: () => void }>();

function fitMinZoom(map: MapLibreMap, box: FitBox): void {
  const container = map.getContainer();
  // A map with no size yet keeps MapLibre's own limit until its first resize.
  map.setMinZoom(fillZoom(box, container.clientWidth, container.clientHeight));
}

/** Limits the map to the box; null lifts the limit, as for a metro with no coverage yet. */
export function limitMap(map: MapLibreMap, box: FitBox | null): void {
  limits.get(map)?.detach();
  limits.delete(map);
  if (box === null) { map.setMaxBounds(null); map.setMinZoom(null); return; }
  map.setMaxBounds(boxBounds(box));
  fitMinZoom(map, box);
  const resized = () => fitMinZoom(map, box);
  map.on("resize", resized);
  limits.set(map, { box, detach: () => map.off("resize", resized) });
}

/**
 * Widens a limited map's box to take in a box it must show, such as a newly found address or a day's routes reaching
 * past the coverage. A map with no limit is left as it is.
 */
export function allowBox(map: MapLibreMap, box: FitBox): void {
  const current = limits.get(map);
  if (current === undefined || boxContainsBox(current.box, box)) return;
  limitMap(map, unionBox(current.box, box));
}

/** Stops following the map's size; call before the map is removed. */
export function releaseMap(map: MapLibreMap): void {
  limits.get(map)?.detach();
  limits.delete(map);
}
