import assert from "node:assert/strict";
import test from "node:test";
import { addCalendarDays } from "./date";
import { planDemoOutreach, type DemoCycle, type DemoOutreachSeries } from "./demoOutreachCore";
import { OUTREACH_STATUSES, standing, type OutreachStatus } from "./outreachCore";

const TODAY = "2026-12-23";
const series: DemoOutreachSeries[] = Array.from({ length: 32 }, (_, index) => ({ id: `s${index}`, dueDate: addCalendarDays(TODAY, index * 2 - 12), text: index % 7 === 3 ? null : "4025550142", email: index % 7 === 5 ? null : "a@example.invalid",
  visits: index < 3 ? [{ jobId: `out${index}`, orderNumber: index, date: "2026-12-20", status: "SCHEDULED" }] : index % 2 === 0 ? [{ jobId: `done${index}`, orderNumber: index, date: "2026-12-01", status: "COMPLETED" }] : [] }));

function statusOf(cycle: DemoCycle): OutreachStatus {
  const visits = series.flatMap(item => item.visits), job = visits.find(visit => visit.jobId === cycle.jobId);
  return standing({ outcome: cycle.closed?.outcome ?? null, visit: job === undefined ? null : { state: job.status, over: true }, reminders: cycle.reminders === null ? null : { ...cycle.reminders, stopped: false },
    messages: cycle.messages.map(item => ({ ...item, on: item.status === "NOT_SENT" || item.status === "SCHEDULED" ? null : item.on })), calls: cycle.events.flatMap(item => item.outcome === null ? [] : [{ outcome: item.outcome, on: item.on }]) }, TODAY).status;
}

test("the demo has a customer in every state it can show without booking a visit for today or later", () => {
  const plan = planDemoOutreach(series, TODAY), found = new Set<string>(plan.map(statusOf));
  const missing = Object.keys(OUTREACH_STATUSES).filter(status => !found.has(status));
  // Every due visit without a cycle is Not Contacted; the other three need a visit that has yet to come.
  assert.deepEqual(missing, ["NOT_CONTACTED", "TO_PLACE", "TO_LOCATE", "BOOKED"]);
  assert.ok(series.some(item => !plan.some(cycle => cycle.seriesId === item.id && cycle.dueDate === item.dueDate)));
});

test("a customer who cannot get texts passes the failed text on to one who can", () => {
  // The tenth customer without a visit is the one the failed text comes to.
  const reached = Array.from({ length: 16 }, (_, index): DemoOutreachSeries => ({ id: `r${index}`, dueDate: addCalendarDays(TODAY, index), text: index === 9 ? null : "4025550142", email: "a@example.invalid", visits: [] }));
  const failed = planDemoOutreach(reached, TODAY).flatMap(cycle => cycle.messages.filter(message => message.status === "FAILED").map(message => [cycle.seriesId, message.channel]));
  assert.deepEqual(failed, [["r6", "EMAIL"], ["r10", "TEXT"]]);
});

test("a due date has one cycle, a notice goes only where the customer can be reached, and nothing it tells of is yet to happen", () => {
  const plan = planDemoOutreach(series, TODAY);
  assert.equal(new Set(plan.map(cycle => `${cycle.seriesId}|${cycle.dueDate}`)).size, plan.length);
  for (const cycle of plan) {
    const of = series.find(item => item.id === cycle.seriesId);
    for (const message of cycle.messages) {
      assert.equal(message.recipient, message.channel === "TEXT" ? of?.text : of?.email);
      assert.equal(message.on > TODAY, message.status === "SCHEDULED");
    }
    for (const event of cycle.events) assert.ok(event.on <= TODAY);
  }
});
