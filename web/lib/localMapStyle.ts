import type { StyleSpecification } from "maplibre-gl";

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
