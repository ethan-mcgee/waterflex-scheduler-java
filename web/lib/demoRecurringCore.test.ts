import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_CUSTOMERS } from "./demoCustomersCore";
import { planDemoRecurring } from "./demoRecurringCore";
import { MAX_INTERVAL } from "./recurringPlanCore";

const accounts = Array.from({ length: DEMO_CUSTOMERS }, (_, index) => ({ id: `demo-${1001 + index}` }));
const codes = new Set(["FILTER_SWAP", "SYSTEM_INSPECTION", "REPAIR_DIAGNOSTIC", "SOFTENER_INSTALL", "RO_FILTERS"]);
const input = { accounts, codes, technicians: ["t1", "t2"], today: "2026-12-21" };
const { templates, series } = planDemoRecurring(input);

test("the demo's recurring plans are the same each time, at most one for a customer", () => {
  assert.deepEqual(planDemoRecurring(input), { templates, series });
  assert.equal(new Set(series.map(item => item.accountId)).size, series.length);
  assert.ok(series.length > 20 && series.length < accounts.length, "some customers have none");
});

test("their next visits are overdue, soon and further ahead", () => {
  const due = series.map(item => item.startDate);
  assert.ok(due.some(date => date < "2026-12-21") && due.some(date => date >= "2026-12-21" && date <= "2026-12-28") && due.some(date => date > "2027-01-20"));
});

test("the templates can be stored, and one is not used by anyone", () => {
  for (const item of templates) assert.ok(item.intervalCount <= MAX_INTERVAL[item.intervalUnit] && item.reasonCodes.every(code => codes.has(code)));
  assert.deepEqual(templates.filter(item => !series.some(row => row.template.id === item.id)).map(item => item.name), ["Salt Level Check"]);
});

test("a client without a template's reason codes gets neither the template nor its plans", () => {
  const some = planDemoRecurring({ ...input, codes: new Set(["FILTER_SWAP"]) });
  assert.deepEqual(some.templates.map(item => item.name), ["Filter Replacement"]);
  assert.ok(some.series.length > 0 && some.series.every(item => item.template.name === "Filter Replacement"));
  assert.deepEqual(planDemoRecurring({ ...input, codes: new Set() }), { templates: [], series: [] });
  assert.ok(planDemoRecurring({ ...input, technicians: [] }).series.every(item => item.preferredTechnicianId === null));
});
