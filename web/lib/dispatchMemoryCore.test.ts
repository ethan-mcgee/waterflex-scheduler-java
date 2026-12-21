import { test } from "node:test";
import assert from "node:assert/strict";
import { DISPATCH_DAYS_COOKIE, DISPATCH_PLAN_COOKIE, daysChoiceCookie, forgottenCookie, planToOpen, rememberedDaysChoice, rememberedPlan, rememberedPlanView,
  sessionCookie } from "./dispatchMemoryCore";

const proposal = (proposalId: string, overrides: Partial<{ decision: string; state: string; overnightRunId: string | null }> = {}) =>
  ({ proposalId, decision: "IMPROVED", state: "OPEN", overnightRunId: null, ...overrides });

test("a remembered map view and plan are used only when they are well formed", () => {
  assert.equal(rememberedPlanView("compare"), "compare");
  assert.equal(rememberedPlanView("proposal"), "proposal");
  assert.equal(rememberedPlanView("optimized"), null);
  assert.equal(rememberedPlanView(undefined), null);
  assert.equal(rememberedPlan("4f1c2a9e-0b1d-4c55-9f00-1234567890ab"), "4f1c2a9e-0b1d-4c55-9f00-1234567890ab");
  assert.equal(rememberedPlan("a;b"), null);
  assert.equal(rememberedPlan(""), null);
  assert.equal(rememberedPlan(undefined), null);
});

test("cookies are kept for the session and forgotten at once", () => {
  assert.equal(sessionCookie(DISPATCH_PLAN_COOKIE, "abc-1"), `${DISPATCH_PLAN_COOKIE}=abc-1; Path=/; SameSite=Lax`);
  assert.throws(() => sessionCookie(DISPATCH_PLAN_COOKIE, "a; Max-Age=99999"));
  assert.match(forgottenCookie(DISPATCH_PLAN_COOKIE), /Max-Age=0/);
});

test("the plan left on the board opens again while it can be committed, ahead of an overnight one", () => {
  const overnight = proposal("night", { overnightRunId: "run-1" });
  const mine = proposal("mine");
  assert.deepEqual(planToOpen([overnight, mine], "mine", false), { proposal: mine, left: true });
  assert.deepEqual(planToOpen([overnight, mine], null, false), { proposal: overnight, left: false });
  assert.deepEqual(planToOpen([mine], null, false), null);
});

test("a plan that was committed, refused or found nothing better is not opened again", () => {
  assert.equal(planToOpen([proposal("mine", { state: "COMMITTED" })], "mine", false), null);
  assert.equal(planToOpen([proposal("mine", { state: "REFUSED" })], "mine", false), null);
  assert.equal(planToOpen([proposal("mine", { decision: "NO_IMPROVEMENT" })], "mine", false), null);
  assert.equal(planToOpen([proposal("other")], "mine", false), null);
});

test("a denied overnight plan is not opened again, whether it was left on the board or not", () => {
  const denied = proposal("night", { state: "DENIED", overnightRunId: "run" });
  assert.equal(planToOpen([denied], "night", false), null);
  assert.equal(planToOpen([denied], null, false), null);
  // An older overnight plan still waiting for a dispatcher opens instead.
  const waiting = proposal("older", { overnightRunId: "run" });
  assert.deepEqual(planToOpen([denied, waiting], "night", false), { proposal: waiting, left: false });
});

test("a plan made before a plan for the same day was committed is superseded and never opened", () => {
  // The day as it was on 2026-12-18: the newest run's plan was approved, an older run's plan still read as open.
  const approved = proposal("approved", { state: "COMMITTED", overnightRunId: "run-new" });
  const older = proposal("older", { overnightRunId: "run-old" });
  assert.equal(planToOpen([approved, older], null, false), null, "An older run's plan is stale once a newer plan was applied");
  // A committed manual optimization supersedes the overnight plans before it, and a plan left on the board before it.
  const manual = proposal("manual", { state: "COMMITTED" });
  const left = proposal("left");
  assert.equal(planToOpen([manual, older, left], "left", false), null);
  // A plan made after the commit, against the schedule it wrote, still opens.
  const newer = proposal("newer", { overnightRunId: "run-later" });
  assert.deepEqual(planToOpen([newer, approved, older], null, false), { proposal: newer, left: false });
  assert.deepEqual(planToOpen([left, manual, older], "left", false), { proposal: left, left: true });
});

test("on a day past its 6 a.m. cutoff no overnight plan opens by itself, but a plan left on the board still does", () => {
  const overnight = proposal("night", { overnightRunId: "run-1" });
  const mine = proposal("mine");
  assert.equal(planToOpen([overnight], null, true), null);
  assert.deepEqual(planToOpen([overnight, mine], "mine", true), { proposal: mine, left: true });
});

test("a fold choice is kept for its run, and forgotten when it matches what the column does by itself", () => {
  const run = "4f1c2a9e-0b1d-4c55-9f00-1234567890ab";
  assert.deepEqual(rememberedDaysChoice(`folded-${run}`), { folded: true, runId: run });
  assert.deepEqual(rememberedDaysChoice(`open-${run}`), { folded: false, runId: run });
  // The cookie of the old rule, kept before choices named their run, and anything malformed read as no choice.
  for (const raw of ["folded", "open-", "closed-run", "folded-a;b", "", undefined]) assert.equal(rememberedDaysChoice(raw), null, String(raw));
  assert.equal(daysChoiceCookie({ folded: true, runId: run }, false), `${DISPATCH_DAYS_COOKIE}=folded-${run}; Path=/; SameSite=Lax`);
  assert.equal(daysChoiceCookie({ folded: false, runId: run }, true), `${DISPATCH_DAYS_COOKIE}=open-${run}; Path=/; SameSite=Lax`);
  assert.equal(daysChoiceCookie({ folded: true, runId: run }, true), forgottenCookie(DISPATCH_DAYS_COOKIE));
  assert.equal(daysChoiceCookie({ folded: false, runId: run }, false), forgottenCookie(DISPATCH_DAYS_COOKIE));
  // What the cookie keeps reads back as the same choice.
  const kept = daysChoiceCookie({ folded: true, runId: run }, false).split(";")[0]?.split("=")[1];
  assert.deepEqual(rememberedDaysChoice(kept), { folded: true, runId: run });
});
