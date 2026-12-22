import assert from "node:assert/strict";
import test from "node:test";
import { hoursOf, hourText, minuteOn, minuteText, placeSpan } from "./dayColumnsCore";

test("an instant is read on the metro's clock and held to the day", () => {
  assert.equal(minuteOn(new Date("2026-12-22T15:30:00Z"), "2026-12-22", "America/Chicago"), 9 * 60 + 30);
  assert.equal(minuteOn(new Date("2026-12-22T17:30:00Z"), "2026-12-22", "America/Los_Angeles"), 9 * 60 + 30);
  assert.equal(minuteOn(new Date("2026-12-23T07:00:00Z"), "2026-12-22", "America/Chicago"), 1440);
  assert.equal(minuteOn(new Date("2026-12-22T05:00:00Z"), "2026-12-22", "America/Chicago"), 0);
  assert.equal(minuteOn(new Date("2026-12-22T06:00:00Z"), "2026-12-22", "America/Chicago"), 0);
});

test("the hours hold an early or late visit and never shrink below a working day", () => {
  assert.deepEqual(hoursOf([]), { from: 8, to: 17 });
  assert.deepEqual(hoursOf([{ startMin: 450, endMin: 500 }, { startMin: 1000, endMin: 1085 }]), { from: 7, to: 19 });
});

test("a span is placed by its share of the hours", () => {
  assert.deepEqual(placeSpan({ startMin: 540, endMin: 600 }, { from: 8, to: 18 }), { top: "10%", height: "10%" });
});

test("hours and minutes read as a clock does", () => {
  assert.deepEqual([0, 8, 12, 17, 24].map(hourText), ["12 AM", "8 AM", "12 PM", "5 PM", "12 AM"]);
  assert.deepEqual([5, 545, 720, 785].map(minuteText), ["12:05 AM", "9:05 AM", "12:00 PM", "1:05 PM"]);
});
