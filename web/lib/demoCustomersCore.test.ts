import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_CUSTOMERS, planDemoCustomers } from "./demoCustomersCore";
import { isWeekday } from "./fakeDataCore";

const input = { today: "2026-12-21", technicians: ["a", "b"], codes: [{ code: "SHORT", minutes: 45 }, { code: "LONG", minutes: 180 }, { code: "TOO_LONG", minutes: 240 }], busy: new Set(["a|2026-12-18"]) };
const plan = planDemoCustomers(input);
const visits = plan.flatMap(customer => customer.visits);

test("the demo is the same each time it is worked out for a day", () => {
  assert.deepEqual(planDemoCustomers(input), plan);
  assert.equal(plan.length, DEMO_CUSTOMERS);
  assert.equal(new Set(plan.map(customer => customer.accountNumber)).size, DEMO_CUSTOMERS);
});

test("nobody real can be reached: every phone is a reserved 555-01xx one and every email is at example.invalid", () => {
  for (const customer of plan) {
    if (customer.phone !== null) assert.match(customer.phone, /^402-555-01\d\d$/);
    if (customer.email !== null) assert.match(customer.email, /@example\.invalid$/);
  }
});

test("every visit is on a weekday before today, inside the shift, and meets no other of its technician", () => {
  assert.ok(visits.length > DEMO_CUSTOMERS);
  for (const visit of visits) {
    assert.ok(visit.date < input.today && isWeekday(visit.date), visit.date);
    assert.ok(visit.requestedOn < visit.date);
    assert.ok(visit.startMin + visit.durationMin <= 1020);
    assert.ok(visit.windowStartMin <= visit.startMin && visit.startMin <= visit.windowEndMin);
    assert.notEqual(visit.code, "TOO_LONG");
    assert.notEqual(`${visit.technicianId}|${visit.date}`, "a|2026-12-18", "A day with real visits is left alone");
    const overlapping = visits.filter(other => other !== visit && other.technicianId === visit.technicianId && other.date === visit.date
      && other.startMin < visit.startMin + visit.durationMin && visit.startMin < other.startMin + other.durationMin);
    assert.deepEqual(overlapping, []);
  }
});

test("the latest visits are unfinished, most are done, and customers WaterFlex cannot place have none", () => {
  const count = (status: string) => visits.filter(visit => visit.status === status).length;
  assert.equal(count("SCHEDULED"), 6);
  assert.ok(count("CANCELLED") > 0 && count("COMPLETED") > count("CANCELLED"));
  assert.ok(plan.some(customer => customer.location === null) && plan.some(customer => customer.phone === null));
  for (const customer of plan) if (customer.location === null || customer.phone === null) assert.deepEqual(customer.visits, []);
});

test("the demo refuses to guess who did its visits or what they were for", () => {
  assert.throws(() => planDemoCustomers({ ...input, technicians: [] }), /technician/);
  assert.throws(() => planDemoCustomers({ ...input, codes: [] }), /reason code/);
});
