import { test } from "node:test";
import assert from "node:assert/strict";
import { BUSY_RETRIES, busyRetryDelayMs, dueSlot, MAX_BUSY_WAIT_MS, minuteOf, overnightDates, overnightEnd, RUN_STATUSES, runActive, runTimes, SCHEDULE_GRACE_MS,
  timeOf, WORKER_BEAT_MS, WORKER_SILENT_AFTER_MS, workerSilent } from "./overnightCore";
import { overnightRun } from "./contracts";

const CHICAGO = "America/Chicago";

test("run times are 24-hour local times, each listed once, and none means manual only", () => {
  assert.equal(minuteOf("02:00"), 120);
  assert.equal(minuteOf("23:59"), 1439);
  assert.equal(timeOf(0), "00:00");
  assert.equal(timeOf(1439), "23:59");
  for (const bad of ["24:00", "2:00", "02:60", "", "02:00 "]) assert.throws(() => minuteOf(bad), bad);
  assert.throws(() => timeOf(1440));
  assert.throws(() => timeOf(1.5));
  assert.equal(runTimes.safeParse({ times: [] }).success, true);
  assert.equal(runTimes.safeParse({ times: ["01:00", "04:00"] }).success, true);
  assert.equal(runTimes.safeParse({ times: ["01:00", "01:00"] }).success, false);
  assert.equal(runTimes.safeParse({ times: ["25:00"] }).success, false);
  assert.equal(runTimes.safeParse({ times: Array.from({ length: 9 }, (_, hour) => timeOf(hour * 60)) }).success, false);
  assert.equal(runTimes.safeParse({}).success, false, "A missing list is not read as manual only");
  assert.equal(runTimes.safeParse({ times: [], extra: true }).success, false);
});

test("a scheduled run is due from its time until the grace period ends", () => {
  // 2026-10-14 is a Wednesday; Chicago is UTC-5 in October.
  const twoAm = new Date("2026-10-14T07:00:00Z");
  assert.equal(dueSlot([120], new Date("2026-10-14T06:59:59Z"), CHICAGO), null, "Not before its time");
  assert.equal(dueSlot([120], twoAm, CHICAGO)?.toISOString(), twoAm.toISOString());
  assert.equal(dueSlot([120], new Date(twoAm.getTime() + SCHEDULE_GRACE_MS), CHICAGO)?.toISOString(), twoAm.toISOString());
  assert.equal(dueSlot([120], new Date(twoAm.getTime() + SCHEDULE_GRACE_MS + 1), CHICAGO), null, "A missed run is skipped, not run late");
  assert.equal(dueSlot([], twoAm, CHICAGO), null, "Manual only");
  assert.equal(dueSlot([60, 120], new Date("2026-10-14T07:10:00Z"), CHICAGO)?.toISOString(), twoAm.toISOString(), "The latest due time wins");
  assert.equal(dueSlot([1430], new Date("2026-10-14T05:00:00Z"), CHICAGO)?.toISOString(), "2026-10-14T04:50:00.000Z", "Yesterday's 23:50 is due just after midnight");
});

test("run times follow daylight saving time in Chicago", () => {
  // 2026-11-01: 01:00 to 02:00 repeats. The run is due once, at the first 01:30.
  assert.equal(dueSlot([90], new Date("2026-11-01T06:30:00Z"), CHICAGO)?.toISOString(), "2026-11-01T06:30:00.000Z");
  assert.equal(dueSlot([90], new Date("2026-11-01T07:30:00Z"), CHICAGO, 0), null, "The second 01:30 is not a new run time");
  // 2026-03-08: 02:00 to 03:00 is skipped, so 02:30 runs at 03:30 CDT.
  assert.equal(dueSlot([150], new Date("2026-03-08T08:30:00Z"), CHICAGO)?.toISOString(), "2026-03-08T08:30:00.000Z");
});

test("a run proposes the scheduler's overnight days: from today until ten weekdays, frozen days left out", () => {
  // Wednesday 2026-10-14 at 02:00: today is not frozen yet.
  const night = overnightDates(new Date("2026-10-14T07:00:00Z"), CHICAGO);
  assert.equal(night[0], "2026-10-14");
  assert.equal(night.at(-1), "2026-10-27", "Ten weekdays from Wednesday end on the second Tuesday");
  assert.equal(night.length, 14, "Both weekends in between are included");
  assert.ok(night.includes("2026-10-17") && night.includes("2026-10-18"));
  // After 06:00 today is frozen and the window moves one weekday further.
  const morning = overnightDates(new Date("2026-10-14T11:00:00Z"), CHICAGO);
  assert.equal(morning[0], "2026-10-15");
  assert.equal(morning.at(-1), "2026-10-28");
  // Saturday at 02:00: the weekend days come first and are not counted as weekdays.
  const saturday = overnightDates(new Date("2026-10-17T07:00:00Z"), CHICAGO);
  assert.deepEqual(saturday.slice(0, 3), ["2026-10-17", "2026-10-18", "2026-10-19"]);
  assert.equal(saturday.at(-1), "2026-10-30");
});

test("a dynamic-horizon run proposes from today through the horizon's end, or the last booked day when later", () => {
  // Wednesday 2026-10-14 at 02:00, horizon through Monday 2026-10-19.
  assert.deepEqual(overnightDates(new Date("2026-10-14T07:00:00Z"), CHICAGO, "2026-10-19"),
    ["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18", "2026-10-19"]);
  assert.deepEqual(overnightDates(new Date("2026-10-14T11:00:00Z"), CHICAGO, "2026-10-15"), ["2026-10-15"], "After 06:00 today is frozen");
  assert.deepEqual(overnightDates(new Date("2026-10-14T11:00:00Z"), CHICAGO, "2026-10-14"), [], "A horizon ending on a frozen today leaves nothing");
  assert.equal(overnightEnd("2026-10-19", null), "2026-10-19");
  assert.equal(overnightEnd("2026-10-19", "2026-10-16"), "2026-10-19");
  assert.equal(overnightEnd("2026-10-19", "2026-10-23"), "2026-10-23", "A day booked before the horizon shrank is still optimized");
});

test("a busy overnight day waits as long as the scheduler asks, then backs off, and gives up after the last retry", () => {
  assert.equal(busyRetryDelayMs(1, 42_000), 42_000, "Retry-After is honoured");
  assert.equal(busyRetryDelayMs(1, 900_000), MAX_BUSY_WAIT_MS, "a longer wait is capped");
  assert.equal(busyRetryDelayMs(1, 10), 1000, "never sooner than a second");
  assert.deepEqual([1, 2, 3].map(attempt => busyRetryDelayMs(attempt, null)), [5000, 10_000, 20_000], "no Retry-After: doubling from 5 s");
  assert.notEqual(busyRetryDelayMs(BUSY_RETRIES, 1000), null);
  assert.equal(busyRetryDelayMs(BUSY_RETRIES + 1, 1000), null, "then the day is recorded as failed");
  for (const attempt of [0, 1.5]) assert.throws(() => busyRetryDelayMs(attempt, null));
});

test("a Pacific client's run times and days follow its own clock", () => {
  const pacific = "America/Los_Angeles";
  // 02:00 Pacific daylight time is 09:00 UTC, two hours after a Central client's 02:00.
  assert.equal(dueSlot([120], new Date("2026-10-14T07:00:00Z"), pacific), null, "Central 02:00 is not yet Pacific 02:00");
  assert.equal(dueSlot([120], new Date("2026-10-14T09:00:00Z"), pacific)?.toISOString(), "2026-10-14T09:00:00.000Z");
  // At 12:00 UTC it is 07:00 in Chicago, past the cutoff, but 05:00 in Los Angeles, so Pacific today is still open.
  assert.equal(overnightDates(new Date("2026-10-14T12:00:00Z"), CHICAGO)[0], "2026-10-15");
  assert.equal(overnightDates(new Date("2026-10-14T12:00:00Z"), pacific)[0], "2026-10-14");
});

test("only a queued or running run is active, and a cancelled run has ended", () => {
  assert.deepEqual(RUN_STATUSES.filter(runActive), ["QUEUED", "RUNNING"]);
  assert.equal(runActive("CANCELLED"), false);
  const run = { runId: "r", trigger: "MANUAL", scheduledFor: null, createdAt: "2026-12-18T20:19:06.000Z", startedAt: null, finishedAt: "2026-12-18T20:30:00.000Z", days: [] };
  assert.equal(overnightRun.safeParse({ ...run, status: "CANCELLED" }).success, true, "A run cancelled before it started is read");
  assert.equal(overnightRun.safeParse({ ...run, status: "STOPPED" }).success, false);
});

test("no worker is running when none ever reported or the last went quiet for more than four beats", () => {
  const now = new Date("2026-12-18T20:30:00Z");
  assert.ok(WORKER_SILENT_AFTER_MS >= 4 * WORKER_BEAT_MS, "A worker is not called gone after one late beat");
  assert.equal(workerSilent(null, now), true, "A worker that never reported is not assumed to be running");
  assert.equal(workerSilent(new Date(now.getTime() - WORKER_BEAT_MS), now), false);
  assert.equal(workerSilent(new Date(now.getTime() - WORKER_SILENT_AFTER_MS), now), false);
  assert.equal(workerSilent(new Date(now.getTime() - WORKER_SILENT_AFTER_MS - 1), now), true);
});
