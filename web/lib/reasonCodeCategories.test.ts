import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryRef, firstCategories, groupByCategory, missingQualifications, planMove, widenToCategories, type CategoryRef } from "./reasonCodeCategories";

const category = (id: string, sortOrder: number, name = id): CategoryRef => ({ id, name, color: "blue", sortOrder });
const code = (id: string, categoryId: string | null) => ({ id, categoryId });
const holds = (technicianId: string, ...serviceIds: string[]) => serviceIds.map(serviceId => ({ technicianId, serviceId }));

test("codes stand under their categories in the client's order, and those in none come last", () => {
  const ro = category("ro", 1), pe = category("pe", 0);
  const groups = groupByCategory([{ code: "X9", category: null }, { code: "R1", category: ro }, { code: "P1", category: pe }, { code: "R0", category: ro }]);
  assert.deepEqual(groups.map(group => [group.category?.id ?? null, group.codes.map(item => item.code)]), [["pe", ["P1"]], ["ro", ["R1", "R0"]], [null, ["X9"]]]);
  assert.deepEqual(groupByCategory([]), []);
});

test("a stored category's color is checked, and no category stays none", () => {
  assert.equal(categoryRef(null), null);
  assert.equal(categoryRef({ id: "a", name: "A", color: "rose", sortOrder: 0 })?.color, "rose");
  assert.throws(() => categoryRef({ id: "a", name: "A", color: "pink", sortOrder: 0 }), /Unknown reason code category color/);
});

const catalog = [code("r1", "ro"), code("r2", "ro"), code("p1", "pe"), code("x", null), code("y", null)];

test("naming one code qualifies for its whole category, and an uncategorized code only for itself", () => {
  assert.deepEqual(widenToCategories(["r2"], catalog), ["r1", "r2"]);
  assert.deepEqual(widenToCategories(["x"], catalog), ["x"]);
  assert.deepEqual(widenToCategories([], catalog), []);
  assert.throws(() => widenToCategories(["gone"], catalog), /not in the client's catalog/);
});

test("a technician holding part of a category is given the rest, and nothing for an uncategorized code beside it", () => {
  assert.deepEqual(missingQualifications(catalog, [...holds("a", "r1", "x"), ...holds("b", "p1")]), holds("a", "r2"));
  assert.deepEqual(missingQualifications(catalog, []), []);
});

test("a moved code goes to the technicians of its new category and leaves the others", () => {
  const held = [...holds("a", "r1", "r2"), ...holds("b", "p1"), ...holds("c", "r1", "r2", "p1")];
  assert.deepEqual(planMove(catalog, held, ["r1"], "pe", []), { moving: ["r1"], gained: holds("b", "r1"), lost: holds("a", "r1") });
  // Kept for a booked visit, the technician is qualified for all of the new category.
  assert.deepEqual(planMove(catalog, held, ["r1"], "pe", ["a"]), { moving: ["r1"], gained: [...holds("a", "p1"), ...holds("b", "r1")], lost: [] });
});

test("a category nobody is qualified for takes the technicians of the first moved code that has any", () => {
  const held = [...holds("a", "r1", "r2"), ...holds("b", "p1")];
  assert.deepEqual(planMove(catalog, held, ["x", "r1", "p1"], "new", []), { moving: ["x", "r1", "p1"], gained: holds("a", "x", "p1"), lost: holds("b", "p1") });
  assert.deepEqual(planMove(catalog, [], ["x"], "new", []), { moving: ["x"], gained: [], lost: [] });
  // A category whose codes nobody holds would otherwise take the code from everybody.
  assert.deepEqual(planMove(catalog, holds("a", "x"), ["x"], "pe", []), { moving: ["x"], gained: holds("a", "p1"), lost: [] });
});

test("moved to no category, a code keeps its technicians; one already there does not move", () => {
  const held = holds("a", "r1", "r2");
  assert.deepEqual(planMove(catalog, held, ["r1", "x"], null, []), { moving: ["r1"], gained: [], lost: [] });
  assert.deepEqual(planMove(catalog, held, ["r1"], "ro", []), { moving: [], gained: [], lost: [] });
  assert.throws(() => planMove(catalog, held, ["gone"], "ro", []), /not in the client's catalog/);
});

test("a client without categories starts with one for each first character, named by what its labels share", () => {
  assert.deepEqual(firstCategories([{ code: "R01", name: "RO - Leak" }, { code: "X1", name: "Sales call" }, { code: "r11", name: "RO - Install" }, { code: "D1", name: "DI - Swap" }, { code: "D2", name: "DI install" }]),
    [{ name: "D", codes: ["D1", "D2"] }, { name: "RO", codes: ["R01", "r11"] }, { name: "X", codes: ["X1"] }]);
  assert.deepEqual(firstCategories([{ code: "A1", name: "RO - Leak" }, { code: "R1", name: "ro - Install" }]).map(item => item.name), ["RO (A)", "ro (R)"]);
  assert.throws(() => firstCategories([{ code: " ", name: "Blank" }]), /no characters/);
});
