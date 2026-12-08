import { test } from "node:test";
import assert from "node:assert/strict";
import { bookingHorizon, checkReceipt, instantMicros, offersView, sameInstant, sentAgainWhileStale, stagesOf, STALE_ATTEMPTS } from "./apiBookingCore";
import { offersResponse, required, searchStages } from "./contracts";
import { offerSet } from "./schedulerApi";

test("the booking horizon runs from tomorrow through the last counted weekday, weekends between included", () => {
  assert.deepEqual(bookingHorizon("2026-10-09", 2), ["2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13"], "Friday: the weekend, then two weekdays");
  assert.deepEqual(bookingHorizon("2026-10-11", 1), ["2026-10-12"]);
  assert.equal(bookingHorizon("2026-10-11", 10).length, 12, "Ten weekdays from a Monday span twelve dates");
  assert.ok(bookingHorizon("2026-10-09", 15).length <= 21, "The longest horizon stays within the API's 21 dates");
  for (const weekdays of [0, 16, 2.5]) assert.throws(() => bookingHorizon("2026-10-09", weekdays));
});

test("instants compare exactly to the microsecond, however they are written", () => {
  assert.ok(sameInstant("2026-10-11T21:04:17Z", "2026-10-11T21:04:17.000000Z"));
  assert.ok(sameInstant("2026-10-11T21:04:17.1234Z", "2026-10-11T21:04:17.123400Z"));
  assert.ok(sameInstant("2026-10-11T16:04:17.5-05:00", "2026-10-11T21:04:17.500000Z"));
  assert.ok(!sameInstant("2026-10-11T21:04:17.123456Z", "2026-10-11T21:04:17.123457Z"));
  assert.equal(instantMicros("1970-01-01T00:00:01.000001Z"), 1_000_001n);
  assert.throws(() => instantMicros("2026-10-11T21:04:17.1234567Z"), "Finer than a microsecond cannot match the database");
  assert.throws(() => instantMicros("2026-10-11 21:04:17Z"));
});

const receipt = {
  receiptId: "rcpt-1",
  assignments: [
    { appointmentId: "job-1", technicianId: "tech-a", serviceDate: "2026-10-12", sequence: 1, plannedStart: "2026-10-12T15:00:00Z", plannedEnd: "2026-10-12T16:00:00Z" },
    { appointmentId: "appt-2", technicianId: "tech-a", serviceDate: "2026-10-12", sequence: 0, plannedStart: "2026-10-12T14:00:00Z", plannedEnd: "2026-10-12T14:45:00Z" },
  ],
  technicianDays: [
    { technicianId: "tech-b", serviceDate: "2026-10-12", lastModified: "2026-10-08T12:00:00Z" },
    { technicianId: "tech-a", serviceDate: "2026-10-12", lastModified: "2026-10-08T12:00:00.123456Z" },
  ],
};

test("a receipt is checked before anything is written", () => {
  assert.deepEqual(checkReceipt(receipt, "job-1", "2026-10-12").map(day => day.technicianId), ["tech-a", "tech-b"], "Sorted in lock order");
  assert.throws(() => checkReceipt(receipt, "job-9", "2026-10-12"), /does not assign the booked job/);
  assert.throws(() => checkReceipt(receipt, "job-1", "2026-10-13"), /booking is on/);
  assert.throws(() => checkReceipt({ ...receipt, technicianDays: [...receipt.technicianDays, { technicianId: "tech-a", serviceDate: "2026-10-12", lastModified: "2026-10-08T12:00:00Z" }] }, "job-1", "2026-10-12"), /twice/);
  assert.throws(() => checkReceipt({ ...receipt, technicianDays: receipt.technicianDays.slice(0, 1) }, "job-1", "2026-10-12"), /does not list/);
  const [booked, moved] = [required(receipt.assignments[0]), required(receipt.assignments[1])];
  assert.throws(() => checkReceipt({ ...receipt, assignments: [booked, moved, moved] }, "job-1", "2026-10-12"), /twice/);
  assert.throws(() => checkReceipt({ ...receipt, assignments: [{ ...booked, plannedEnd: "2026-10-12T15:00:00Z" }, moved] }, "job-1", "2026-10-12"), /ends before/);
});

test("offer sets become the booking page's search results", () => {
  const set = { offerSetId: "set-1", expiresAt: "2026-10-12T15:10:00-05:00", searchComplete: true, skippedTechnicianDays: [],
    offers: [{ offerId: "offer-1", serviceDate: "2026-10-12", window: { start: "2026-10-12T10:00:00-05:00", end: "2026-10-12T12:00:00-05:00" } }] };
  const available = offersResponse.parse(offersView("job-1", set, 40));
  assert.equal(available.search.outcome, "AVAILABLE");
  assert.deepEqual(available.offers[0], { offerId: "offer-1", date: "2026-10-12", windowStart: "2026-10-12T15:00:00.000Z",
    windowEnd: "2026-10-12T17:00:00.000Z", expiresAt: "2026-10-12T20:10:00.000Z" });
  assert.equal(offersResponse.parse(offersView("job-1", { ...set, offers: [] }, 40)).search.outcome, "NO_CANDIDATE_FOUND");
  const incomplete = offersResponse.parse(offersView("job-1", { ...set, offers: [], searchComplete: false }, 40));
  assert.equal(incomplete.search.outcome, "SEARCH_INCOMPLETE", "An empty incomplete search does not claim there is no capacity");
  assert.equal(incomplete.search.retryable, true);
});

test("a search's stages carry the dates it covered and the timings the scheduler reported, never invented ones", () => {
  const set = offerSet.parse({ offerSetId: "set-1", expiresAt: "2026-10-12T15:10:00-05:00", searchComplete: true, skippedTechnicianDays: [],
    offers: [], refinement: "COMPLETE", stageTimings: { insertionMs: 38, refinementMs: 250 } });
  const dates = ["2026-12-09", "2026-12-10"];
  assert.deepEqual(searchStages.parse(stagesOf(dates, set)), { searchedDates: dates, refinement: "COMPLETE", insertionMs: 38, refinementMs: 250 });
  const skipped = stagesOf(dates, { ...set, refinement: "SKIPPED", stageTimings: { insertionMs: 12 } });
  assert.deepEqual(skipped, { searchedDates: dates, refinement: "SKIPPED", insertionMs: 12 }, "a refinement that never started has no time");
  assert.equal("refinementMs" in skipped, false);
  const { stageTimings: _omitted, ...beforeTimings } = set;
  assert.deepEqual(stagesOf(dates, beforeTimings), { searchedDates: dates, refinement: "COMPLETE" }, "an offer set from before 1.14.0 has no timings");
  assert.deepEqual(stagesOf(dates, null), { searchedDates: dates }, "a search that could not run has only its dates");
  assert.throws(() => searchStages.parse({ searchedDates: [] }), "a search covers at least one date");
  assert.throws(() => searchStages.parse({ searchedDates: dates, insertionMs: -1 }));
  assert.throws(() => offerSet.parse({ ...set, stageTimings: { refinementMs: 5 } }), "insertionMs is required");
  assert.throws(() => offerSet.parse({ ...set, stageTimings: { insertionMs: 5, routingMs: 1 } }), "unknown timing");
});

test("a STALE answer is sent again from current records with a new requestId, a bounded number of times", async () => {
  const staleError = new Error("STALE");
  const isStale = (error: unknown) => error === staleError;
  let next = 0;
  const newRequestId = () => `request-${++next}`;
  const seen: string[] = [];
  const answered = await sentAgainWhileStale(async requestId => {
    seen.push(requestId);
    if (seen.length < 2) throw staleError;
    return "offers";
  }, isStale, newRequestId);
  assert.deepEqual(answered, { requestId: "request-2", result: "offers" }, "the answer names the requestId that produced it");
  assert.deepEqual(seen, ["request-1", "request-2"], "every attempt has its own requestId");

  let calls = 0;
  await assert.rejects(sentAgainWhileStale(async () => { calls++; throw staleError; }, isStale, newRequestId), staleError);
  assert.equal(calls, STALE_ATTEMPTS, "STALE on every attempt is reported after the last one");

  const refused = new Error("HOLD_UNAVAILABLE");
  calls = 0;
  await assert.rejects(sentAgainWhileStale(async () => { calls++; throw refused; }, isStale, newRequestId), refused);
  assert.equal(calls, 1, "any other refusal is final");
});
