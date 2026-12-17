import assert from "node:assert/strict";
import test from "node:test";
import { dayStart, inMetroOnAny, metroOn } from "./boardTechniciansCore";

const moved = [
  { effectiveDate: dayStart("2026-12-01"), metroId: "metro-omaha" },
  { effectiveDate: dayStart("2026-12-20"), metroId: "metro-paso-robles" },
];

test("a technician works in the metro of their latest assignment in effect that day", () => {
  assert.equal(metroOn(moved, dayStart("2026-11-30")), null);
  assert.equal(metroOn(moved, dayStart("2026-12-01")), "metro-omaha");
  assert.equal(metroOn(moved, dayStart("2026-12-19")), "metro-omaha");
  assert.equal(metroOn(moved, dayStart("2026-12-20")), "metro-paso-robles");
  // Order of the rows does not matter.
  assert.equal(metroOn([...moved].reverse(), dayStart("2026-12-21")), "metro-paso-robles");
});

test("a map of several days includes a technician who works in its metro on any of them", () => {
  const days = [dayStart("2026-12-18"), dayStart("2026-12-21")];
  assert.equal(inMetroOnAny(moved, "metro-omaha", days), true);
  assert.equal(inMetroOnAny(moved, "metro-paso-robles", days), true);
  assert.equal(inMetroOnAny(moved, "metro-paso-robles", [dayStart("2026-12-18")]), false);
  assert.equal(inMetroOnAny([], "metro-omaha", days), false);
  assert.equal(inMetroOnAny(moved, "metro-omaha", []), false);
});
