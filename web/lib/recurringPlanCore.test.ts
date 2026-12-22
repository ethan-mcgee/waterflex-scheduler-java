import assert from "node:assert/strict";
import test from "node:test";
import { afterVisit, NEVER, ownFields, planEnded, repeatText, visitPlan, type PlanEnd, type VisitDetails } from "./recurringPlanCore";
import type { Recurrence } from "./recurringDemandCore";

const template: VisitDetails = { workOrderType: "Maintenance", reasonCodes: ["FEC", "FCK"], durationMin: 30, customerRequest: "Replace the filters", callFirst: true, showBalance: false, intervalUnit: "MONTH", intervalCount: 6 };
const everySixMonths: Recurrence = { intervalUnit: "MONTH", intervalCount: 6, startDate: "2027-01-31", lastVisitDate: null };
const until = (endDate: string): PlanEnd => ({ ...NEVER, endDate });
const after = (endAfterVisits: number, visitsDone: number): PlanEnd => ({ ...NEVER, endAfterVisits, visitsDone });

test("how often a plan repeats reads as people say it", () => {
  assert.equal(repeatText("MONTH", 6), "Every 6 months");
  assert.equal(repeatText("MONTH", 1), "Every month");
  assert.equal(repeatText("WEEK", 1), "Every week");
  assert.equal(repeatText("WEEK", 2), "Every 2 weeks");
});

test("a series has as its own only the fields that differ from its template", () => {
  assert.deepEqual(ownFields(template, { ...template }), []);
  assert.deepEqual(ownFields(template, { ...template, reasonCodes: ["FCK", "FEC"] }), ["reasonCodes"], "the order counts: the first code names the series");
  assert.deepEqual(ownFields(template, { ...template, durationMin: null, callFirst: false }), ["durationMin", "callFirst"]);
  assert.deepEqual(ownFields(template, { ...template, intervalUnit: "WEEK" }), ["interval"], "half of an interval is a different interval");
  assert.deepEqual(ownFields(template, { ...template, customerRequest: null, workOrderType: null }), ["workOrderType", "customerRequest"]);
});

test("a plan without an end goes on, and only its first visits are listed", () => {
  assert.deepEqual(visitPlan(everySixMonths, NEVER, 3), { dates: ["2027-01-31", "2027-07-31", "2028-01-31"], more: true });
});

test("a plan ends on its last date, which can itself have a visit", () => {
  assert.equal(planEnded("2027-07-31", until("2027-07-31")), false);
  assert.equal(planEnded("2027-08-01", until("2027-07-31")), true);
  assert.deepEqual(visitPlan(everySixMonths, until("2027-07-31"), 4), { dates: ["2027-01-31", "2027-07-31"], more: false });
});

test("a plan ends after its number of visits, counting those already done", () => {
  assert.deepEqual(visitPlan(everySixMonths, after(3, 1), 4), { dates: ["2027-01-31", "2027-07-31"], more: false });
  assert.deepEqual(visitPlan(everySixMonths, after(4, 0), 4).more, false, "exactly as many as are listed is not more");
  assert.equal(planEnded("2027-01-31", after(3, 3)), true);
  assert.deepEqual(visitPlan(everySixMonths, after(3, 3), 4), { dates: [], more: false });
  assert.deepEqual(afterVisit(after(3, 1)), after(3, 2));
  assert.deepEqual(afterVisit(NEVER), NEVER);
});

test("an end after a number of visits that does not count them is an error, not zero visits", () => {
  assert.throws(() => planEnded("2027-01-31", { ...NEVER, endAfterVisits: 3 }), /must count them/);
});

test("a visit already done moves the plan from its own day", () => {
  assert.deepEqual(visitPlan({ ...everySixMonths, lastVisitDate: "2027-02-10" }, NEVER, 2).dates, ["2027-08-10", "2028-02-10"]);
});
