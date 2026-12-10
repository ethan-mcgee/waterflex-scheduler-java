import { test } from "node:test";
import assert from "node:assert/strict";
import { hourMarks } from "./timeAxisCore";

const EIGHT = 8 * 60, FIVE = 17 * 60;

test("every hour line from the first to the last has a label on it, the edges sitting just inside", () => {
  const marks = hourMarks(EIGHT, FIVE, 60);
  assert.deepEqual(marks.map(mark => mark.minute), [480, 540, 600, 660, 720, 780, 840, 900, 960, 1020]);
  assert.deepEqual(marks.map(mark => mark.top), [0, 60, 120, 180, 240, 300, 360, 420, 480, 540]);
  assert.equal(marks[0]?.placement, "below");
  assert.equal(marks.at(-1)?.placement, "above");
  assert.ok(marks.slice(1, -1).every(mark => mark.placement === "line" && mark.tick));
  assert.equal(marks[0]?.tick, false);
  assert.equal(marks.at(-1)?.tick, false);
});

test("a one hour day has its two edges labeled and nothing between", () => {
  assert.deepEqual(hourMarks(EIGHT, 9 * 60, 64).map(mark => [mark.minute, mark.placement]), [[480, "below"], [540, "above"]]);
});

test("a timeline off the hour, empty or with no height is a mistake, never drawn", () => {
  assert.throws(() => hourMarks(EIGHT + 30, FIVE, 60), /on the hour/);
  assert.throws(() => hourMarks(EIGHT, EIGHT, 60), /ends after/);
  assert.throws(() => hourMarks(EIGHT, FIVE, 0), /taller/);
  assert.throws(() => hourMarks(EIGHT, FIVE, Number.NaN), /taller/);
});
