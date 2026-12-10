import { test } from "node:test";
import assert from "node:assert/strict";
import type { GeometryResponse } from "./dispatchGeometry";
import { boxBounds, boxKey, dayFitPoints, fitBox } from "./mapFitCore";

function plan(overrides: Partial<GeometryResponse> = {}): GeometryResponse {
  return {
    type: "FeatureCollection", routingIdentity: "test", serviceDate: "2026-10-06", phase: "current",
    features: [{ type: "Feature", properties: { technicianId: "t1", interval: "a", legIndex: 0, seconds: 60, meters: 900 },
      geometry: { type: "LineString", coordinates: [[-96.0, 41.2], [-95.9, 41.3]] } }],
    stops: [{ id: "v1", technicianId: "t1", sequence: 0, plannedStart: "2026-10-06T14:00:00Z", lat: 41.3, lng: -95.9 }],
    endpoints: [{ technicianId: "t1", departure: "DEPOT", returnTo: "HOME", departureLat: 41.1, departureLng: -96.1, returnLat: 41.4, returnLng: -95.8 }],
    ...overrides,
  };
}

test("the fit frames every road line, stop and route anchor of the shown plans", () => {
  const box = fitBox(dayFitPoints({ plans: [plan(), null], homes: [], visits: [] }));
  assert.deepEqual(box, { west: -96.1, south: 41.1, east: -95.8, north: 41.4 });
});

test("an optimized plan shown beside the current one widens the fit to both", () => {
  const optimized = plan({ phase: "proposal", features: [], stops: [{ id: "v2", technicianId: "t1", sequence: 0, plannedStart: "2026-10-06T15:00:00Z", lat: 41.6, lng: -95.5 }], endpoints: [] });
  const box = fitBox(dayFitPoints({ plans: [plan(), optimized], homes: [], visits: [] }));
  assert.deepEqual(box, { west: -96.1, south: 41.1, east: -95.5, north: 41.6 });
});

test("homes only stand in for route anchors until a plan has loaded", () => {
  const homes = [{ lng: -97, lat: 40 }];
  assert.deepEqual(dayFitPoints({ plans: [null], homes, visits: [] }), [[-97, 40]]);
  const withPlan = fitBox(dayFitPoints({ plans: [plan()], homes, visits: [] }));
  assert.equal(withPlan?.west, -96.1);
});

test("a visit without coordinates is left out, not framed at 0, 0", () => {
  const points = dayFitPoints({ plans: [], homes: [], visits: [{ lng: null, lat: null }, { lng: -95.9, lat: null }, { lng: -95.95, lat: 41.25 }] });
  assert.deepEqual(points, [[-95.95, 41.25]]);
});

test("coordinates off the earth are left out", () => {
  const points = dayFitPoints({ plans: [], homes: [{ lng: Number.NaN, lat: 41 }, { lng: -200, lat: 41 }, { lng: -95, lat: 95 }], visits: [] });
  assert.deepEqual(points, []);
});

test("nothing to frame gives no box, so the fit button can be turned off", () => {
  assert.equal(fitBox([]), null);
  assert.equal(fitBox(dayFitPoints({ plans: [null], homes: [], visits: [] })), null);
});

test("one point frames as a box of no size", () => {
  assert.deepEqual(fitBox([[-95.9, 41.2]]), { west: -95.9, south: 41.2, east: -95.9, north: 41.2 });
});

test("a box gives MapLibre its south-west corner first, and a key that only changes with the box", () => {
  const box = { west: -96.1, south: 41.1, east: -95.8, north: 41.4 };
  assert.deepEqual(boxBounds(box), [[-96.1, 41.1], [-95.8, 41.4]]);
  assert.equal(boxKey({ ...box }), boxKey(box));
  assert.notEqual(boxKey({ ...box, north: 41.5 }), boxKey(box));
  assert.equal(boxKey(null), null);
});
