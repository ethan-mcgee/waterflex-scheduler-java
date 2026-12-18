import { test } from "node:test";
import assert from "node:assert/strict";
import { DISPATCH_PLAN_COOKIE, forgottenCookie, planToOpen, rememberedPlan, rememberedPlanView, sessionCookie } from "./dispatchMemoryCore";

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
  assert.deepEqual(planToOpen([overnight, mine], "mine"), { proposal: mine, left: true });
  assert.deepEqual(planToOpen([overnight, mine], null), { proposal: overnight, left: false });
  assert.deepEqual(planToOpen([mine], null), null);
});

test("a plan that was committed, refused or found nothing better is not opened again", () => {
  assert.equal(planToOpen([proposal("mine", { state: "COMMITTED" })], "mine"), null);
  assert.equal(planToOpen([proposal("mine", { state: "REFUSED" })], "mine"), null);
  assert.equal(planToOpen([proposal("mine", { decision: "NO_IMPROVEMENT" })], "mine"), null);
  assert.equal(planToOpen([proposal("other")], "mine"), null);
});

test("a denied overnight plan is not opened again, whether it was left on the board or not", () => {
  const denied = proposal("night", { state: "DENIED", overnightRunId: "run" });
  assert.equal(planToOpen([denied], "night"), null);
  assert.equal(planToOpen([denied], null), null);
  // An older overnight plan still waiting for a dispatcher opens instead.
  const waiting = proposal("older", { overnightRunId: "run" });
  assert.deepEqual(planToOpen([denied, waiting], "night"), { proposal: waiting, left: false });
});
