import { test } from "node:test";
import assert from "node:assert/strict";
import { panelFoldKey, panelOpen, parsePanelFold } from "./panelFoldCore";

test("each panel is remembered per view, so Dual keeps its own fold apart from Map and the calendar", () => {
  const keys = new Set([panelFoldKey("routes", "map"), panelFoldKey("routes", "dual"), panelFoldKey("unassigned", "day"), panelFoldKey("unassigned", "dual"),
    panelFoldKey("changes", "board")]);
  assert.equal(keys.size, 5);
  assert.equal(panelFoldKey("routes", "map"), "waterflex.schedule.fold.routes.map", "Folds already stored keep their keys");
  assert.equal(panelFoldKey("changes", "board"), "waterflex.dispatch.fold.changes");
});

test("the map legend has one fold for every map, so opening it on the schedule opens it on the dispatch board too", () => {
  assert.equal(panelFoldKey("legend", "maps"), "waterflex.map.fold.legend");
  assert.notEqual(panelFoldKey("legend", "maps"), panelFoldKey("legend", "map"));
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
