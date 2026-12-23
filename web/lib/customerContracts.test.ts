import assert from "node:assert/strict";
import test from "node:test";
import { customerDay } from "./customerContracts";
import { visitStart } from "./outreachContracts";

// What the window that books a customer's work order is given. A value that is missing is refused, and one that is
// allowed to be unknown is null: nothing is filled in for it.

const DATE = "2026-12-23";
const metro = { id: "metro-1", name: "Omaha", timezone: "America/Chicago" };
const technician = { id: "tech-1", name: "Tess", color: "#2563eb", photoUrl: null, shiftStartMin: 480, shiftEndMin: 1020, days: { [DATE]: { member: true, available: false, shiftStartMin: null, shiftEndMin: null } } };
const appointment = { id: "visit-1", jobId: "job-1", technicianId: "tech-1", technicianName: "Tess", date: DATE, customerName: "Una Placed", accountNumber: null, serviceCode: "F1", serviceName: "Filter",
  serviceColor: { color: "#4f46e5", tint: "#eef2ff", border: "#c7d2fe", text: "#1e1b4b", drive: "rgba(79, 70, 229, 0.3)" }, status: null,
  workOrder: { reasonCodes: [{ code: "F1", name: "Filter", category: null }], workOrderType: null, purchaseOrder: null, technicianMessage: null, customerRequest: null, callFirst: null, durationMin: 60, allottedMin: null, suggestedDurationMin: null, durationOverridden: false },
  addressLine: "5 Order St", place: "Omaha, NE", postalCode: "68102", windowStart: "2026-12-23T19:00:00.000Z", windowEnd: "2026-12-23T21:00:00.000Z", plannedStart: "2026-12-23T19:00:00.000Z", plannedEnd: "2026-12-23T20:00:00.000Z" };
const day = { metro, date: DATE, version: "1|a", names: { "tech-1": "Tess", "tech-2": "Away Today" }, technicians: [technician], appointments: [appointment], absences: [] };

test("a customer's day keeps what is unknown about a visit or a shift as null", () => {
  const read = customerDay.parse(day);
  assert.equal(read.appointments[0]?.status, null);
  assert.equal(read.appointments[0]?.workOrder.callFirst, null);
  assert.deepEqual(read.technicians[0]?.days[DATE], { member: true, available: false, shiftStartMin: null, shiftEndMin: null });
});

test("a customer's day without its branch, its version or a visit's times is refused", () => {
  for (const [what, changed] of [["metro", { metro: null }], ["time zone", { metro: { ...metro, timezone: "" } }], ["version", { version: undefined }],
    ["planned start", { appointments: [{ ...appointment, plannedStart: null }] }], ["reason codes", { appointments: [{ ...appointment, workOrder: { ...appointment.workOrder, reasonCodes: [] } }] }],
    ["names of the week's technicians", { names: undefined }], ["name of a technician", { names: { "tech-1": null } }],
    ["day of a technician", { technicians: [{ ...technician, days: undefined }] }]] as const)
    assert.equal(customerDay.safeParse({ ...day, ...changed }).success, false, what);
});

test("a due visit's window says when the dealership has no branch, and never leaves it out", () => {
  const order = { accountNumber: "T-1", who: "Tara, Account T-1", contact: { firstName: "Tara", lastName: "", phone: "", email: "" }, located: true, metro: null, services: [], types: ["Rental"], zone: "America/Chicago", balance: null };
  const visit = { seriesId: "series-1", dueDate: DATE, service: "Filter Change", prefers: null, draft: { reasonCodes: [""], allotted: null, workOrderType: "", purchaseOrder: "", customerRequest: "", callFirst: false, showBalance: false } };
  assert.equal(visitStart.parse({ order, visit }).order.metro, null);
  assert.deepEqual(visitStart.parse({ order: { ...order, metro }, visit }).order.metro, metro);
  assert.equal(visitStart.safeParse({ order: { ...order, metro: undefined }, visit }).success, false);
  assert.equal(visitStart.safeParse({ order: { ...order, types: undefined }, visit }).success, false, "Nor the types to choose from");
});
