import assert from "node:assert/strict";
import test from "node:test";
import { csvText, dueText, historyFilter, historyQuery, nothingToShow, pastDueCents } from "./customerDataCore";
import { readCsv } from "./waterflexImportCore";

test("never imported and has none are told apart", () => {
  assert.equal(nothingToShow("invoices", false), "Invoices have not been imported for this dealership yet.");
  assert.equal(nothingToShow("invoices", true), "Invoices: this customer has none.");
});

test("a due day is counted across months and a clock change", () => {
  assert.deepEqual(dueText("2026-12-21", "2026-12-21"), { text: "today", late: false });
  assert.deepEqual(dueText("2027-01-01", "2026-12-31"), { text: "in 1 day", late: false });
  assert.deepEqual(dueText("2026-03-07", "2026-03-10"), { text: "3 days overdue", late: true });
});

test("a filter is read from the address and written back; what is not a date is left out", () => {
  const read = (values: Record<string, string>) => historyFilter(name => values[name]);
  assert.deepEqual(read({ from: "2026-02-30", to: "2026-02-28", statement: "x", description: " " }), { statement: null, description: null, from: null, to: "2026-02-28" });
  assert.equal(historyQuery(read({ from: "2026-02-01", description: "Water & Salt" })), "?description=Water+%26+Salt&from=2026-02-01");
  assert.equal(historyQuery(read({})), "");
});

test("an export opens as it was written, and none of its text can run as a formula", () => {
  const text = csvText([["Description", "Total", "Note"], ["Water, \"5 Gallon\"", "-6.97", null], ["=HYPERLINK(\"x\")", "+1", "@SUM(A1)"]]);
  assert.deepEqual(readCsv(text).rows.map(row => row.values), [["Water, \"5 Gallon\"", "-6.97", ""], ["'=HYPERLINK(\"x\")", "'+1", "'@SUM(A1)"]]);
});

test("what is past due is the sum of the aged parts, and unknown when one of them is", () => {
  assert.equal(pastDueCents([9483, 0, 100, 0, 0]), 9583);
  assert.equal(pastDueCents([0, 0, 0, 0, 0]), 0);
  assert.equal(pastDueCents([9483, null, 0, 0, 0]), null);
  assert.equal(pastDueCents([]), null);
});
