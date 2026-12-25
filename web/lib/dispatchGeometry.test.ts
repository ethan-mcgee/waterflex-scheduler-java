import { required } from "./contracts";
import assert from "node:assert/strict";
import test from "node:test";
import { isDispatchGeometry } from "./dispatchGeometry";

function payload() {
  return {
    type: "FeatureCollection", routingIdentity: "roads", serviceDate: "2026-09-22", phase: "current",
    features: [{ type: "Feature", properties: { technicianId: "tech", interval: "tech:0", legIndex: 0, seconds: 120, meters: 800 },
      geometry: { type: "LineString", coordinates: [[-95.93, 41.25], [-95.94, 41.26], [-95.95, 41.27]] } }],
    stops: [{ id: "visit", technicianId: "tech", sequence: 0, plannedStart: "2026-09-22T15:00:00Z", lat: 41.27, lng: -95.95 }],
  };
}

test("accepts road coordinates and empty schedules", () => {
  assert.ok(isDispatchGeometry(payload(), "2026-09-22", "current"));
  assert.ok(isDispatchGeometry({ ...payload(), features: [], stops: [] }, "2026-09-22", "current"));
});

test("validates saved segment timing and coverage before rendering", () => {
  const segment = { departure: "2026-09-22T14:50:00Z", returnedAt: "2026-09-22T16:10:00Z", visitIds: ["visit"] };
  assert.ok(isDispatchGeometry({ ...payload(), segments: { tech: [segment] } }, "2026-09-22", "current"));
  for (const segments of [null, [], { tech: null }, { tech: [] }, { tech: [segment, segment] },
    { tech: [{ ...segment, visitIds: ["hold"] }] }, { tech: [{ ...segment, departure: "2026-09-22T15:10:00Z" }] },
    { tech: [{ ...segment, returnedAt: "invalid" }] }])
    assert.equal(isDispatchGeometry({ ...payload(), segments }, "2026-09-22", "current"), false);
});

test("rejects Java tree metadata and malformed coordinates before map rendering", () => {
  for (const geometry of [
    { nodeType: "OBJECT", object: true, array: false },
    { type: "Point", coordinates: [-95.93, 41.25] },
    ...[[], [[1, 2]], [[1, 2], [NaN, 3]], [[1, 2], [181, 3]], [[1, 2], [3, 91]], [[1, 2], ["3", 4]], [[1, 2], [3]]]
      .map((coordinates) => ({ type: "LineString", coordinates })),
  ]) {
    const data = payload();
    assert.equal(isDispatchGeometry({ ...data, features: [{ ...data.features[0], geometry }] }, "2026-09-22", "current"), false);
  }
});

test("rejects stale dates, phases, missing routes, and invalid stop times", () => {
  assert.equal(isDispatchGeometry(payload(), "2026-09-23", "current"), false);
  assert.equal(isDispatchGeometry(payload(), "2026-09-22", "after"), false);
  assert.equal(isDispatchGeometry({ ...payload(), features: [] }, "2026-09-22", "current"), false);
  const data = payload();
  required(data.stops[0]).plannedStart = "invalid";
  assert.equal(isDispatchGeometry(data, "2026-09-22", "current"), false);
});

test("endpoints name their anchors, and only home or depot is accepted", () => {
  const endpoint = { technicianId: "tech", departure: "DEPOT", returnTo: "HOME", departureLat: 41.2, departureLng: -95.9, returnLat: 41.3, returnLng: -96 };
  assert.ok(isDispatchGeometry({ ...payload(), endpoints: [endpoint] }, "2026-09-22", "current"));
  for (const change of [{ departure: "OFFICE" }, { returnTo: undefined }, { departure: null }])
    assert.equal(isDispatchGeometry({ ...payload(), endpoints: [{ ...endpoint, ...change }] }, "2026-09-22", "current"), false);
});

test("totals are optional, a zero cost is a real cost, and an unavailable cost carries its reason", () => {
  const check = (totals: unknown) => isDispatchGeometry({ ...payload(), totals }, "2026-09-22", "current");
  assert.ok(check({ seconds: 120, meters: 800, costCents: 0 }));
  assert.ok(check({ seconds: 120, meters: 800, costCents: null, costUnavailableReason: "Not priced" }));
  for (const totals of [null, { seconds: 120, meters: 800, costCents: null }, { seconds: -1, meters: 800, costCents: 5 },
    { seconds: 120, meters: 800, costCents: 1.5 }, { seconds: 120, meters: 800 }, { seconds: 120, meters: 800, costCents: 5, costUnavailableReason: "x" }])
    assert.equal(check(totals), false, JSON.stringify(totals));
});

test("totals may name the busiest technician, with minutes that make a share", () => {
  const check = (busiest: unknown, cost: object = { costCents: 5 }) => isDispatchGeometry({ ...payload(), totals: { seconds: 120, meters: 800, ...cost, busiest } }, "2026-09-22", "current");
  assert.ok(check({ technicianId: "a", paidMinutes: 442, regularMinutes: 480 }));
  assert.ok(check({ technicianId: "a", paidMinutes: 0, regularMinutes: 480 }));
  for (const busiest of [null, {}, { technicianId: "", paidMinutes: 1, regularMinutes: 480 }, { technicianId: "a", paidMinutes: 0, regularMinutes: 0 },
    { technicianId: "a", paidMinutes: 481, regularMinutes: 480 }, { technicianId: "a", paidMinutes: -1, regularMinutes: 480 }, { technicianId: "a", regularMinutes: 480 }])
    assert.equal(check(busiest), false, JSON.stringify(busiest));
  assert.equal(check({ technicianId: "a", paidMinutes: 442, regularMinutes: 480 }, { costCents: null, costUnavailableReason: "Not priced" }), false, "A day that does not hold has no busiest technician");
});

test("skipped technician-days must say who and why", () => {
  assert.ok(isDispatchGeometry({ ...payload(), skippedTechnicianDays: [{ technicianId: "t", reason: "LOCATION_UNRESOLVED", message: "No match" }] }, "2026-09-22", "current"));
  assert.equal(isDispatchGeometry({ ...payload(), skippedTechnicianDays: [{ technicianId: "t" }] }, "2026-09-22", "current"), false);
});
