import { test } from "node:test";
import assert from "node:assert/strict";
import { laneLayout } from "./scheduleLanes";

const hour = (id: string, from: number, to: number) => ({ id, top: from * 60, bottom: to * 60 });
const lanes = (placed: ReturnType<typeof laneLayout>, ids: string[]) => ids.map(id => {
  const place = placed.get(id);
  if (place === undefined) throw new Error(`No lane for ${id}`);
  return `${place.lane}/${place.lanes}`;
});

test("back-to-back places overlapping a visit alternate between two lanes, calendar style", () => {
  const placed = laneLayout([hour("visit", 15, 16), hour("w1530", 15.5, 16.5), hour("w1600", 16, 17), hour("w1630", 16.5, 17.5)]);
  assert.deepEqual(lanes(placed, ["visit", "w1530", "w1600", "w1630"]), ["0/2", "1/2", "0/2", "1/2"]);
});

test("a shape that overlaps nothing is drawn full width", () => {
  const placed = laneLayout([hour("north", 8, 9), hour("south", 10, 11)]);
  assert.deepEqual(lanes(placed, ["north", "south"]), ["0/1", "0/1"]);
});

test("shapes that only touch do not share a group", () => {
  const placed = laneLayout([hour("a", 9, 10), hour("b", 10, 11), hour("c", 10.5, 11.5)]);
  assert.deepEqual(lanes(placed, ["a", "b", "c"]), ["0/1", "0/2", "1/2"]);
});

test("three shapes that all overlap take three lanes, the longest first when they start together", () => {
  const placed = laneLayout([hour("short", 9, 9.5), hour("long", 9, 11), hour("middle", 9.25, 10)]);
  assert.deepEqual(lanes(placed, ["long", "short", "middle"]), ["0/3", "1/3", "2/3"]);
});

test("the input order does not change the layout", () => {
  const items = [hour("visit", 15, 16), hour("w1530", 15.5, 16.5), hour("w1600", 16, 17), hour("w1630", 16.5, 17.5)];
  assert.deepEqual(laneLayout([...items].reverse()), laneLayout(items));
});

test("no shapes lay out to nothing", () => {
  assert.equal(laneLayout([]).size, 0);
});
