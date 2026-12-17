import type { StyleSpecification } from "maplibre-gl";
import { SATELLITE_TILE_PATH } from "./satelliteTilesCore";
import type { FitBox } from "./mapFitCore";

/** The tiles' credit, shown by every map's "i" button. */
export const MAP_CREDIT = "© OpenMapTiles © OpenStreetMap contributors";

/**
 * The portal's street style over a region's tile set (`metroServices`). Every region's tile file keeps the source name
 * `omaha`, the name go-pmtiles serves it under, so one style fits them all.
 */
export function localMapStyle(tilesUrl: string): StyleSpecification {
  return {
    version: 8,
    sources: {
      omaha: {
        type: "vector",
        tiles: [`${tilesUrl}/{z}/{x}/{y}.mvt`],
        minzoom: 0,
        maxzoom: 14,
        attribution: MAP_CREDIT,
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#edf2ed" } },
      { id: "parks", type: "fill", source: "omaha", "source-layer": "park", paint: { "fill-color": "#cfe7ce" } },
      { id: "water", type: "fill", source: "omaha", "source-layer": "water", paint: { "fill-color": "#a5d8ec" } },
      { id: "roads", type: "line", source: "omaha", "source-layer": "transportation", paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 14, 2.5] } },
    ],
  };
}

/** A region with no tile set on this portal: the background alone, so routes and stops still draw, without streets. */
export const NO_STREETS_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#edf2ed" } }],
};

/** The satellite raster's source and layer id; the maps' fallback removes both by this name. */
export const SATELLITE_ID = "satellite";
/** The street layers a satellite map hides, and shows again when it falls back. The background stays under both. */
export const STREET_LAYER_IDS = ["parks", "water", "roads"] as const;
/**
 * The deepest zoom the satellite source asks Google for; the map enlarges these tiles for closer views, at no cost.
 * Google answers deeper requests with a billed, enlarged copy of its deepest imagery (checked 2026-12-17: a zoom 22
 * tile over Omaha returned 200), and its high-density tiles at 19 already carry about zoom 20 detail.
 */
const SATELLITE_MAX_ZOOM = 19;

/** Google's imagery for one map: its tile size, and the coverage box outside which no tile is asked for. */
export interface SatelliteLayer { tileSize: number; bounds: FitBox }

/**
 * A map's style: the metro's streets (or the background alone when this portal serves none) and, when `satellite` is
 * set, Google's imagery above them through the portal's relay at `origin`, with the street layers hidden. Hidden layers
 * load no tiles, so the streets cost nothing until a fallback shows them, and the imagery asks for no tile outside its
 * bounds. Without satellite this is exactly `localMapStyle` or `NO_STREETS_STYLE`.
 */
export function mapStyle(tilesUrl: string | null, satellite: SatelliteLayer | null, origin: string): StyleSpecification {
  const streets = tilesUrl === null ? NO_STREETS_STYLE : localMapStyle(tilesUrl);
  if (satellite === null) return streets;
  const hidden = new Set<string>(STREET_LAYER_IDS);
  return {
    ...streets,
    sources: {
      ...streets.sources,
      [SATELLITE_ID]: { type: "raster", tiles: [`${origin}${SATELLITE_TILE_PATH}`], tileSize: satellite.tileSize, minzoom: 0, maxzoom: SATELLITE_MAX_ZOOM,
        bounds: [satellite.bounds.west, satellite.bounds.south, satellite.bounds.east, satellite.bounds.north] },
    },
    layers: [
      ...streets.layers.map(layer => hidden.has(layer.id) ? { ...layer, layout: { ...layer.layout, visibility: "none" as const } } : layer),
      { id: SATELLITE_ID, type: "raster", source: SATELLITE_ID },
    ],
  };
}
