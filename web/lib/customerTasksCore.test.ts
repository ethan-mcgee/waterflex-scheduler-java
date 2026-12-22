import { test } from "node:test";
import assert from "node:assert/strict";
import { draftRepeat, nextTaskDue, repeatText, taskProblem, type TaskDraft } from "./customerTasksCore";

test("a repeating task comes due one interval after it was due, a month end kept inside the month", () => {
  assert.equal(nextTaskDue("2026-12-21", { unit: "WEEK", count: 2 }), "2027-01-04");
  assert.equal(nextTaskDue("2026-12-21", { unit: "MONTH", count: 1 }), "2027-01-21");
  assert.equal(nextTaskDue("2027-01-31", { unit: "MONTH", count: 1 }), "2027-02-28");
});

test("a repeat reads as a person would say it", () => {
  assert.equal(repeatText({ unit: "MONTH", count: 1 }), "Every month");
  assert.equal(repeatText({ unit: "WEEK", count: 6 }), "Every 6 weeks");
});

const draft: TaskDraft = { type: "Reminder", assignee: "", dueDate: "2026-12-28", subject: "Call back", description: "", repeats: false, count: "1", unit: "MONTH" };

test("a task needs a type, a due date and a subject, and nothing else", () => {
  assert.equal(taskProblem(draft), null);
  assert.match(taskProblem({ ...draft, type: "" }) ?? "", /type/);
  assert.match(taskProblem({ ...draft, dueDate: "" }) ?? "", /due date/);
  assert.match(taskProblem({ ...draft, subject: "  " }) ?? "", /subject/);
});

test("a repeat is checked only when asked for, and never guessed from a bad count", () => {
  assert.equal(draftRepeat({ ...draft, count: "" }), null);
  assert.deepEqual(draftRepeat({ ...draft, repeats: true, count: " 3 " }), { unit: "MONTH", count: 3 });
  for (const count of ["", "0", "25", "1.5", "-1", "two"]) assert.equal(draftRepeat({ ...draft, repeats: true, count }), "invalid", count);
  assert.deepEqual(draftRepeat({ ...draft, repeats: true, unit: "WEEK", count: "52" }), { unit: "WEEK", count: 52 });
  assert.match(taskProblem({ ...draft, repeats: true, unit: "WEEK", count: "53" }) ?? "", /1 to 52 weeks/);
});
