import assert from "node:assert/strict";
import test from "node:test";
import { NEW_VISIT, readVisit, suggestedTime, visitDraftOf, type VisitDraft } from "./visitDraftCore";
import type { VisitDetails } from "./recurringPlanCore";

const details: VisitDetails = { workOrderType: "Maintenance", reasonCodes: ["FEC", "FCK"], durationMin: 45, customerRequest: "Replace the filters", callFirst: true, showBalance: false, intervalUnit: "MONTH", intervalCount: 6 };
const draft = visitDraftOf(details);
const read = (changed: Partial<VisitDraft>, suggested: number | null = 60) => readVisit({ ...draft, ...changed }, suggested);

test("a visit read back from its draft is the same visit", () => {
  assert.deepEqual(read({}), { visit: details });
  assert.deepEqual(readVisit(visitDraftOf({ ...details, durationMin: null, customerRequest: null }), 60), { visit: { ...details, durationMin: null, customerRequest: null } });
});

test("blank text is sent as nothing, and places without a code are left out", () => {
  assert.deepEqual(read({ customerRequest: "  ", reasonCodes: ["FEC", ""] }), { visit: { ...details, customerRequest: null, reasonCodes: ["FEC"] } });
});

test("a draft says the first thing it still needs", () => {
  assert.deepEqual(readVisit(NEW_VISIT, null), { problem: "Give the work order type." });
  assert.deepEqual(read({ reasonCodes: ["", ""] }), { problem: "Choose a reason code." });
  assert.deepEqual(read({ interval: "" }), { problem: "Choose how often it repeats." });
  for (const allotted of ["", "0", "721", "45.5", "an hour"]) assert.match("problem" in read({ allotted }) ? JSON.stringify(read({ allotted })) : "accepted", /whole number of minutes from 1 to 720/, allotted);
});

test("codes without a usable time need one typed, never a time made up", () => {
  assert.match(JSON.stringify(read({ allotted: null }, null)), /no usable time/);
  assert.match(JSON.stringify(read({ allotted: null }, 800)), /no usable time/, "more than a day can hold");
  assert.deepEqual(read({ allotted: "90" }, null), { visit: { ...details, durationMin: 90 } });
});

test("the suggested time is the chosen codes', and nothing before one is chosen", () => {
  const codes = [{ code: "FEC", estDurationMin: 30, bufferPct: 0 }, { code: "FCK", estDurationMin: 15, bufferPct: 0 }];
  assert.equal(suggestedTime({ reasonCodes: ["FEC", "FCK"] }, codes), 45);
  assert.equal(suggestedTime({ reasonCodes: [""] }, codes), null);
  assert.equal(suggestedTime({ reasonCodes: ["GONE"] }, codes), null);
  // Their buffer is never shown, but a visit no day can hold with it has no time to suggest.
  assert.equal(suggestedTime({ reasonCodes: ["S06"] }, [{ code: "S06", estDurationMin: 60, bufferPct: 0.15 }]), 60);
  assert.equal(suggestedTime({ reasonCodes: ["LONG"] }, [{ code: "LONG", estDurationMin: 700, bufferPct: 0.15 }]), null);
});
