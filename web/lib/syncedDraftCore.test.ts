import test from "node:test";
import assert from "node:assert/strict";
import { sameDraft, syncDraft } from "./syncedDraftCore";

const opened = { name: "North", minutes: "30" };

test("a form whose data did not change stays as it is, edited or not", () => {
  assert.equal(syncDraft(opened, opened, { ...opened }), "same");
  assert.equal(syncDraft(opened, { ...opened, name: "Typed" }, { ...opened }), "same");
});

test("an untouched form takes the values changed elsewhere", () => {
  assert.equal(syncDraft(opened, { ...opened }, { name: "Renamed", minutes: "30" }), "follow");
});

test("an edited form keeps the draft when the values changed elsewhere", () => {
  assert.equal(syncDraft(opened, { name: "Typed", minutes: "30" }, { name: "Renamed", minutes: "30" }), "conflict");
  // Another field changed elsewhere still conflicts: the draft was opened from values that are no longer current.
  assert.equal(syncDraft(opened, { name: "Typed", minutes: "30" }, { name: "North", minutes: "45" }), "conflict");
});

test("a draft that already equals the new values follows them without a notice", () => {
  // The user's own save coming back after the page reloads.
  assert.equal(syncDraft(opened, { name: "Saved", minutes: "30" }, { name: "Saved", minutes: "30" }), "follow");
});

test("a record removed elsewhere closes its editor, edited or not", () => {
  assert.equal(syncDraft(opened, opened, null), "removed");
  assert.equal(syncDraft(opened, { ...opened, name: "Typed" }, null), "removed");
});

test("drafts compare by value", () => {
  assert.ok(sameDraft({ a: "1", b: ["x"] }, { a: "1", b: ["x"] }));
  assert.ok(!sameDraft({ a: "1" }, { a: "2" }));
});
