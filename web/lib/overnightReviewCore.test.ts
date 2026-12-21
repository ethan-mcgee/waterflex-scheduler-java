import { test } from "node:test";
import assert from "node:assert/strict";
import { changedAfter, columnFolded, columnRunId, firstReviewDate, foldsByItself, nextToReview, reviewDay, reviewPosition, reviewStamp, toReview, toReviewLabel, weekGroups,
  type OvernightReview, type ReviewDay, type StoredDay } from "./overnightReviewCore";
import type { ActiveRun } from "./overnightCore";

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
    ["This Week", ["2026-12-18", "2026-12-19"]],
    ["Next Week", ["2026-12-21"]],
    ["Week of Dec 28", ["2026-12-28", "2026-12-29"]],
  ]);
  // A Sunday belongs to the week that began the Monday before.
  assert.deepEqual(weekGroups([day("2026-12-20")], "2026-12-14").map(group => group.label), ["This Week"]);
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

test("today is listed until its 6 a.m. cutoff in the metro, then the list starts tomorrow", () => {
  // 11:59 UTC is 5:59 a.m. in Chicago (CST, UTC-6) and 3:59 a.m. in Los Angeles.
  assert.equal(firstReviewDate(new Date("2026-12-21T11:59:00Z"), "America/Chicago"), "2026-12-21");
  assert.equal(firstReviewDate(new Date("2026-12-21T12:00:00Z"), "America/Chicago"), "2026-12-22");
  assert.equal(firstReviewDate(new Date("2026-12-21T12:00:00Z"), "America/Los_Angeles"), "2026-12-21");
  assert.equal(firstReviewDate(new Date("2026-12-21T14:00:00Z"), "America/Los_Angeles"), "2026-12-22");
  // Late in the evening the metro's today is still the local date, not UTC's.
  assert.equal(firstReviewDate(new Date("2026-12-22T05:30:00Z"), "America/Chicago"), "2026-12-22");
});

const review = (days: ReviewDay[], runId = "run-1"): OvernightReview => ({ runId, status: "FINISHED", startedAt: "2026-12-21T08:00:00Z", finishedAt: "2026-12-21T08:10:00Z", days });
const running: ActiveRun = { runId: "run-2", status: "RUNNING", startedAt: "2026-12-21T08:00:00Z", workerSilent: false };

test("the column stays open while a plan waits or a run is under way, and folds by itself once every plan is decided", () => {
  assert.equal(foldsByItself(review([day("2026-12-22"), day("2026-12-23", "APPROVED")]), null), false);
  assert.equal(foldsByItself(review([day("2026-12-22", "APPROVED"), day("2026-12-23", "DENIED"), day("2026-12-24", "NO_BETTER_PLAN")]), null), true);
  // Days that cannot be approved or denied do not hold it open.
  assert.equal(foldsByItself(review([day("2026-12-22", "OUT_OF_DATE"), day("2026-12-23", "FAILED"), day("2026-12-24", "SKIPPED")]), null), true);
  assert.equal(foldsByItself(review([day("2026-12-22", "APPROVED")]), running), false, "A run under way can be cancelled from the column");
  assert.equal(foldsByItself(null, running), false);
});

test("a dispatcher's fold choice holds for its run only", () => {
  const decided = review([day("2026-12-22", "APPROVED")]);
  const waiting = review([day("2026-12-22")]);
  assert.equal(columnFolded(decided, null, null), true);
  assert.equal(columnFolded(decided, null, { folded: false, runId: "run-1" }), false, "Opened by hand after every plan was decided");
  assert.equal(columnFolded(waiting, null, { folded: true, runId: "run-1" }), true, "Folded by hand while plans wait");
  // The next night's run opens the column again whatever was chosen before.
  assert.equal(columnFolded(review([day("2026-12-23")], "run-3"), null, { folded: true, runId: "run-1" }), false);
  assert.equal(columnRunId(waiting, running), "run-1", "The listed run owns the choice");
  assert.equal(columnRunId(null, running), "run-2");
  assert.equal(columnRunId(null, null), null);
});

test("the count beside the Optimize link reads as one plan or several, and has no wording for none", () => {
  assert.equal(toReviewLabel(1), "1 overnight plan to review");
  assert.equal(toReviewLabel(3), "3 overnight plans to review");
  assert.throws(() => toReviewLabel(0), /Not a count of plans to review/);
  assert.throws(() => toReviewLabel(1.5), /Not a count of plans to review/);
});

test("the overnight stamp moves with everything the frame and the column show, and with nothing else", () => {
  const day = (serviceDate: string, status: ReviewDay["status"], proposalId: string | null = `plan-${serviceDate}`): ReviewDay =>
    ({ serviceDate, status, proposalId, changeCount: 1, message: null });
  const review = (days: ReviewDay[], status: OvernightReview["status"] = "FINISHED"): OvernightReview =>
    ({ runId: "run-1", status, startedAt: "2026-12-21T08:00:00.000Z", finishedAt: null, days });
  const running: ActiveRun = { runId: "run-2", status: "RUNNING", startedAt: "2026-12-21T09:00:00.000Z", workerSilent: false };
  const base = reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "WAITING"), day("2026-12-23", "NO_BETTER_PLAN")]) }], null);

  // The same plans read again, or listed in another metro order, give the same stamp.
  assert.equal(reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "WAITING"), day("2026-12-23", "NO_BETTER_PLAN")]) }], null), base);
  assert.equal(reviewStamp([{ metroId: "paso", review: null }, { metroId: "omaha", review: review([day("2026-12-22", "WAITING"), day("2026-12-23", "NO_BETTER_PLAN")]) }], null),
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "WAITING"), day("2026-12-23", "NO_BETTER_PLAN")]) }, { metroId: "paso", review: null }], null));

  const changed = [
    // A day is added, as a running run makes it.
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "WAITING"), day("2026-12-23", "NO_BETTER_PLAN"), day("2026-12-24", "WAITING")]) }], null),
    // A plan is decided, or goes out of date.
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "DENIED"), day("2026-12-23", "NO_BETTER_PLAN")]) }], null),
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "OUT_OF_DATE"), day("2026-12-23", "NO_BETTER_PLAN")]) }], null),
    // A newer plan replaces a day's.
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "WAITING", "plan-newer"), day("2026-12-23", "NO_BETTER_PLAN")]) }], null),
    // The first day passes its cutoff and leaves the list.
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-23", "NO_BETTER_PLAN")]) }], null),
    // The listed run is cancelled.
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "WAITING"), day("2026-12-23", "NO_BETTER_PLAN")], "CANCELLED") }], null),
    // A run starts, and its worker goes silent.
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "WAITING"), day("2026-12-23", "NO_BETTER_PLAN")]) }], running),
    reviewStamp([{ metroId: "omaha", review: review([day("2026-12-22", "WAITING"), day("2026-12-23", "NO_BETTER_PLAN")]) }], { ...running, workerSilent: true }),
  ];
  for (const [index, stamp] of changed.entries()) assert.notEqual(stamp, base, `change ${index}`);
  assert.equal(new Set(changed).size, changed.length);
});
