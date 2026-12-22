import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_CATEGORIES, unsorted } from "./demoCodesCore";
import { FAKE_SERVICE_CODES } from "./fakeDataCore";
import { MAX_CATEGORY_NAME } from "./reasonCodeCategories";
import { MAX_DURATION_MIN, MIN_DURATION_MIN } from "./reasonCodesCore";

test("the demo sorts the client's own codes and its own, each once, into categories of their own color", () => {
  const codes = DEMO_CATEGORIES.flatMap(item => [...item.own, ...item.codes.map(code => code.code)]);
  assert.equal(new Set(codes).size, codes.length);
  for (const own of FAKE_SERVICE_CODES) assert.ok(codes.includes(own), own);
  assert.equal(new Set(DEMO_CATEGORIES.map(item => item.color)).size, DEMO_CATEGORIES.length);
  for (const item of DEMO_CATEGORIES) {
    assert.ok(item.name.length <= MAX_CATEGORY_NAME);
    for (const { estDurationMin } of item.codes) assert.ok(estDurationMin >= MIN_DURATION_MIN && estDurationMin <= MAX_DURATION_MIN);
  }
});

test("only a catalog nobody has sorted is sorted again", () => {
  const codes = [{ code: "FILTER", name: "Filter", category: "F" }, { code: "REPAIR", name: "Repair", category: "R" }];
  assert.equal(unsorted(codes, ["F", "R"]), true);
  assert.equal(unsorted(codes.map(item => ({ ...item, category: null })), []), true);
  assert.equal(unsorted(codes, ["Filters", "R"]), false, "one was renamed");
  assert.equal(unsorted(codes, ["F", "R", "Extra"]), false, "one was added");
  assert.equal(unsorted([{ code: "FILTER", name: "Filter", category: "R" }, { code: "REPAIR", name: "Repair", category: "R" }], ["F", "R"]), false, "a code was moved");
});
