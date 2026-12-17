import { test } from "node:test";
import assert from "node:assert/strict";
import { isTimeZone, timeZoneAt, timeZoneName } from "./timeZone";

test("a dealership's zone comes from its pin, across every US clock", () => {
  assert.equal(timeZoneAt(35.6266, -120.691), "America/Los_Angeles", "Paso Robles");
  assert.equal(timeZoneAt(34.953, -120.4357), "America/Los_Angeles", "Santa Maria");
  assert.equal(timeZoneAt(41.2565, -95.9345), "America/Chicago", "Omaha");
  assert.equal(timeZoneAt(33.4484, -112.074), "America/Phoenix", "Phoenix keeps standard time");
  assert.equal(timeZoneAt(40.7128, -74.006), "America/New_York", "New York");
  assert.equal(timeZoneAt(61.2181, -149.9003), "America/Anchorage", "Anchorage");
  assert.equal(timeZoneAt(21.3069, -157.8583), "Pacific/Honolulu", "Honolulu");
});

test("a state that spans two zones is split by the pin, not the state", () => {
  // Nebraska: Omaha is Central, Scottsbluff is Mountain.
  assert.equal(timeZoneAt(41.8666, -103.6672), "America/Denver", "Scottsbluff, Nebraska");
  // Texas: Houston is Central, El Paso is Mountain.
  assert.equal(timeZoneAt(29.7604, -95.3698), "America/Chicago", "Houston");
  assert.equal(timeZoneAt(31.7619, -106.485), "America/Denver", "El Paso");
});

test("a pin at sea or off the planet is refused, not given a zone", () => {
  assert.throws(() => timeZoneAt(30, -140), /not on land/);
  for (const [lat, lng] of [[91, 0], [0, 181], [Number.NaN, 0], [0, Number.POSITIVE_INFINITY]] as const)
    assert.throws(() => timeZoneAt(lat, lng), /no time zone/);
});

test("zones are checked and named the way people say them", () => {
  assert.equal(isTimeZone("America/Los_Angeles"), true);
  assert.equal(isTimeZone("Mars/Olympus_Mons"), false);
  assert.equal(isTimeZone("PST"), false, "An abbreviation is not a zone the portal stores");
  assert.equal(timeZoneName("America/Los_Angeles"), "Pacific Time");
  assert.equal(timeZoneName("America/Chicago"), "Central Time");
  assert.throws(() => timeZoneName("Nowhere/Town"), /Unknown time zone/);
});
