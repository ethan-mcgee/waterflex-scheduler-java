import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENDA_DESCRIPTION_LINES, CARD_INSET_PX, cardLayout, DEFAULT_HOUR_PX, fittedHourPx, MAX_HOUR_PX, MIN_HOUR_PX, minCardPx } from "./calendarFitCore";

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

test("visit cards keep their 32 px floor at the default hour and shrink with shorter hours", () => {
  assert.equal(minCardPx(DEFAULT_HOUR_PX), 32);
  assert.equal(minCardPx(MAX_HOUR_PX), 32);
  assert.equal(minCardPx(MIN_HOUR_PX), 18);
});

/** A visit's card height on the timeline at an hour height: its minutes, less the gap above and below, never under the floor. */
const visitPx = (minutes: number, hourPx = DEFAULT_HOUR_PX) => Math.max(minCardPx(hourPx), Math.round(minutes / 60 * hourPx) - 2 * CARD_INSET_PX);

test("a short visit puts its time and customer on one line", () => {
  assert.deepEqual(cardLayout(visitPx(30), 1), { kind: "single" });
  assert.deepEqual(cardLayout(visitPx(60, MIN_HOUR_PX), 1), { kind: "single" });
});

test("an hour's visit shows the time and place, the customer and the account line, with no room for a description", () => {
  assert.deepEqual(cardLayout(visitPx(60), 1), { kind: "stacked", place: true, thirdLine: "account", descriptionLines: 0 });
});

test("longer visits give the description the whole lines left", () => {
  assert.deepEqual(cardLayout(visitPx(90), 1), { kind: "stacked", place: true, thirdLine: "account", descriptionLines: 2 });
  assert.deepEqual(cardLayout(visitPx(120), 1), { kind: "stacked", place: true, thirdLine: "account", descriptionLines: 4 });
  assert.deepEqual(cardLayout(visitPx(120, MAX_HOUR_PX), 1), { kind: "stacked", place: true, thirdLine: "account", descriptionLines: 15 });
});

test("a card between two and three lines tall leaves the third line off rather than cutting it", () => {
  assert.deepEqual(cardLayout(40, 1), { kind: "stacked", place: true, thirdLine: null, descriptionLines: 0 });
});

test("a card sharing its column drops the place and account and keeps the reason codes", () => {
  assert.deepEqual(cardLayout(visitPx(60), 2), { kind: "stacked", place: false, thirdLine: "codes", descriptionLines: 0 });
  assert.deepEqual(cardLayout(visitPx(120), 3), { kind: "stacked", place: false, thirdLine: "codes", descriptionLines: 0 });
});

test("the agenda list's cards show every line and a short description", () => {
  assert.deepEqual(cardLayout(null, 1), { kind: "stacked", place: true, thirdLine: "account", descriptionLines: AGENDA_DESCRIPTION_LINES });
});

test("an unmeasurable card or lane is an error, not a guessed layout", () => {
  assert.throws(() => cardLayout(Number.NaN, 1), /cannot be laid out/);
  assert.throws(() => cardLayout(60, 0), /cannot be laid out/);
});
