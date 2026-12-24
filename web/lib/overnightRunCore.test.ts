import assert from "node:assert/strict";
import { test } from "node:test";
import type { OvernightRun } from "./contracts";
import { progressText, runDays, runNotes, runPhase, runWords, timeLeftText, usualDayMs } from "./overnightRunCore";

const DATES = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"], STARTED = Date.parse("2026-12-24T08:00:00Z");
type Result = OvernightRun["days"][number];
const at = (minutes: number) => new Date(STARTED + minutes * 60_000).toISOString();
const PLAN = { proposalId: "plan", decision: "IMPROVED", state: "WAITING" } as const, NO_PLAN = { proposalId: "none", decision: "NO_IMPROVEMENT", state: "NOTHING_TO_APPLY" } as const;

function run(changed: Partial<OvernightRun> = {}, dates: readonly string[] = DATES): OvernightRun {
  return { runId: "run", trigger: "MANUAL", status: "RUNNING", scheduledFor: null, createdAt: at(0), startedAt: at(0), finishedAt: null,
    planned: dates.map(serviceDate => ({ metroId: "omaha", metroName: "Omaha", serviceDate })), days: [], ...changed };
}
function day(index: number, minutes: number, changed: Partial<Result> = {}): Result {
  const serviceDate = DATES[index];
  if (serviceDate === undefined) throw new Error("Expected a day of the run");
  return { metroId: "omaha", serviceDate, outcome: "PROPOSED", message: null, finishedAt: at(minutes), proposal: PLAN, ...changed };
}
const missed = (index: number, minutes: number, outcome: "SKIPPED" | "FAILED", message: string) => day(index, minutes, { outcome, message, proposal: null });
const words = (of: OvernightRun, silent = false) => { const phase = runPhase(of, silent); if (phase === null) throw new Error("Expected a run to watch"); return runWords(of, phase); };

test("a run is waiting, looking for its days, going or over, and one without its worker says so", () => {
  const cases: [Partial<OvernightRun>, boolean, ReturnType<typeof runPhase>][] = [[{ status: "QUEUED", planned: [] }, false, "queued"], [{ status: "QUEUED", planned: [] }, true, "silent"], [{ planned: [] }, false, "planning"], [{}, false, "running"],
    [{}, true, "stalled"], [{ status: "FINISHED" }, false, "finished"], [{ status: "FINISHED" }, true, "finished"], [{ status: "FINISHED", planned: [] }, false, "empty"], [{ status: "ABANDONED" }, false, "stopped"], [{ status: "CANCELLED" }, false, null]];
  for (const [changed, silent, phase] of cases) assert.equal(runPhase(run(changed), silent), phase, JSON.stringify([changed.status, silent, phase]));
});

test("the day a run is on is the first without a result, and an ended run is on none", () => {
  const days = [day(0, 1), missed(1, 1, "SKIPPED", "No technicians work that day."), missed(2, 2, "FAILED", "The scheduler was busy.")];
  assert.deepEqual(runDays(run({ days })).map(each => each.state), ["done", "skipped", "failed", "now", "next"]);
  assert.deepEqual(runDays(run({ days, status: "ABANDONED" })).map(each => each.state), ["done", "skipped", "failed", "next", "next"]);
  assert.equal(words(run({ days })).line, "Optimizing Thursday the 31st.");
  assert.equal(progressText(run({ days })), "1 of 5 days optimized");
  assert.equal(progressText(run({}, DATES.slice(0, 1))), "0 of 1 day optimized");
});

test("with more than one metro each metro's day counts, and a day is named with its metro", () => {
  const planned = [["lincoln", "Lincoln"], ["omaha", "Omaha"]].flatMap(([metroId = "", metroName = ""]) => DATES.slice(0, 2).map(serviceDate => ({ metroId, metroName, serviceDate })));
  const both = run({ planned, days: [day(0, 1, { metroId: "lincoln" }), missed(1, 2, "FAILED", "The scheduler was busy."), day(1, 3, { metroId: "lincoln" })].map((each, index) => index === 1 ? { ...each, serviceDate: "2026-12-28" } : each) });
  assert.equal(progressText(both), "2 of 4 days optimized");
  assert.equal(words(both).line, "Optimizing Tuesday the 29th in Omaha.");
  assert.equal(runNotes(both)[0]?.text, "Monday the 28th in Omaha could not be optimized. The scheduler was busy.");
});

test("the time left comes only from the days this run has optimized", () => {
  assert.equal(timeLeftText(run()), null, "Nothing to tell it from yet");
  assert.equal(timeLeftText(run({ days: [missed(0, 0.01, "SKIPPED", "No technicians work that day.")] })), null, "A day it skipped took no time");
  // Two minutes, then a skip, then four: three on average, for two days more.
  const days = [day(0, 2), missed(1, 2, "SKIPPED", "No technicians work that day."), day(2, 6)];
  assert.equal(usualDayMs(run({ days })), 180_000);
  assert.equal(timeLeftText(run({ days })), "About 6 min left");
  assert.equal(timeLeftText(run({ days: DATES.slice(0, 4).map((_, index) => day(index, (index + 1) / 10)) })), "About 1 min left");
  assert.equal(timeLeftText(run({ status: "FINISHED", days: DATES.map((_, index) => day(index, index + 1)) })), null);
});

test("an ended run says what it did, and leads to the first plan there is to review", () => {
  const all = DATES.map((_, index) => day(index, index + 1, index === 0 ? { proposal: NO_PLAN } : {})), over = { status: "FINISHED" } as const;
  assert.deepEqual(words(run({ ...over, days: all })), { title: "Run Finished", line: "5 days optimized.", review: { metroId: "omaha", date: "2026-12-29", text: "Review them on the" } });
  assert.deepEqual(words(run({ ...over, days: [day(0, 1)] }, DATES.slice(0, 1))), { title: "Run Finished", line: "1 day optimized.", review: { metroId: "omaha", date: "2026-12-28", text: "Review it on the" } });
  assert.equal(words(run({ ...over, days: all.slice(0, 2) }, DATES.slice(0, 2))).review?.text, "Review them on the", "The days are reviewed, whichever of them has the plan");
  // A plan that was approved since is still one the run found.
  assert.equal(words(run({ ...over, days: [day(0, 1, { proposal: { ...PLAN, state: "APPLIED" } })] })).review?.date, "2026-12-28");
  assert.deepEqual(words(run({ ...over, days: all.map(each => ({ ...each, proposal: NO_PLAN })) })), { title: "Run Finished", line: "5 days optimized. No better plans were found.", review: null });
  assert.equal(words(run({ ...over, days: [missed(0, 1, "FAILED", "The scheduler was busy.")] })).line, "No days were optimized.");
  assert.equal(words(run({ ...over, planned: [] })).line, "No days are booked, so there was nothing to optimize.");
  const stopped = (days: Result[]) => words(run({ status: "ABANDONED", days })).line;
  assert.equal(stopped(all.slice(0, 4)), "The run stopped before it finished. 4 days were optimized and wait for review.");
  assert.equal(stopped([day(0, 1)]), "The run stopped before it finished. 1 day was optimized and waits for review.");
  assert.equal(stopped(all.slice(0, 1)), "The run stopped before it finished. 1 day was optimized.");
  assert.equal(stopped([]), "The run stopped before it finished. No days were optimized.");
});

test("the days a run passed over or could not do take a line each kind, with the reason they share", () => {
  const off = "No technicians work that day.", busy = "The scheduler was busy.";
  assert.deepEqual(runNotes(run({ days: [day(0, 1), missed(1, 1, "FAILED", busy), missed(4, 2, "SKIPPED", off)] })), [{ state: "skipped", text: `Friday the 1st was skipped. ${off}` }, { state: "failed", text: `Tuesday the 29th could not be optimized. ${busy}` }]);
  assert.equal(runNotes(run({ days: [missed(0, 1, "SKIPPED", off), missed(1, 1, "SKIPPED", off)] }))[0]?.text, `Monday the 28th and Tuesday the 29th were skipped. ${off}`);
  assert.equal(runNotes(run({ days: [missed(0, 1, "SKIPPED", off), missed(1, 1, "SKIPPED", off), missed(2, 1, "SKIPPED", "The day is frozen after 6 a.m.")] }))[0]?.text, "Monday the 28th and 2 more days were skipped.");
  assert.deepEqual(runNotes(run({ days: [day(0, 1)] })), []);
});
