import { test } from "node:test";
import assert from "node:assert/strict";
import { nearestDepot, nextDue } from "./recurrenceCore";

test("the next due date is the last visit plus the interval, or the start date before any visit", () => {
  assert.equal(nextDue({ intervalUnit: "WEEK", intervalCount: 6, startDate: "2026-01-05", lastVisitDate: null }), "2026-01-05");
  assert.equal(nextDue({ intervalUnit: "WEEK", intervalCount: 6, startDate: "2026-01-05", lastVisitDate: "2026-10-20" }), "2026-12-01");
  assert.equal(nextDue({ intervalUnit: "MONTH", intervalCount: 3, startDate: "2026-01-05", lastVisitDate: "2026-09-15" }), "2026-12-15");
  // A month keeps its day, or the month's last when it has no such day, across a year's end too.
  assert.equal(nextDue({ intervalUnit: "MONTH", intervalCount: 1, startDate: "2026-01-05", lastVisitDate: "2026-01-31" }), "2026-02-28");
  assert.equal(nextDue({ intervalUnit: "MONTH", intervalCount: 1, startDate: "2026-01-05", lastVisitDate: "2028-01-31" }), "2028-02-29");
  assert.equal(nextDue({ intervalUnit: "MONTH", intervalCount: 2, startDate: "2026-01-05", lastVisitDate: "2026-11-30" }), "2027-01-30");
});

test("a skipped due date moves the next one on by an interval, until a later visit counts instead", () => {
  const series = { intervalUnit: "MONTH" as const, intervalCount: 3, startDate: "2026-10-01", lastVisitDate: null };
  assert.equal(nextDue({ ...series, skippedDue: null }), "2026-10-01");
  assert.equal(nextDue({ ...series, skippedDue: "2026-10-01" }), "2027-01-01");
  assert.equal(nextDue({ ...series, lastVisitDate: "2026-07-10", skippedDue: "2026-10-10" }), "2027-01-10");
  assert.equal(nextDue({ ...series, lastVisitDate: "2026-12-05", skippedDue: "2026-10-01" }), "2027-03-05");
});

test("a series belongs to the nearest depot whose service radius reaches it, and to none when none does", () => {
  const depots = [{ id: "near", lat: 41.25, lng: -95.93, radiusMi: 10 }, { id: "far", lat: 41.6, lng: -96.3, radiusMi: 65 }];
  assert.equal(nearestDepot({ lat: 41.26, lng: -95.94 }, depots), "near");
  // Outside the near depot's radius, the far one still reaches.
  assert.equal(nearestDepot({ lat: 41.5, lng: -96.2 }, depots), "far");
  assert.equal(nearestDepot({ lat: 45, lng: -100 }, depots), null);
});
