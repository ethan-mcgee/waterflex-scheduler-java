import { test } from "node:test";
import assert from "node:assert/strict";
import { panelFoldKey, panelOpen, parsePanelFold } from "./panelFoldCore";

test("each panel is remembered per view, so Dual keeps its own fold apart from Map and the calendar", () => {
  const keys = new Set([panelFoldKey("routes", "map"), panelFoldKey("routes", "dual"), panelFoldKey("unassigned", "day"), panelFoldKey("unassigned", "dual")]);
  assert.equal(keys.size, 4);
});

test("only a stored open or folded counts; anything else is no choice, not a fold", () => {
  assert.equal(parsePanelFold("open"), "open");
  assert.equal(parsePanelFold("folded"), "folded");
  assert.equal(parsePanelFold(null), null);
  assert.equal(parsePanelFold(""), null);
  assert.equal(parsePanelFold("true"), null);
  assert.equal(parsePanelFold("{\"open\":true}"), null);
});

test("the user's last choice wins over the view's default, and the default stands when there is none", () => {
  assert.equal(panelOpen("open", false), true);
  assert.equal(panelOpen("folded", true), false);
  assert.equal(panelOpen(null, true), true);
  assert.equal(panelOpen(null, false), false);
});
