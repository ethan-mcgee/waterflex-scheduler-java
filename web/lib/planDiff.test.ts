import { test } from "node:test";
import assert from "node:assert/strict";
import { busiest, changedAppointmentIds, changedParts, changedRouteTechnicianIds, changesByLabel, changesByTechnician, changeKind, changeLabel, formatDelta, formatDollars, formatDuration, formatMiles,
  savingsLeft, sharePercent, totalsDelta, touchedTechnicianIds, type PlanChange } from "./planDiff";

const change = (appointmentId: string, from: string, to: string, fromSequence: number, toSequence: number): PlanChange =>
  ({ appointmentId, fromTechnicianId: from, toTechnicianId: to, fromSequence, toSequence });

test("a change is a reassignment before a resequence before a retime", () => {
  assert.equal(changeKind(change("x", "a", "b", 0, 2)), "Reassigned");
  assert.equal(changeKind(change("x", "a", "b", 1, 1)), "Reassigned");
  assert.equal(changeKind(change("x", "a", "a", 0, 2)), "Resequenced");
  assert.equal(changeKind(change("x", "a", "a", 1, 1)), "Retimed");
});

test("changed stops and routes come from the changes; a retime leaves the route's line alone", () => {
  const changes = [change("x", "a", "b", 0, 0), change("y", "c", "c", 0, 1), change("z", "d", "d", 2, 2)];
  assert.deepEqual([...changedAppointmentIds(changes)], ["x", "y", "z"]);
  assert.deepEqual([...changedRouteTechnicianIds(changes)].sort(), ["a", "b", "c"]);
  assert.deepEqual([...touchedTechnicianIds(changes)].sort(), ["a", "b", "c", "d"]);
});

test("a delta is null whenever either side is missing, never compared as zero", () => {
  const before = { seconds: 3600, meters: 10000, costCents: 50000 };
  assert.deepEqual(totalsDelta(before, { seconds: 3000, meters: 12000, costCents: 45000 }), { seconds: -600, meters: 2000, costCents: -5000 });
  assert.deepEqual(totalsDelta(before, { seconds: 3000, meters: 12000, costCents: null }), { seconds: -600, meters: 2000, costCents: null });
  assert.deepEqual(totalsDelta(null, before), { seconds: null, meters: null, costCents: null });
  assert.deepEqual(totalsDelta({ ...before, costCents: 0 }, { ...before, costCents: 0 }), { seconds: 0, meters: 0, costCents: 0 }, "A real zero cost stays a number");
});

test("tiles format drive time, miles and dollars, with signed deltas", () => {
  assert.equal(formatDuration(24120), "6h 42m");
  assert.equal(formatDuration(2520), "42 min");
  assert.equal(formatDuration(3600), "1h 00m");
  assert.equal(formatMiles(344400), "214 mi");
  assert.equal(formatMiles(8047), "5.0 mi");
  assert.equal(formatDollars(184612), "$1,846");
  assert.equal(formatDelta("seconds", -660), "−11 min");
  assert.equal(formatDelta("costCents", 5700), "+$57");
  assert.equal(formatDelta("meters", 10), "No change");
  assert.throws(() => formatDuration(-1));
  assert.throws(() => formatMiles(Number.NaN));
});

test("the busiest technician has the highest share of their own working time, not the most hours", () => {
  const route = (technicianId: string, paidMinutes: number, regularMinutes: number) => ({ technicianId, paidMinutes, regularMinutes });
  assert.deepEqual(busiest([route("a", 300, 480), route("b", 200, 240), route("c", 0, 480)]), route("b", 200, 240));
  assert.deepEqual(busiest([route("a", 0, 480), route("b", 0, 300)]), route("a", 0, 480), "Nobody works, and the first is named");
  assert.deepEqual(busiest([route("a", 160, 480), route("b", 100, 300)]), route("a", 160, 480), "A third each: the first of equals");
  assert.deepEqual(busiest([route("a", 0, 0), route("b", 10, 480)]), route("b", 10, 480), "An absence over the whole shift leaves nobody to compare");
  assert.equal(busiest([route("a", 0, 0)]), null);
  assert.equal(busiest([]), null);
  assert.equal(busiest([{ technicianId: "a" }, { technicianId: "b" }]), null, "A scheduler that does not say is not read as idle");
});

test("shares are whole percentages, and their difference in points is that of the percentages shown", () => {
  const share = (paidMinutes: number, regularMinutes: number) => sharePercent({ technicianId: "a", paidMinutes, regularMinutes });
  assert.deepEqual([share(0, 480), share(1, 480), share(442, 480), share(480, 480)], [0, 0, 92, 100]);
  assert.equal(formatDelta("busiest", share(458, 540) - share(510, 540)), "−9 pts", "From 94% to 85%, though the exact shares are 9.6 points apart");
  assert.equal(formatDelta("busiest", 5), "+5 pts");
  assert.equal(formatDelta("busiest", -1), "−1 pt");
  assert.equal(formatDelta("busiest", 0), "No change");
  assert.throws(() => share(10, 0));
  assert.throws(() => share(Number.NaN, 480));
});

test("what can still be saved is never said to be less than it may be", () => {
  const left = (costCents: number, lowestCents: number) => savingsLeft({ costCents, lowestCents });
  assert.equal(left(41200, 41200), "None");
  assert.equal(left(41200, 41199), "Under $1");
  assert.equal(left(41200, 41101), "Under $1");
  assert.equal(left(41200, 41100), "Up to $1");
  assert.equal(left(41200, 41099), "Up to $2", "$1.01 is more than $1");
  assert.equal(left(1000000, 0), "Up to $10,000");
  assert.throws(() => left(41200, 41201), "A cost under the lowest possible one is a mistake");
  assert.throws(() => left(41200, 0.5));
});

test("each technician's route lists the visits it now has by new stop, then the visits it gives away", () => {
  const changes = [change("x", "a", "b", 2, 1), change("y", "b", "b", 3, 0), change("z", "a", "a", 0, 0), change("w", "c", "a", 1, 2)];
  const grouped = changesByTechnician(changes, ["a", "b", "c"]);
  assert.deepEqual(grouped.map(route => [route.technicianId, route.entries.map(entry => `${entry.change.appointmentId}:${entry.direction}`)]), [
    ["a", ["z:in", "w:in", "x:out"]],
    ["b", ["y:in", "x:in"]],
    ["c", ["w:out"]],
  ]);
});

test("a technician the order does not name still gets their changes, after the named ones", () => {
  const grouped = changesByTechnician([change("x", "q", "p", 0, 0), change("y", "a", "a", 1, 0)], ["a"]);
  assert.deepEqual(grouped.map(route => route.technicianId), ["a", "p", "q"]);
  assert.deepEqual(changesByTechnician([], ["a"]), []);
});

test("a route heads its changes moved in, moved out, new stop order, then new time, keeping its own order within each", () => {
  const changes = [change("x", "a", "b", 2, 1), change("y", "b", "b", 3, 0), change("z", "b", "b", 1, 1), change("v", "b", "b", 4, 2), change("w", "b", "c", 0, 0)];
  const [route] = changesByTechnician(changes, ["b"]);
  if (route === undefined) throw new Error("Technician b has changes");
  assert.deepEqual(route.entries.map(entry => changeLabel(entry)), ["New Stop Order", "Moved In", "New Time", "New Stop Order", "Moved Out"]);
  assert.deepEqual(changesByLabel(route.entries).map(group => [group.label, group.entries.map(entry => entry.change.appointmentId)]), [
    ["Moved In", ["x"]],
    ["Moved Out", ["w"]],
    ["New Stop Order", ["y", "v"]],
    ["New Time", ["z"]],
  ]);
  assert.deepEqual(changesByLabel([]), []);
});

test("only the parts of a visit's place that change are marked, the time to the minute shown", () => {
  const at = (time: string) => `2026-10-05T${time}Z`;
  const timed = (from: string, to: string, fromSeq: number, toSeq: number, fromStart: string, toStart: string) =>
    ({ ...change("x", from, to, fromSeq, toSeq), fromStart: at(fromStart), toStart: at(toStart) });
  assert.deepEqual(changedParts(timed("a", "b", 1, 1, "15:00:00", "15:00:00")), { technician: true, stop: true, time: false });
  assert.deepEqual(changedParts(timed("a", "a", 2, 1, "15:00:00", "14:10:00")), { technician: false, stop: true, time: true });
  assert.deepEqual(changedParts(timed("a", "a", 1, 1, "15:00:00", "15:00:40")), { technician: false, stop: false, time: false });
  assert.deepEqual(changedParts(timed("a", "a", 1, 1, "15:00:00", "15:20:00")), { technician: false, stop: false, time: true });
  assert.throws(() => changedParts({ ...timed("a", "a", 1, 1, "15:00:00", "15:00:00"), toStart: "not a time" }), /Invalid start/);
});
