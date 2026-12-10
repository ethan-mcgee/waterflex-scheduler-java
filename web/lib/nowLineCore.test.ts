import { test } from "node:test";
import assert from "node:assert/strict";
import { clockLabel, minuteInTz, msToNextMinute, nowMark } from "./nowLineCore";

const CHICAGO = "America/Chicago";
// 3:10 PM UTC on a Wednesday in October is 10:10 AM in Chicago (UTC-5 in daylight time).
const AT = new Date("2026-10-07T15:10:00.000Z");

test("on the metro's today, the line sits at the metro's local time with that time on its tag", () => {
  assert.deepEqual(nowMark("2026-10-07", CHICAGO, 8 * 60, 17 * 60, AT), { minute: 10 * 60 + 10, label: "10:10 AM" });
});

test("another day on screen draws no line, though it is the same day elsewhere", () => {
  assert.equal(nowMark("2026-10-08", CHICAGO, 8 * 60, 17 * 60, AT), null);
  // 11:30 PM in Chicago is already the next day in UTC; the metro's own date decides.
  const lateEvening = new Date("2026-10-08T04:30:00.000Z");
  assert.equal(nowMark("2026-10-08", CHICAGO, 0, 24 * 60, lateEvening), null);
  assert.deepEqual(nowMark("2026-10-07", CHICAGO, 0, 24 * 60, lateEvening), { minute: 23 * 60 + 30, label: "11:30 PM" });
});

test("before or after the hours the calendar shows, there is no line; at either edge there is", () => {
  assert.equal(nowMark("2026-10-07", CHICAGO, 11 * 60, 17 * 60, AT), null);
  assert.equal(nowMark("2026-10-07", CHICAGO, 6 * 60, 10 * 60, AT), null);
  assert.equal(nowMark("2026-10-07", CHICAGO, 10 * 60 + 10, 17 * 60, AT)?.minute, 610);
  assert.equal(nowMark("2026-10-07", CHICAGO, 6 * 60, 10 * 60 + 10, AT)?.minute, 610);
});

test("the tag always shows minutes, and reads noon and midnight as 12", () => {
  assert.equal(clockLabel(9 * 60 + 5), "9:05 AM");
  assert.equal(clockLabel(12 * 60), "12:00 PM");
  assert.equal(clockLabel(0), "12:00 AM");
  assert.equal(clockLabel(23 * 60 + 59), "11:59 PM");
});

test("local minutes follow the time zone, daylight saving included", () => {
  assert.equal(minuteInTz(AT, CHICAGO), 610);
  assert.equal(minuteInTz(new Date("2026-12-10T18:26:00.000Z"), CHICAGO), 12 * 60 + 26);
  assert.equal(minuteInTz(AT, "UTC"), 15 * 60 + 10);
});

test("the line next moves at the start of the next minute", () => {
  assert.equal(msToNextMinute(new Date("2026-10-07T15:10:00.000Z")), 60_000);
  assert.equal(msToNextMinute(new Date("2026-10-07T15:10:59.250Z")), 750);
});
