import { test } from "node:test";
import assert from "node:assert/strict";
import { arrivalText, formatTimeRange } from "./date";

const plain = (text: string) => text.replace(/\s/g, " ");

test("a visit within one half of the day writes AM or PM once", () => {
  assert.equal(plain(formatTimeRange("2026-10-07T18:30:00.000Z", "2026-10-07T20:30:00.000Z", "America/Chicago", "en-US")), "1:30 - 3:30 PM");
  assert.equal(plain(formatTimeRange("2026-10-07T14:00:00.000Z", "2026-10-07T15:00:00.000Z", "America/Chicago", "en-US")), "9:00 - 10:00 AM");
});

test("a visit across noon writes both", () => {
  assert.equal(plain(formatTimeRange("2026-10-07T16:30:00.000Z", "2026-10-07T18:00:00.000Z", "America/Chicago", "en-US")), "11:30 AM - 1:00 PM");
});

test("a 24-hour locale shows both times whole", () => {
  assert.equal(plain(formatTimeRange("2026-10-07T18:30:00.000Z", "2026-10-07T20:30:00.000Z", "America/Chicago", "en-GB")), "13:30 - 15:30");
});

test("an unreadable time is an error, not a made-up time", () => {
  assert.throws(() => formatTimeRange("not a time", "2026-10-07T20:30:00.000Z", "America/Chicago", "en-US"), /unreadable time/);
});

test("an arrival window is said as it is to a customer: AM or PM once when it is shared, and minutes only when there are any", () => {
  const said = (start: string, end: string) => arrivalText({ start: `2026-10-07T${start}:00.000Z`, end: `2026-10-07T${end}:00.000Z` }, "America/Chicago");
  assert.equal(said("17:00", "21:00"), "12 to 4 PM");
  assert.equal(said("13:00", "17:00"), "8 AM to 12 PM");
  assert.equal(said("14:30", "16:00"), "9:30 to 11 AM");
});
