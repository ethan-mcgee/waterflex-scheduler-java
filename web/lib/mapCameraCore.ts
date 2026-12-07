import { z } from "zod";

/**
 * Where a route map was left: its center and zoom, kept per page and metro for the browser tab's session, so leaving
 * the schedule or the dispatch board and coming back finds the map as the user had zoomed and panned it.
 */

export const MAP_PAGES = ["schedule", "dispatch"] as const;
export type MapPage = (typeof MAP_PAGES)[number];

const mapCamera = z.object({
  lng: z.number().finite().min(-180).max(180),
  lat: z.number().finite().min(-90).max(90),
  zoom: z.number().finite().min(0).max(24),
}).strict();
export type MapCamera = z.infer<typeof mapCamera>;

/** The storage key of a page's map camera for one metro. */
export function mapCameraKey(page: MapPage, metroId: string): string {
  return `waterflex.map.camera.${page}.${metroId}`;
}

/** The stored camera, or null when none is kept or storage holds something that is not one. */
export function parseMapCamera(raw: string | null): MapCamera | null {
  if (raw === null) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  const parsed = mapCamera.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A camera as it is stored, rounded well below what the eye can see (about 10 cm, a thousandth of a zoom level). */
export function storedMapCamera(camera: MapCamera): string {
  const round = (value: number, places: number) => Number(value.toFixed(places));
  const kept = mapCamera.parse({ lng: round(camera.lng, 6), lat: round(camera.lat, 6), zoom: round(camera.zoom, 3) });
  return JSON.stringify(kept);
}
