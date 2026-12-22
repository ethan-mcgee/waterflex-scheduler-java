import { test } from "node:test";
import assert from "node:assert/strict";
import { CATEGORY_COLORS, categoryColor, nextColor, serviceColor } from "./categoryColors";

test("each category color is its own, and an uncategorized code is gray and like none of them", () => {
  const drawn = [...CATEGORY_COLORS.map(color => serviceColor({ color })), serviceColor(null)];
  for (const shade of ["color", "tint", "text"] as const) assert.equal(new Set(drawn.map(item => item[shade])).size, drawn.length, shade);
  assert.equal(serviceColor({ color: "blue" }).drive, "rgba(37, 99, 235, 0.3)");
  assert.match(serviceColor(null).color, /^#(..)\1\1$/);
});

test("a stored color the palette does not have is refused, never drawn as a default", () => {
  assert.equal(categoryColor("teal"), "teal");
  assert.throws(() => categoryColor("#2563eb"), /Unknown reason code category color/);
  assert.throws(() => categoryColor(""), /Unknown/);
});

test("a new category is offered an unused color, then the least used", () => {
  assert.equal(nextColor([]), "blue");
  assert.equal(nextColor(["blue", "amber"]), "teal");
  assert.equal(nextColor([...CATEGORY_COLORS, "blue", "teal"]), "amber");
});
