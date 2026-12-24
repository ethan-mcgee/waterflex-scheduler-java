import { test } from "node:test";
import assert from "node:assert/strict";
import type { LunchRule } from "./lunchBreak";
import { changedLunch, countedLunch, lunchDraftOf, lunchInEffect, lunchProblem, lunchRuleOf, lunchWasText } from "./lunchDraftCore";
import { formatTime12, parseTimeText } from "./timeText";

const RULE: LunchRule = { enabled: true, order: "LUNCH_THEN_DRIVE", durationMinutes: 30, earliestStartMinute: 660, latestEndMinute: 810 };
const saved = lunchDraftOf(RULE);

test("a rule and what is shown of it are the same rule", () => {
  assert.deepEqual(saved, { enabled: true, order: "LUNCH_THEN_DRIVE", durationMinutes: "30", earliestStart: "11:00 AM", latestEnd: "1:30 PM" });
  assert.deepEqual(lunchRuleOf(saved, saved), RULE);
  const late: LunchRule = { ...RULE, earliestStartMinute: 1380, latestEndMinute: 1440 };
  assert.equal(lunchDraftOf(late).latestEnd, "12:00 AM");
  assert.deepEqual(lunchRuleOf(lunchDraftOf(late), saved), late, "Midnight ends the day");
  assert.equal(lunchRuleOf({ ...saved, earliestStart: "12:00 AM" }, saved)?.earliestStartMinute, 0, "and starts it");
});

test("only a different value is a change, however it is written", () => {
  assert.deepEqual(changedLunch({ ...saved, earliestStart: "11am", latestEnd: "13:30", durationMinutes: " 30 " }, saved), []);
  assert.deepEqual(countedLunch({ ...saved, earliestStart: "11am" }), countedLunch(saved));
  assert.deepEqual(changedLunch({ ...saved, earliestStart: "10:30 AM", order: "DRIVE_THEN_LUNCH" }, saved), ["earliestStart", "order"]);
  assert.deepEqual(changedLunch({ ...saved, latestEnd: "soon" }, saved), ["latestEnd"]);
  assert.equal(lunchWasText("durationMinutes", saved), "Was 30 min");
  assert.equal(lunchWasText("earliestStart", saved), "Was 11:00 AM");
  assert.equal(lunchWasText("order", saved), "Was Lunch, Then Drive");
});

test("turning lunch off changes that alone, whatever was typed before", () => {
  const off = { ...saved, enabled: false, durationMinutes: "abc", latestEnd: "" };
  assert.deepEqual(lunchInEffect(off, saved), { ...saved, enabled: false });
  assert.deepEqual(changedLunch(off, saved), ["enabled"]);
  assert.equal(lunchProblem(off), null);
  assert.deepEqual(countedLunch(off), countedLunch({ ...saved, enabled: false }), "What was typed no longer counts");
  assert.deepEqual(lunchRuleOf(off, saved), { ...RULE, enabled: false });
});

test("what is wrong is said, and nothing is made up for it", () => {
  const wrong = (change: Partial<typeof saved>) => { const draft = { ...saved, ...change }; assert.equal(lunchRuleOf(draft, saved), null, JSON.stringify(change)); return lunchProblem(draft); };
  for (const durationMinutes of ["", "14", "181", "30.5", "half an hour"]) assert.deepEqual(wrong({ durationMinutes }), { key: "durationMinutes", text: "Lunch Length must be 15 to 180." });
  assert.deepEqual(wrong({ earliestStart: "" }), { key: "earliestStart", text: "Enter times like 11:00 AM." });
  assert.deepEqual(wrong({ latestEnd: "25:00" }), { key: "latestEnd", text: "Enter times like 11:00 AM." });
  assert.deepEqual(wrong({ latestEnd: "11:20 AM" }), { key: "latestEnd", text: "The lunch window must be at least as long as lunch." });
  assert.equal(lunchProblem({ ...saved, latestEnd: "11:30 AM" }), null, "A window exactly as long as lunch holds it");
});

test("times are read as people write them and written one way", () => {
  for (const [text, minute] of [["8:30 AM", 510], ["8am", 480], ["12 pm", 720], ["12:00 AM", 0], ["17:00", 1020], ["24:00", 1440], ["1:30 p.m.", 810]] as const) assert.equal(parseTimeText(text), minute, text);
  for (const text of ["", "13 PM", "8:75 AM", "24:30", "noon", "0 AM"]) assert.equal(parseTimeText(text), null, text);
  assert.deepEqual([0, 720, 810, 1440].map(formatTime12), ["12:00 AM", "12:00 PM", "1:30 PM", "12:00 AM"]);
});
