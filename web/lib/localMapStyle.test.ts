import { test } from "node:test";
import assert from "node:assert/strict";
import { localMapStyle, mapStyle, NO_STREETS_STYLE, SATELLITE_ID, STREET_LAYER_IDS } from "./localMapStyle";

const TILES = "http://localhost:8083/omaha", ORIGIN = "http://127.0.0.1:3001";
const AREA = { west: -96.6, south: 40.8, east: -95.4, north: 41.7 };

test("without satellite the style is exactly the portal's streets, or the background alone", () => {
  assert.deepEqual(mapStyle(TILES, null, ORIGIN), localMapStyle(TILES));
  assert.deepEqual(mapStyle(null, null, ORIGIN), NO_STREETS_STYLE);
});

test("with satellite the imagery is drawn last through the portal's relay, only inside the coverage, and the street layers are hidden", () => {
  const style = mapStyle(TILES, { tileSize: 512, bounds: AREA }, ORIGIN);
  assert.deepEqual(style.sources[SATELLITE_ID], { type: "raster", tiles: [`${ORIGIN}/api/map/satellite/{z}/{x}/{y}`], tileSize: 512, minzoom: 0, maxzoom: 19,
    bounds: [-96.6, 40.8, -95.4, 41.7] });
  assert.equal(style.layers.at(-1)?.id, SATELLITE_ID);
  for (const id of STREET_LAYER_IDS) assert.equal(style.layers.find(layer => layer.id === id)?.layout?.visibility, "none", id);
  assert.equal(style.layers.find(layer => layer.id === "background")?.layout, undefined);
  // The street source stays, so a fallback only shows its layers again.
  assert.ok(style.sources.omaha);
  // The streets' own style is not changed by building a satellite one.
  assert.equal(localMapStyle(TILES).layers.find(layer => layer.id === "roads")?.layout, undefined);
});

test("a region with no street tiles still gets satellite imagery over the background", () => {
  const style = mapStyle(null, { tileSize: 256, bounds: AREA }, ORIGIN);
  assert.deepEqual(style.layers.map(layer => layer.id), ["background", SATELLITE_ID]);
});
