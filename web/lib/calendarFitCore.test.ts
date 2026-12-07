import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_HOUR_PX, fittedHourPx, MAX_HOUR_PX, MIN_HOUR_PX, minCardPx } from "./calendarFitCore";

test("the hour fills the grid's space in whole pixels, so the day never overflows it", () => {
  assert.equal(fittedHourPx(540, 9), 60);
  assert.equal(fittedHourPx(545, 9), 60);
  assert.ok((fittedHourPx(733, 11) ?? Infinity) * 11 <= 733);
});

test("a short or tall space stays within the readable range", () => {
  assert.equal(fittedHourPx(100, 10), MIN_HOUR_PX);
  assert.equal(fittedHourPx(5000, 9), MAX_HOUR_PX);
});

test("an unmeasured or hidden grid gives no size rather than a made-up one", () => {
  assert.equal(fittedHourPx(0, 9), null);
  assert.equal(fittedHourPx(-20, 9), null);
  assert.equal(fittedHourPx(600, 0), null);
  assert.equal(fittedHourPx(Number.NaN, 9), null);
});

test("visit cards keep their 40 px floor at the default hour and shrink with shorter hours", () => {
  assert.equal(minCardPx(DEFAULT_HOUR_PX), 40);
  assert.equal(minCardPx(MAX_HOUR_PX), 40);
  assert.equal(minCardPx(MIN_HOUR_PX), 23);
});
