import type { GeometryResponse } from "./dispatchGeometry";

/**
 * What "Fit map to the day" frames on a route map: everything the map draws for the day. That is each shown plan's
 * road lines, stops and route anchors (the technicians' homes and the depot), plus the board's own visits. Until a plan
 * has loaded, the map draws no anchors, so the technicians' homes stand in for them, as they do for the map's first center.
 */

export type LngLat = [number, number];
export type FitBox = { west: number; south: number; east: number; north: number };
type Place = { lng: number | null; lat: number | null };

function onEarth(lng: number, lat: number): boolean {
  return Number.isFinite(lng) && Number.isFinite(lat) && lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90;
}

/** The points a fit to the day must keep in view. A place without coordinates is left out, never placed at 0, 0. */
export function dayFitPoints({ plans, homes, visits }: {
  plans: ReadonlyArray<GeometryResponse | null>;
  homes: ReadonlyArray<Place>;
  visits: ReadonlyArray<Place>;
}): LngLat[] {
  const points: LngLat[] = [];
  const add = (lng: number | null, lat: number | null) => { if (lng !== null && lat !== null && onEarth(lng, lat)) points.push([lng, lat]); };
  const shown = plans.filter(plan => plan !== null);
  for (const plan of shown) {
    plan.features.forEach(feature => feature.geometry.coordinates.forEach(([lng, lat]) => add(lng, lat)));
    plan.stops.forEach(stop => add(stop.lng, stop.lat));
    plan.endpoints?.forEach(endpoint => { add(endpoint.departureLng, endpoint.departureLat); add(endpoint.returnLng, endpoint.returnLat); });
  }
  visits.forEach(visit => add(visit.lng, visit.lat));
  if (shown.length === 0) homes.forEach(home => add(home.lng, home.lat));
  return points;
}

/** The smallest box around the points, or null when there is nothing to frame. */
export function fitBox(points: ReadonlyArray<LngLat>): FitBox | null {
  if (points.length === 0) return null;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const [lng, lat] of points) {
    west = Math.min(west, lng); east = Math.max(east, lng);
    south = Math.min(south, lat); north = Math.max(north, lat);
  }
  return { west, south, east, north };
}

/** How a fit frames the day: clear of the map's edges and overlays, and never closer than street level. */
export const FIT_PADDING = 56;
export const FIT_MAX_ZOOM = 14;

/** A box as MapLibre's bounds, south-west corner first. */
export function boxBounds(box: FitBox): [LngLat, LngLat] {
  return [[box.west, box.south], [box.east, box.north]];
}

/** A key that changes only when the box does, so a new array of the same places does not frame the map again. */
export function boxKey(box: FitBox | null): string | null {
  return box === null ? null : `${box.west},${box.south},${box.east},${box.north}`;
}
