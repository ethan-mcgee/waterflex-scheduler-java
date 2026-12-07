import { test } from "node:test";
import assert from "node:assert/strict";
import { mapCameraKey, parseMapCamera, storedMapCamera } from "./mapCameraCore";

test("each page keeps its own camera per metro", () => {
  assert.equal(mapCameraKey("schedule", "omaha"), "waterflex.map.camera.schedule.omaha");
  assert.notEqual(mapCameraKey("schedule", "omaha"), mapCameraKey("dispatch", "omaha"));
  assert.notEqual(mapCameraKey("dispatch", "omaha"), mapCameraKey("dispatch", "lincoln"));
});

test("a stored camera reads back as it was left, rounded", () => {
  const stored = storedMapCamera({ lng: -95.93451234567, lat: 41.25651234567, zoom: 12.3456789 });
  assert.deepEqual(parseMapCamera(stored), { lng: -95.934512, lat: 41.256512, zoom: 12.346 });
});

test("a missing or malformed camera is not used", () => {
  assert.equal(parseMapCamera(null), null);
  assert.equal(parseMapCamera("not json"), null);
  assert.equal(parseMapCamera(JSON.stringify({ lng: -95.9, lat: 41.2 })), null);
  assert.equal(parseMapCamera(JSON.stringify({ lng: -95.9, lat: 91, zoom: 10 })), null);
  assert.equal(parseMapCamera(JSON.stringify({ lng: "-95.9", lat: 41.2, zoom: 10 })), null);
  assert.equal(parseMapCamera(JSON.stringify({ lng: -95.9, lat: 41.2, zoom: 30 })), null);
  assert.equal(parseMapCamera(JSON.stringify({ lng: -95.9, lat: 41.2, zoom: 10, bearing: 4 })), null);
  assert.throws(() => storedMapCamera({ lng: Number.NaN, lat: 41.2, zoom: 10 }));
});
