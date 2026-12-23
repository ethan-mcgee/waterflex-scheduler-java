import assert from "node:assert/strict";
import test from "node:test";
import { offeredTypes } from "./workOrderTypesCore";

test("a dealership that has used no type is offered the usual two", () => {
  assert.deepEqual(offeredTypes([]), ["Rental", "Warranty"]);
});

test("the types in use are offered as they are written, each once, with the usual two among them", () => {
  assert.deepEqual(offeredTypes(["Maintenance", "warranty", " Installation ", "Maintenance", "  "]), ["Installation", "Maintenance", "Rental", "warranty"]);
});
