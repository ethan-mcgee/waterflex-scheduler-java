import type { FitBox, LngLat } from "./mapFitCore";

/**
 * How far a map may be moved and zoomed out: the metro's coverage box (its depots' service circles plus the 10 mile
 * margin the street tiles are prepared with, lib/coverage.ts), widened to take in what the map was opened to show, so
 * a home or pin just outside the coverage is never cut off. The map cannot be dragged outside the box, and cannot be
 * zoomed out past the zoom at which the box fills it.
 */

/** The margin the street tiles are prepared with (infra/prepare-map.ps1); imagery and movement end where they do. */
export const AREA_MARGIN_MI = 10;
/** Room kept around a point the map must show, so its marker is not pinned to the edge (about 1.5 miles). */
const POINT_PAD_DEGREES = 0.02;
/** MapLibre's world is 512 pixels across at zoom 0. */
const WORLD_PX = 512;

export function boxContains(box: FitBox, [lng, lat]: LngLat): boolean {
  return lng >= box.west && lng <= box.east && lat >= box.south && lat <= box.north;
}

export function boxContainsBox(outer: FitBox, inner: FitBox): boolean {
  return inner.west >= outer.west && inner.east <= outer.east && inner.south >= outer.south && inner.north <= outer.north;
}

export function unionBox(a: FitBox, b: FitBox): FitBox {
  return { west: Math.min(a.west, b.west), south: Math.min(a.south, b.south), east: Math.max(a.east, b.east), north: Math.max(a.north, b.north) };
}

/** The box around a point the map must show, with room around its marker. */
export function pointBox([lng, lat]: LngLat): FitBox {
  return { west: Math.max(-180, lng - POINT_PAD_DEGREES), south: Math.max(-85, lat - POINT_PAD_DEGREES),
    east: Math.min(180, lng + POINT_PAD_DEGREES), north: Math.min(85, lat + POINT_PAD_DEGREES) };
}

/** The limit for a map: the coverage box widened to take in each box the map must show. */
export function limitBox(area: FitBox, shown: ReadonlyArray<FitBox | null>): FitBox {
  return shown.reduce<FitBox>((limit, box) => box === null ? limit : unionBox(limit, box), area);
}

const mercatorX = (lng: number) => (lng + 180) / 360;
const mercatorY = (lat: number) => {
  const phi = lat * Math.PI / 180;
  return (1 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / Math.PI) / 2;
};

/**
 * The lowest zoom at which the box fills a map of this size: below it the map would show past the box on some side.
 * Null when the map has no size yet.
 */
export function fillZoom(box: FitBox, widthPx: number, heightPx: number): number | null {
  if (!(widthPx > 0) || !(heightPx > 0)) return null;
  const spanX = mercatorX(box.east) - mercatorX(box.west), spanY = mercatorY(box.south) - mercatorY(box.north);
  if (!(spanX > 0) || !(spanY > 0)) return null;
  return Math.max(Math.log2(widthPx / (WORLD_PX * spanX)), Math.log2(heightPx / (WORLD_PX * spanY)), 0);
}
