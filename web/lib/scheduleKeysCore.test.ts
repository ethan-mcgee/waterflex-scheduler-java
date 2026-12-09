import { test } from "node:test";
import assert from "node:assert/strict";
import { enterConfirms, focusKind, undoPressed, type FocusLike, type KeyPress } from "./scheduleKeysCore";

const press = (key: string, change: Partial<KeyPress> = {}): KeyPress => ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
  repeat: false, isComposing: false, defaultPrevented: false, ...change });

/** A stand-in element: its tag, attributes, and the selectors it sits inside. */
const element = (tagName: string, attributes: Record<string, string> = {}, inside: string[] = [], isContentEditable = false): FocusLike => ({
  tagName, isContentEditable,
  getAttribute: name => attributes[name] ?? null,
  closest: selector => selector.split(",").map(part => part.trim()).some(part => inside.includes(part)) ? {} : null,
});

test("text fields, list boxes and editable text keep their keys", () => {
  assert.equal(focusKind(element("INPUT")), "typing");
  assert.equal(focusKind(element("INPUT", { type: "search" })), "typing");
  assert.equal(focusKind(element("TEXTAREA")), "typing");
  assert.equal(focusKind(element("SELECT")), "typing");
  assert.equal(focusKind(element("DIV", {}, [], true)), "typing");
});

test("a picked place, a card and a start chip are places; other buttons, links and boxes are controls", () => {
  assert.equal(focusKind(element("BUTTON", {}, ["[data-place-window]"])), "place");
  assert.equal(focusKind(element("BUTTON", {}, ["[data-option]"])), "place");
  assert.equal(focusKind(element("SPAN", {}, ["[data-appointment-id]"])), "place");
  assert.equal(focusKind(element("INPUT", { type: "radio", name: "placement-start" })), "place");
  assert.equal(focusKind(element("INPUT", { type: "checkbox" })), "control");
  assert.equal(focusKind(element("INPUT", { type: "radio", name: "other" })), "control");
  assert.equal(focusKind(element("BUTTON")), "control");
  assert.equal(focusKind(element("A")), "control");
  assert.equal(focusKind(element("SPAN", {}, ["label"])), "control");
  assert.equal(focusKind(element("BODY")), "none");
  assert.equal(focusKind(null), "none");
});

test("Enter saves from the page or a picked place only, once, with no modifier", () => {
  assert.equal(enterConfirms(press("Enter"), "none"), true);
  assert.equal(enterConfirms(press("Enter"), "place"), true);
  assert.equal(enterConfirms(press("Enter"), "control"), false);
  assert.equal(enterConfirms(press("Enter"), "typing"), false);
  assert.equal(enterConfirms(press("Enter", { repeat: true }), "none"), false, "A held key does not save twice");
  assert.equal(enterConfirms(press("Enter", { isComposing: true }), "none"), false);
  assert.equal(enterConfirms(press("Enter", { defaultPrevented: true }), "none"), false);
  assert.equal(enterConfirms(press("Enter", { shiftKey: true }), "none"), false);
  assert.equal(enterConfirms(press("Enter", { metaKey: true }), "none"), false);
  assert.equal(enterConfirms(press(" "), "none"), false);
});

test("Ctrl+Z and Cmd+Z undo outside text fields; redo and held keys do not", () => {
  assert.equal(undoPressed(press("z", { ctrlKey: true }), "none"), true);
  assert.equal(undoPressed(press("z", { metaKey: true }), "control"), true);
  assert.equal(undoPressed(press("Z", { ctrlKey: true }), "place"), true, "Caps Lock still undoes");
  assert.equal(undoPressed(press("z", { ctrlKey: true }), "typing"), false, "A text field keeps its own undo");
  assert.equal(undoPressed(press("z", { ctrlKey: true, shiftKey: true }), "none"), false);
  assert.equal(undoPressed(press("z", { ctrlKey: true, altKey: true }), "none"), false);
  assert.equal(undoPressed(press("z", { ctrlKey: true, repeat: true }), "none"), false);
  assert.equal(undoPressed(press("z"), "none"), false);
  assert.equal(undoPressed(press("y", { ctrlKey: true }), "none"), false);
});
