import { test } from "node:test";
import assert from "node:assert/strict";
import { LUNCH_ORDERS, type LunchRule } from "./lunchBreak";
import { exampleLunch, hourStep, shownPart, shownVisit, timeRange } from "./lunchExampleCore";

const RULE: LunchRule = { enabled: true, order: "LUNCH_THEN_DRIVE", durationMinutes: 30, earliestStartMinute: 660, latestEndMinute: 810 };

test("the approved example: three routes with their lunch right after an appointment", () => {
  const { hours, window, routes } = exampleLunch(RULE);
  assert.deepEqual(hours, { start: 600, end: 840 });
  assert.deepEqual(window, { start: 660, end: 810, early: { start: 660, end: 690 }, late: { start: 780, end: 810 }, split: false });
  assert.deepEqual(routes.map(route => route.lunch === null ? null : timeRange(route.lunch)), ["11:30 AM - 12:00 PM", "12:00 - 12:30 PM", "12:45 - 1:15 PM"]);
  assert.deepEqual(routes[0]?.visits.slice(1, 3), [{ start: 600, end: 690, before: 20, after: 0 }, { start: 744, end: 834, before: 24, after: 0 }]);
});

test("driving first, the drive is drawn with the appointment it leaves, and lunch stands before the next one", () => {
  for (const { visits, lunch } of exampleLunch({ ...RULE, order: "DRIVE_THEN_LUNCH" }).routes) {
    const before = visits.findIndex(visit => visit.after > 0), visit = visits[before], next = visits[before + 1];
    if (visit === undefined || next === undefined || lunch === null) throw new Error("Expected a lunch between two appointments");
    assert.ok(lunch.start >= visit.end + visit.after, "Lunch follows the drive");
    assert.deepEqual([next.start, next.before], [lunch.end, 0]);
  }
});

test("whatever window can be saved, each route has its lunch inside it, in sight, with nothing over it and no wait before it", () => {
  for (const order of LUNCH_ORDERS) for (const durationMinutes of [15, 30, 60, 180]) for (let from = 0; from <= 1440 - durationMinutes; from += 45) for (const room of [0, 15, 60, 240, 720]) {
    const latestEndMinute = Math.min(1440, from + durationMinutes + room), rule: LunchRule = { enabled: true, order, durationMinutes, earliestStartMinute: from, latestEndMinute };
    const { hours, routes, window } = exampleLunch(rule), at = JSON.stringify(rule);
    assert.ok(hours.start % 60 === 0 && hours.end % 60 === 0 && hours.start <= from && hours.end >= latestEndMinute && hours.start >= 0 && hours.end <= 1440, at);
    assert.equal(window?.split, 2 * durationMinutes > latestEndMinute - from, at);
    for (const { lunch, visits } of routes) {
      if (lunch === null) throw new Error(`No lunch in ${at}`);
      assert.ok(lunch.start >= from && lunch.end <= latestEndMinute && lunch.end - lunch.start === durationMinutes, at);
      const parts = [lunch, ...visits.map(visit => ({ start: visit.start - visit.before, end: visit.end + visit.after }))].sort((a, b) => a.start - b.start);
      parts.forEach((part, index) => { const next = parts[index + 1]; assert.ok(next === undefined || part.end === next.start, at); });
      assert.ok(parts.indexOf(lunch) > 0 && parts.indexOf(lunch) < parts.length - 1, `Lunch is between two appointments in ${at}`);
      // A window of many hours may open before anyone's shift; any other falls among the day's appointments.
      assert.ok(room > 60 || hours.start === 0 || parts.some(part => part.start <= hours.start), `The hours shown start on an empty route in ${at}`);
    }
  }
});

test("without lunch the routes run straight through", () => {
  const { window, routes } = exampleLunch({ ...RULE, enabled: false });
  assert.equal(window, null);
  for (const { lunch, visits } of routes) {
    assert.equal(lunch, null);
    visits.forEach((visit, index) => { const next = visits[index + 1]; if (next !== undefined) assert.equal(next.start - next.before, visit.end); });
  }
});

test("a span shows only what falls in the hours shown", () => {
  const hours = { start: 600, end: 840 };
  assert.deepEqual(shownPart({ start: 660, end: 720 }, hours), { top: 25, height: 25 });
  assert.deepEqual(shownPart({ start: 500, end: 660 }, hours), { top: 0, height: 25 });
  assert.equal(shownPart({ start: 500, end: 600 }, hours), null);
});

test("a card is cut where the hours shown start and end, and its parts fill it", () => {
  const hours = { start: 600, end: 840 };
  assert.deepEqual(shownVisit({ start: 660, end: 720, before: 30, after: 30 }, hours), { top: 12.5, height: 50, before: 25, body: 50, after: 25 });
  assert.deepEqual(shownVisit({ start: 610, end: 650, before: 30, after: 0 }, hours), { top: 0, height: 50 / 240 * 100, before: 20, body: 80, after: 0 });
  assert.equal(shownVisit({ start: 500, end: 580, before: 0, after: 20 }, hours), null);
});

test("hours are named as often as their names have room", () => {
  assert.equal(hourStep({ start: 600, end: 840 }, 300), 1);
  assert.equal(hourStep({ start: 360, end: 1200 }, 190), 2);
  assert.equal(hourStep({ start: 0, end: 1440 }, 190), 3);
});
