import { test } from "node:test";
import assert from "node:assert/strict";
import { hourMarks } from "./timeAxisCore";

const EIGHT = 8 * 60, FIVE = 17 * 60;

test("every hour line from the first to the last has a label on it, the edges sitting just inside", () => {
  const marks = hourMarks(EIGHT, FIVE, 60, null);
  assert.deepEqual(marks.map(mark => mark.minute), [480, 540, 600, 660, 720, 780, 840, 900, 960, 1020]);
  assert.deepEqual(marks.map(mark => mark.top), [0, 60, 120, 180, 240, 300, 360, 420, 480, 540]);
  assert.equal(marks[0]?.placement, "below");
  assert.equal(marks.at(-1)?.placement, "above");
  assert.ok(marks.slice(1, -1).every(mark => mark.placement === "line" && mark.tick));
  assert.equal(marks[0]?.tick, false);
  assert.equal(marks.at(-1)?.tick, false);
});

test("a label the current time tag would cover gives way to it, and only that one", () => {
  // 1:10 PM at 60px an hour is 310px down: ten minutes, 10px, under the 1 PM line.
  const at110 = hourMarks(EIGHT, FIVE, 60, 310).map(mark => mark.minute);
  assert.equal(at110.includes(13 * 60), false);
  assert.equal(at110.length, 9);
  // At 1:30 the tag sits between labels, and none gives way.
  assert.equal(hourMarks(EIGHT, FIVE, 60, 330).length, 10);
  // Near the top, the tucked 8 AM label gives way; its middle is 9px under the edge.
  assert.equal(hourMarks(EIGHT, FIVE, 60, 5)[0]?.minute, 9 * 60);
  // Near the bottom, the tucked 5 PM label does.
  assert.equal(hourMarks(EIGHT, FIVE, 60, 535).at(-1)?.minute, 16 * 60);
});

test("a one hour day has its two edges labeled and nothing between", () => {
  assert.deepEqual(hourMarks(EIGHT, 9 * 60, 64, null).map(mark => [mark.minute, mark.placement]), [[480, "below"], [540, "above"]]);
});

test("a timeline off the hour, empty or with no height is a mistake, never drawn", () => {
  assert.throws(() => hourMarks(EIGHT + 30, FIVE, 60, null), /on the hour/);
  assert.throws(() => hourMarks(EIGHT, EIGHT, 60, null), /ends after/);
  assert.throws(() => hourMarks(EIGHT, FIVE, 0, null), /taller/);
  assert.throws(() => hourMarks(EIGHT, FIVE, Number.NaN, null), /taller/);
});
