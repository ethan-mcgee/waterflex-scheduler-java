import { test } from "node:test";
import assert from "node:assert/strict";
import { changedAfter, nextToReview, reviewDay, reviewPosition, toReview, weekGroups, type ReviewDay, type StoredDay } from "./overnightReviewCore";

type Plan = NonNullable<StoredDay["proposal"]>;
const plan = (overrides: Partial<Plan> = {}): Plan =>
  ({ id: "plan-1", decision: "IMPROVED", applied: false, refusal: null, denied: false, changeCount: 3, changedSince: false, ...overrides });
const proposed = (overrides: Partial<Plan> = {}): StoredDay => ({ serviceDate: "2026-12-21", outcome: "PROPOSED", message: null, proposal: plan(overrides) });

test("an improved plan waits for a dispatcher until it is decided, and is out of date once its day changed", () => {
  assert.deepEqual(reviewDay(proposed()), { serviceDate: "2026-12-21", status: "WAITING", proposalId: "plan-1", changeCount: 3, message: null });
  assert.equal(reviewDay(proposed({ changedSince: true })).status, "OUT_OF_DATE");
  assert.equal(reviewDay(proposed({ applied: true, changedSince: null })).status, "APPROVED");
  assert.equal(reviewDay(proposed({ denied: true, changedSince: null })).status, "DENIED");
  const refused = reviewDay(proposed({ refusal: "The schedule changed since this proposal was made. Preview the day again.", changedSince: null }));
  assert.equal(refused.status, "REFUSED");
  assert.equal(refused.message, "The schedule changed since this proposal was made. Preview the day again.");
});

test("a plan with nothing better to apply is never waiting, whatever happened to its day", () => {
  for (const decision of ["NO_IMPROVEMENT", "REJECTED_BY_POLICY"])
    assert.equal(reviewDay(proposed({ decision, changeCount: 0, changedSince: null })).status, "NO_BETTER_PLAN");
});

test("a day the run made no plan for says why, and a day that contradicts its plan is an error", () => {
  assert.deepEqual(reviewDay({ serviceDate: "2026-12-22", outcome: "SKIPPED", message: "The day is frozen after 6 a.m.", proposal: null }),
    { serviceDate: "2026-12-22", status: "SKIPPED", proposalId: null, changeCount: null, message: "The day is frozen after 6 a.m." });
  assert.equal(reviewDay({ serviceDate: "2026-12-22", outcome: "FAILED", message: "The scheduler is busy.", proposal: null }).status, "FAILED");
  assert.throws(() => reviewDay({ serviceDate: "2026-12-22", outcome: "PROPOSED", message: null, proposal: null }), /does not match/);
  assert.throws(() => reviewDay({ serviceDate: "2026-12-22", outcome: "SKIPPED", message: null, proposal: plan() }), /does not match/);
});

test("an open plan that was never checked for changes is an error, not waiting", () => {
  assert.throws(() => reviewDay(proposed({ changedSince: null })), /not checked/);
});

test("a day counts as changed only after the plan's millisecond, read from Postgres microseconds", () => {
  const createdAt = new Date("2026-12-18T08:14:00.500Z");
  assert.equal(changedAfter("2026-12-18T08:14:00.501000Z", createdAt), true);
  assert.equal(changedAfter("2026-12-18T08:14:00.500900Z", createdAt), false);
  assert.equal(changedAfter("2026-12-17T23:00:00.000000Z", createdAt), false);
  assert.throws(() => changedAfter("yesterday", createdAt), /Not a last modified time/);
});

const day = (serviceDate: string, status: ReviewDay["status"] = "WAITING"): ReviewDay =>
  ({ serviceDate, status, proposalId: `plan-${serviceDate}`, changeCount: 2, message: null });

test("days group into this week, next week, then weeks by their Monday, in date order", () => {
  // Friday 2026-12-18: its week runs from Monday the 14th.
  const groups = weekGroups([day("2026-12-29"), day("2026-12-21"), day("2026-12-18"), day("2026-12-19"), day("2026-12-28")], "2026-12-18");
  assert.deepEqual(groups.map(group => [group.label, group.days.map(item => item.serviceDate)]), [
    ["This week", ["2026-12-18", "2026-12-19"]],
    ["Next week", ["2026-12-21"]],
    ["Week of Dec 28", ["2026-12-28", "2026-12-29"]],
  ]);
  // A Sunday belongs to the week that began the Monday before.
  assert.deepEqual(weekGroups([day("2026-12-20")], "2026-12-14").map(group => group.label), ["This week"]);
  assert.deepEqual(weekGroups([day("2026-12-13")], "2026-12-14").map(group => group.label), ["Earlier"]);
  assert.deepEqual(weekGroups([], "2026-12-14"), []);
});

test("the next day to review comes after the current one, then round from the start, and only waiting days count", () => {
  const days = [day("2026-12-18"), day("2026-12-19", "APPROVED"), day("2026-12-21"), day("2026-12-22", "OUT_OF_DATE"), day("2026-12-23")];
  assert.deepEqual(toReview(days).map(item => item.serviceDate), ["2026-12-18", "2026-12-21", "2026-12-23"]);
  assert.equal(nextToReview(days, "2026-12-18")?.serviceDate, "2026-12-21");
  assert.equal(nextToReview(days, "2026-12-19")?.serviceDate, "2026-12-21");
  assert.equal(nextToReview(days, "2026-12-23")?.serviceDate, "2026-12-18");
  assert.equal(nextToReview([day("2026-12-18")], "2026-12-18"), null);
  assert.deepEqual(reviewPosition(days, "2026-12-21"), { index: 2, of: 3 });
  assert.equal(reviewPosition(days, "2026-12-19"), null);
});
