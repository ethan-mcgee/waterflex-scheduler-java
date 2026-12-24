import assert from "node:assert/strict";
import { test } from "node:test";
import { changedOvernight, countedOvernight, overnightDraftOf, overnightInEffect, overnightInputOf, overnightProblem, RUN_TIME_PROBLEM, runExample, type OvernightDraft } from "./overnightDraftCore";

const CHICAGO = "America/Chicago", SAVED: OvernightDraft = { enabled: true, at: "2:00 AM" };

test("a client that never saved a run time has its run off, and a time to start from", () => {
  assert.deepEqual(overnightDraftOf(null), { enabled: false, at: "2:00 AM" });
  assert.deepEqual(overnightDraftOf({ enabled: false, time: null, version: null, savedAt: null }), { enabled: false, at: "2:00 AM" });
  assert.deepEqual(overnightDraftOf({ enabled: true, time: "23:30", version: 3, savedAt: null }), { enabled: true, at: "11:30 PM" });
});

test("the same time typed another way is no change", () => {
  for (const at of ["2am", "2:00", "02:00", " 2:00 am "]) {
    assert.deepEqual(changedOvernight({ enabled: true, at }, SAVED), [], at);
    assert.deepEqual(countedOvernight({ enabled: true, at }), countedOvernight(SAVED), at);
  }
  assert.deepEqual(changedOvernight({ enabled: true, at: "3:30 AM" }, SAVED), ["at"]);
  assert.deepEqual(changedOvernight({ enabled: true, at: "soon" }, SAVED), ["at"]);
});

test("turning the run off changes that alone, whatever was typed before", () => {
  const draft = { enabled: false, at: "25:00" };
  assert.deepEqual(changedOvernight(draft, SAVED), ["enabled"]);
  assert.deepEqual(overnightInEffect(draft, SAVED), { enabled: false, at: "2:00 AM" });
  assert.deepEqual(overnightInputOf(draft, SAVED), { enabled: false, time: "02:00" });
  assert.equal(overnightProblem(draft), null);
});

test("a time that is not one is said and never saved", () => {
  for (const at of ["", "25:00", "13:00 PM", "two"]) {
    assert.equal(overnightProblem({ enabled: true, at }), RUN_TIME_PROBLEM, at);
    assert.equal(overnightInputOf({ enabled: true, at }, SAVED), null, at);
  }
  assert.deepEqual(overnightInputOf({ enabled: true, at: "3:30pm" }, SAVED), { enabled: true, time: "15:30" });
  // Midnight is the start of the day the run is on, however it is written.
  for (const at of ["12:00 AM", "0:00", "24:00"]) assert.deepEqual(overnightInputOf({ enabled: true, at }, SAVED), { enabled: true, time: "00:00" }, at);
});

test("the example takes the ten weekdays after the next run", () => {
  // Wednesday, 6 PM in Chicago: 2 AM is tomorrow's, so the first day taken is Friday, alone in its week.
  const evening = new Date("2026-12-24T00:00:00Z");
  assert.deepEqual(runExample(SAVED, SAVED, evening, CHICAGO), { when: "Thu, Dec 24, 2:00 AM", days: [null, null, null, null, 25, 28, 29, 30, 31, 1, 4, 5, 6, 7], firstDay: "Fri, Dec 25" });
  // At 11 PM the same evening it is still today's, and Thursday comes first.
  const late = runExample({ enabled: true, at: "11:00 PM" }, SAVED, evening, CHICAGO);
  assert.equal(late.when, "Wed, Dec 23, 11:00 PM");
  assert.deepEqual(late.days.slice(0, 5), [null, null, null, 24, 25]);
  // A run on Friday or in the weekend starts with Monday, which has nothing before it.
  assert.deepEqual(runExample(SAVED, SAVED, new Date("2026-12-25T00:30:00Z"), CHICAGO).days, [28, 29, 30, 31, 1, 4, 5, 6, 7, 8]);
});

test("the example stays as it is when the run is off, and keeps the saved time while another is typed", () => {
  const now = new Date("2026-12-24T00:00:00Z"), on = runExample(SAVED, SAVED, now, CHICAGO);
  assert.deepEqual(runExample({ enabled: false, at: "5:00 AM" }, SAVED, now, CHICAGO), on);
  assert.deepEqual(runExample({ enabled: true, at: "25:" }, SAVED, now, CHICAGO), on);
});
