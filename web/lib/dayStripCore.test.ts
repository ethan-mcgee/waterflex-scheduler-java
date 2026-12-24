import assert from "node:assert/strict";
import { test } from "node:test";
import { firstShown, shortDay } from "./dayStripCore";

test("a date is named as itself, whatever zone the computer is in", () => {
  assert.equal(shortDay("2027-01-12"), "Tue, Jan 12");
});

test("a long strip slides along with its day and stops at its ends", () => {
  assert.deepEqual([firstShown(10, 9, 15), firstShown(20, 0, 15), firstShown(20, 10, 15), firstShown(20, 19, 15), firstShown(20, 20, 15)], [0, 0, 3, 5, 5]);
});
