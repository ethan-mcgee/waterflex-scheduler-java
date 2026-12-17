import { test } from "node:test";
import assert from "node:assert/strict";
import { boxContains, boxContainsBox, fillZoom, limitBox, pointBox } from "./mapLimitsCore";

const OMAHA = { west: -96.6, south: 40.8, east: -95.4, north: 41.7 };

test("the limit is the coverage box, widened only for what the map must show outside it", () => {
  assert.deepEqual(limitBox(OMAHA, [null]), OMAHA);
  assert.deepEqual(limitBox(OMAHA, [pointBox([-96, 41.2])]), OMAHA);
  const home = pointBox([-97.5, 41.2]);
  const widened = limitBox(OMAHA, [home, null]);
  assert.deepEqual(widened, { ...OMAHA, west: home.west });
  assert.ok(boxContains(widened, [-97.5, 41.2]));
  assert.ok(boxContainsBox(widened, home));
  assert.ok(!boxContains(OMAHA, [-97.5, 41.2]));
});

test("a point's box keeps room around its marker and stays on the map's world", () => {
  const box = pointBox([179.99, 84.99]);
  assert.equal(box.east, 180);
  assert.equal(box.north, 85);
  assert.ok(box.west < 179.99 && box.south < 84.99);
});

test("zooming out stops where the box fills the map on its tighter side", () => {
  // A whole-world box fills a 512 pixel square map at zoom 0, and a 1024 pixel one at zoom 1.
  const world = { west: -180, south: -85.0511287798, east: 180, north: 85.0511287798 };
  assert.ok(Math.abs((fillZoom(world, 512, 512) ?? NaN) - 0) < 1e-6);
  assert.ok(Math.abs((fillZoom(world, 1024, 1024) ?? NaN) - 1) < 1e-6);
  // A wide map must zoom in further than a narrow one before the same box fills it.
  const wide = fillZoom(OMAHA, 1200, 600), narrow = fillZoom(OMAHA, 300, 600);
  assert.ok(wide !== null && narrow !== null && wide > narrow);
  // The region fills a typical map somewhere between a state and a city view.
  assert.ok(wide !== null && wide > 7 && wide < 10, String(wide));
});

test("a map with no size, or a box with no area, has no zoom limit yet", () => {
  assert.equal(fillZoom(OMAHA, 0, 600), null);
  assert.equal(fillZoom(OMAHA, 600, Number.NaN), null);
  assert.equal(fillZoom({ west: -96, south: 41, east: -96, north: 41.5 }, 600, 600), null);
});
