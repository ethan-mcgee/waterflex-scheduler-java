import { test } from "node:test";
import assert from "node:assert/strict";
import { allotTime, codeMinutes, plannedMinutes, reasonCodesLabel, shownMinutes, suggestedMinutes } from "./reasonCodesCore";

test("the suggestion sums each code's minutes and buffer and rounds once; one code suggests what one service did", () => {
  assert.equal(suggestedMinutes([{ estDurationMin: 60, bufferPct: 0.15 }]), 69);
  assert.equal(suggestedMinutes([{ estDurationMin: 45, bufferPct: 0.1 }, { estDurationMin: 30, bufferPct: 0.1 }]), 83);
  // 0.5 + 0.5 rounds once to 1 minute more, not twice.
  assert.equal(suggestedMinutes([{ estDurationMin: 5, bufferPct: 0.1 }, { estDurationMin: 5, bufferPct: 0.1 }]), 11);
});

test("no codes, or a code without usable minutes, gives no suggestion rather than zero", () => {
  assert.equal(suggestedMinutes([]), null);
  assert.equal(suggestedMinutes([{ estDurationMin: 0, bufferPct: 0.15 }]), null);
  assert.equal(suggestedMinutes([{ estDurationMin: 30, bufferPct: Number.NaN }]), null);
  assert.equal(suggestedMinutes([{ estDurationMin: 30, bufferPct: -0.2 }]), null);
  assert.equal(suggestedMinutes([{ estDurationMin: 30.5, bufferPct: 0 }]), null);
});

const SALTY = [{ estDurationMin: 60, bufferPct: 0.15 }];

test("staff read the codes' own minutes, and the buffer is only in what is planned", () => {
  assert.equal(codeMinutes(SALTY), 60);
  assert.equal(codeMinutes([{ estDurationMin: 45, bufferPct: 0.1 }, { estDurationMin: 30, bufferPct: 0.5 }]), 75);
  assert.equal(codeMinutes([]), null);
  assert.equal(codeMinutes([{ estDurationMin: 0, bufferPct: 0.15 }]), null);
  assert.deepEqual(allotTime(SALTY, undefined), { durationMin: 69, allottedMin: 60, suggestedMin: 69, overridden: false });
});

test("a dispatcher's own minutes get the codes' buffer too, and are marked overridden only when they differ", () => {
  // 103.5, rounded half up: binary arithmetic alone would say 103.
  assert.deepEqual(allotTime(SALTY, 90), { durationMin: 104, allottedMin: 90, suggestedMin: 69, overridden: true });
  assert.deepEqual(allotTime(SALTY, 60), { durationMin: 69, allottedMin: 60, suggestedMin: 69, overridden: false });
  assert.deepEqual(allotTime([{ estDurationMin: 60, bufferPct: 0 }], 90), { durationMin: 90, allottedMin: 90, suggestedMin: 60, overridden: true });
  // Codes with different buffers share one, weighted by their minutes: 60 and 30 minutes at 10% and 40% are 20% together.
  assert.equal(plannedMinutes([{ estDurationMin: 60, bufferPct: 0.1 }, { estDurationMin: 30, bufferPct: 0.4 }], 45), 54);
  assert.equal(plannedMinutes([], 45), null);
});

test("missing minutes, a time out of range and one over a day with its buffer are refused", () => {
  assert.deepEqual(allotTime([], 60), { refusal: { status: 503, error: "The reason codes' minutes are unavailable." } });
  for (const typed of [0, 721, 30.5]) assert.equal("refusal" in allotTime(SALTY, typed), true, String(typed));
  const long = [{ estDurationMin: 700, bufferPct: 0.15 }], refused = allotTime(long, undefined);
  // The minutes it names are the ones staff know, not the ones with the buffer.
  assert.ok("refusal" in refused && refused.refusal.status === 422 && refused.refusal.error.includes("700 minutes"));
  const typed = allotTime(SALTY, 700);
  assert.ok("refusal" in typed && typed.refusal.status === 422 && !/buffer|805/.test(typed.refusal.error));
  // The dispatcher can still allot a time the scheduler can plan.
  assert.deepEqual(allotTime(long, 480), { durationMin: 552, allottedMin: 480, suggestedMin: 805, overridden: true });
});

test("a work order from before its time allotted was kept shows the time it was planned with", () => {
  assert.equal(shownMinutes({ allottedMin: 60, durationMin: 69 }), 60);
  assert.equal(shownMinutes({ allottedMin: null, durationMin: 69 }), 69);
});

test("a card names the first code and counts the rest", () => {
  assert.equal(reasonCodesLabel([]), null);
  assert.equal(reasonCodesLabel(["Leaking pipe at the tank"]), "Leaking pipe at the tank");
  assert.equal(reasonCodesLabel(["Leaking pipe at the tank", "Salt bridge", "Low pressure"]), "Leaking pipe at the tank +2 more");
});
