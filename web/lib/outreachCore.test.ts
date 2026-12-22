import assert from "node:assert/strict";
import test from "node:test";
import { eventEntry, fillMessage, groupRows, inWindow, messageEntry, messageProblem, OUTREACH_STATUSES, OUTREACH_TABS, reachOf, reminderText, STANDARD_MESSAGE, standing, TAB_WINDOWS, weekSpan, windowKey, windowOf, windowText, type CycleFacts, type CycleMessage, type Grouped } from "./outreachCore";

const TODAY = "2026-12-23";
const nothing: CycleFacts = { outcome: null, visit: null, messages: [], calls: [], reminders: null };
const status = (facts: Partial<CycleFacts>, today = TODAY) => standing({ ...nothing, ...facts }, today).status;
const message = (changed: Partial<CycleMessage>): CycleMessage => ({ number: 1, channel: "EMAIL", status: "SENT", on: "2026-12-22", ...changed });

test("a customer nobody reached stays under Not Notified: no notice, one that was not sent, or a call without an answer", () => {
  assert.equal(status({}), "NOT_CONTACTED");
  assert.equal(status({ messages: [message({ status: "NOT_SENT", on: null })] }), "NOT_SENT");
  assert.equal(status({ messages: [message({ status: "CANCELLED", on: null })] }), "NOT_CONTACTED");
  assert.equal(status({ messages: [message({ status: "NOT_SENT", on: null })], calls: [{ outcome: "NO_ANSWER", on: TODAY }] }), "NO_ANSWER");
  for (const name of ["NOT_CONTACTED", "NOT_SENT", "NO_ANSWER"] as const) assert.equal(OUTREACH_STATUSES[name].tab, "not-notified");
});

test("a contacted customer has three days to reply, and longer while a reminder is still to come", () => {
  const calls = [{ outcome: "MESSAGE" as const, on: "2026-12-21" }];
  assert.equal(status({ calls }), "WAITING");
  assert.equal(status({ calls }, "2026-12-24"), "NO_RESPONSE");
  const reminders = { everyDays: 5, most: 2, stopped: false }, messages = [message({ on: "2026-12-19" })];
  assert.deepEqual(standing({ ...nothing, messages, reminders }, TODAY), { status: "WAITING", lastContact: "2026-12-19", nextReminder: "2026-12-24", noticesSent: 1 });
  assert.equal(status({ messages, reminders: { ...reminders, stopped: true } }), "NO_RESPONSE");
  assert.equal(status({ messages: [...messages, message({ number: 2, on: "2026-12-20" })], reminders }), "NO_RESPONSE");
  // A reminder whose day passed without being sent is not waited for.
  assert.equal(status({ messages, reminders }, "2026-12-25"), "NO_RESPONSE");
});

test("a scheduled send and a failed one wait apart, until a call gets through", () => {
  assert.equal(status({ messages: [message({ status: "SCHEDULED", on: null })] }), "SCHEDULED");
  const failed = [message({ status: "DELIVERED" }), message({ channel: "TEXT", status: "FAILED" })];
  assert.equal(status({ messages: failed }), "PROBLEM");
  assert.equal(status({ messages: failed, calls: [{ outcome: "NO_ANSWER", on: TODAY }] }), "PROBLEM");
  assert.equal(status({ messages: failed, calls: [{ outcome: "SPOKE", on: TODAY }] }), "WAITING");
  // The next notice got through.
  assert.equal(status({ messages: [...failed, message({ number: 2, on: TODAY })] }), "WAITING");
});

test("a work order books the cycle until it is cancelled, and its review completes it", () => {
  const visit = (state: "UNASSIGNED" | "FOLLOW_UP" | "SCHEDULED" | "COMPLETED" | "CANCELLED", over = false) => status({ visit: { state, over }, calls: [{ outcome: "SPOKE", on: TODAY }] });
  assert.deepEqual([visit("UNASSIGNED"), visit("FOLLOW_UP"), visit("SCHEDULED"), visit("SCHEDULED", true), visit("COMPLETED", true), visit("CANCELLED")], ["TO_PLACE", "TO_LOCATE", "BOOKED", "TO_REVIEW", "DONE", "WAITING"]);
  assert.equal(status({ outcome: "SKIPPED" }), "SKIPPED");
  assert.equal(status({ outcome: "ENDED" }), "ENDED");
});

const row = (changed: Partial<Grouped>): Grouped => ({ status: "NOT_CONTACTED", dueDate: TODAY, visitDate: null, closedOn: null, sendsAt: null, ...changed });
const shape = (tab: Parameters<typeof groupRows>[0], rows: Grouped[]) => groupRows(tab, rows, TODAY).map(group => [group.label, group.rows.length]);

test("rows are grouped by due week, by what they wait for, by visit and by when they closed", () => {
  const due = ["2027-01-20", "2026-12-28", "2026-12-27", "2026-12-23", "2026-12-22", "2026-11-01"].map(dueDate => row({ dueDate }));
  assert.deepEqual(shape("not-notified", due), [["Overdue", 2], ["This Week · Dec 21 - 27", 2], ["Next Week · Dec 28 - Jan 3", 1], ["Later", 1]]);
  assert.deepEqual(groupRows("not-notified", due, TODAY)[0]?.rows.map(item => item.dueDate), ["2026-11-01", "2026-12-22"]);
  assert.deepEqual(shape("waiting", [row({ status: "WAITING" }), row({ status: "PROBLEM" }), row({ status: "SCHEDULED" })]), [["Scheduled", 1], ["Delivery Problem", 1], ["Waiting for the Customer", 1]]);
  assert.deepEqual(shape("booked", [row({ status: "TO_PLACE" }), row({ status: "TO_REVIEW", visitDate: "2026-12-20" }), row({ status: "BOOKED", visitDate: "2026-12-23" }), row({ status: "BOOKED", visitDate: "2027-02-01" })]),
    [["Needs Attention", 2], ["This Week · Dec 21 - 27", 1], ["Later", 1]]);
  assert.deepEqual(shape("completed", [row({ status: "DONE", closedOn: "2026-12-21" }), row({ status: "SKIPPED", closedOn: "2026-12-20" }), row({ status: "ENDED", closedOn: "2026-11-01" })]),
    [["This Week · Dec 21 - 27", 1], ["Last Week · Dec 14 - 20", 1], ["Earlier", 1]]);
  assert.equal(weekSpan("2026-12-28"), "Dec 28 - Jan 3");
});

test("sends are grouped by the time they go out at, the soonest first", () => {
  const at = (day: string) => ({ at: `2026-12-${day}T15:00:00.000Z`, text: `Dec ${day} at 9:00 AM` }), sends = ["29", "28", "29"].map(day => row({ status: "SCHEDULED", sendsAt: at(day) }));
  assert.deepEqual(shape("waiting", sends), [["Scheduled · Sends Dec 28 at 9:00 AM", 1], ["Scheduled · Sends Dec 29 at 9:00 AM", 2]]);
  assert.equal(new Set(groupRows("waiting", sends, TODAY).map(item => item.key)).size, 2);
});

test("a tab's window hides what is later, but never a reserved time or a visit without a day", () => {
  const listed = (tab: Parameters<typeof inWindow>[0], days: number | null, changed: Partial<Grouped>, reserved: object | null = null) => inWindow(tab, { ...row(changed), reserved }, days, TODAY);
  assert.deepEqual([listed("not-notified", 30, { dueDate: "2027-01-22" }), listed("not-notified", 30, { dueDate: "2027-01-23" }), listed("not-notified", 30, { dueDate: "2026-01-01" })], [true, false, true]);
  assert.equal(listed("not-notified", 30, { dueDate: "2027-12-01" }, {}), true);
  assert.equal(listed("waiting", null, { dueDate: "2027-12-01" }), true);
  assert.deepEqual([listed("booked", 30, { visitDate: null }), listed("booked", 30, { visitDate: "2027-01-23" }), listed("booked", 30, { visitDate: "2027-01-22", dueDate: "2027-12-01" })], [true, false, true]);
  assert.deepEqual([listed("completed", 90, { closedOn: "2026-09-24" }), listed("completed", 90, { closedOn: "2026-09-23" }), listed("completed", 90, { closedOn: null })], [true, false, false]);
});

test("an address names a tab's window, and one it does not have opens the first", () => {
  assert.deepEqual([windowOf("not-notified", "60"), windowOf("not-notified", null), windowOf("not-notified", "any"), windowOf("waiting", null), windowOf("waiting", "30"), windowOf("completed", "7")], [60, 30, 30, null, 30, 90]);
  assert.deepEqual([windowText("booked", null), windowText("booked", 30), windowText("completed", 90)], ["Any Date", "Next 30 Days", "Last 90 Days"]);
  for (const { key } of OUTREACH_TABS) for (const days of TAB_WINDOWS[key].days) assert.equal(windowOf(key, windowKey(days)), days);
});

test("a customer is reached by what they have and did not opt out of", () => {
  const all = { phone: "(402) 555-0142", email: "a@example.invalid", textOptOut: false, emailOptOut: false };
  assert.deepEqual(reachOf(all), { text: "4025550142", email: "a@example.invalid", label: "Text and Email" });
  assert.equal(reachOf({ ...all, textOptOut: true }).label, "Email Only");
  assert.equal(reachOf({ ...all, email: null }).label, "Text Only");
  assert.deepEqual(reachOf({ ...all, textOptOut: true, emailOptOut: true }), { text: null, email: null, label: "Opted Out" });
  assert.equal(reachOf({ ...all, phone: "555-0142", email: null }).label, "No Phone or Email");
});

test("a message is filled in for its customer, and can name nothing else", () => {
  const values = { company: "Clear Water", customer: "Ana Ruiz", service: "Filter Change", "due date": "12/30/26", address: "14 Garden St" };
  assert.equal(fillMessage(STANDARD_MESSAGE.textBody, values), "Clear Water: Hi Ana Ruiz, your Filter Change is due 12/30/26. Please call us to pick a time. Reply STOP to opt out.");
  assert.equal(messageProblem(STANDARD_MESSAGE), null);
  assert.equal(messageProblem({ ...STANDARD_MESSAGE, emailBody: "Hi {name}" }), "{name} is not something a message can fill in.");
  assert.match(messageProblem({ ...STANDARD_MESSAGE, emailSubject: "  " }) ?? "", /Write the text message/);
});

test("the history says plainly when nobody was contacted", () => {
  const entry = messageEntry({ id: "1", number: 1, channel: "TEXT", recipient: "(402) 555-0142", status: "NOT_SENT", problem: null, at: "2026-12-23T15:00:00.000Z", by: "Sam" });
  assert.deepEqual([entry.title, entry.detail], ["Text Not Sent", "Sending was off, so (402) 555-0142 got nothing. By Sam"]);
  const cancelled = messageEntry({ id: "2", number: 1, channel: "EMAIL", recipient: "a@example.invalid", status: "CANCELLED", problem: null, at: "2026-12-23T15:00:00.000Z", by: "Sam" });
  assert.deepEqual([cancelled.title, cancelled.detail], ["Scheduled Email Cancelled", "To a@example.invalid. It was scheduled by Sam"]);
  const event = eventEntry({ id: "3", kind: "SEND_CANCELLED", outcome: null, note: null, orderNumber: null, at: "2026-12-23T15:05:00.000Z", by: "Ana" });
  assert.deepEqual([event.title, event.detail], ["Scheduled Send Cancelled", "By Ana"]);
  assert.equal(reminderText({ noticesSent: 0, nextReminder: null }, null), null);
  assert.equal(reminderText({ noticesSent: 2, nextReminder: "2026-12-24" }, { everyDays: 3, most: 3, stopped: false }), "2 of 3 sent, next 12/24/26");
  assert.equal(reminderText({ noticesSent: 2, nextReminder: null }, { everyDays: 3, most: 3, stopped: true }), "2 of 3 sent, reminders stopped");
});
