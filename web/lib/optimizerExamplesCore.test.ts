import { test } from "node:test";
import assert from "node:assert/strict";
import { bookingHorizon } from "./apiBookingCore";
import { dynamicHorizon, type HorizonRule } from "./bookingHorizonCore";
import { clockText, dayText, exampleArrival, exampleCalendar, exampleCosts, exampleDrive, exampleOffers, exampleSearch, exampleStrips, heldMinutes, hourText, offersLine,
  type ExampleHorizon } from "./optimizerExamplesCore";
import type { PublicSnapshot } from "./publicApi";

const WEDNESDAY = "2026-12-23";
const FIXED: ExampleHorizon = { mode: "FIXED", weekdays: 10, leadWeekdays: 2, fullPercent: 80 };
const DYNAMIC: ExampleHorizon = { ...FIXED, mode: "DYNAMIC" };
const calendarOf = (today: string, horizon: ExampleHorizon) => {
  const calendar = exampleCalendar(today, horizon);
  assert.ok(calendar !== null);
  return { ...calendar, days: calendar.weeks.flat() };
};
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("hours are written as the portal writes them, with minutes only when there are some", () => {
  assert.deepEqual([0, 8, 12, 17, 24].map(hourText), ["12 AM", "8 AM", "12 PM", "5 PM", "12 AM"]);
  assert.deepEqual([8 * 60, 10 * 60 + 45, 12 * 60 + 5].map(clockText), ["8 AM", "10:45 AM", "12:05 PM"]);
});

test("a search shows as many offers as it is set to, each as long as the arrival window and inside the day", () => {
  assert.deepEqual(exampleOffers(4, 4).map(offer => offer.hours), ["1 PM to 5 PM", "8 AM to 12 PM", "10 AM to 2 PM", "12 PM to 4 PM"]);
  for (let hours = 1; hours <= 8; hours++) for (let count = 1; count <= 4; count++) {
    const offers = exampleOffers(count, hours);
    assert.deepEqual(offers.map(offer => offer.name), ["Offer 1", "Offer 2", "Offer 3", "Offer 4"].slice(0, count));
    for (const offer of offers) {
      close(offer.width, hours / 9 * 100);
      assert.ok(offer.left >= 0 && offer.left + offer.width <= 100 + 1e-9, `${offer.hours} of ${hours} hours leaves the day`);
    }
  }
});

test("an hour's text stands beside its bar, on the side that has room", () => {
  assert.deepEqual(exampleOffers(4, 1).map(offer => [offer.hours, offer.beside]), [["4 PM to 5 PM", "left"], ["8 AM to 9 AM", "right"], ["10 AM to 11 AM", "right"], ["2 PM to 3 PM", "right"]]);
  assert.ok(exampleOffers(4, 2).every(offer => offer.beside === null));
});

test("the sentence over the offers follows their number and the window", () => {
  assert.equal(offersLine(1, 4), "1 appointment to choose from, with a 4 hour arrival window.");
  assert.equal(offersLine(4, 8), "4 appointments to choose from, each with an 8 hour arrival window.");
});

test("the example week has two booked days, an open one and a booked one, and a dynamic horizon adds days past the last", () => {
  const kinds = (horizon: ExampleHorizon) => calendarOf(WEDNESDAY, horizon).days.filter(day => day.kind !== "off").map(day => day.kind);
  assert.deepEqual(kinds(DYNAMIC), ["booked", "booked", "open", "booked", "added", "added", "later", "later", "later", "later", "beyond", "beyond"]);
  assert.deepEqual(kinds(FIXED), ["booked", "booked", "open", "booked", "open", "open", "open", "open", "open", "open", "beyond", "beyond"]);
  assert.deepEqual(calendarOf(WEDNESDAY, DYNAMIC).days.filter(day => day.kind === "added").map(day => day.added), [1, 2]);
});

test("the calendar starts in today's week and marks today, and no day gone by or weekend is ever part of the horizon", () => {
  for (const today of ["2026-12-20", "2026-12-21", WEDNESDAY, "2026-12-25", "2026-12-26", "2028-02-28"]) {
    const { days, weeks } = calendarOf(today, DYNAMIC);
    assert.deepEqual(weeks.map(week => week.length), weeks.map(() => 7));
    assert.deepEqual(days.filter(day => day.today).map(day => day.date), [today]);
    assert.ok(days.slice(0, 7).some(day => day.today), "Today is in the first week");
    for (const day of days) {
      const weekend = [0, 6].includes(new Date(`${day.date}T00:00:00Z`).getUTCDay());
      assert.equal(day.kind === "off", weekend || day.date <= today, day.date);
      assert.equal(day.day, Number(day.date.slice(8)));
    }
  }
});

test("the calendar keeps the same weeks when the horizon changes between fixed and dynamic", () => {
  for (let weekdays = 1; weekdays <= 15; weekdays++) {
    const dates = (horizon: ExampleHorizon) => calendarOf(WEDNESDAY, { ...horizon, weekdays }).days.map(day => day.date);
    assert.deepEqual(dates(FIXED), dates(DYNAMIC));
    assert.ok(dates(FIXED).length >= 21, "A short horizon still shows three weeks");
  }
});

/** One technician a day with ten open hours and one visit as long as the example's fill, so the real rule reads the same schedule. */
function snapshotOf(fills: ReadonlyArray<{ date: string; percent: number }>): PublicSnapshot {
  const point = { lat: 41.25, lng: -96 }, at = (date: string, hour: string) => `${date}T${hour}:00:00.000Z`;
  return { metroId: "metro", timeZone: "UTC", rates: { regularHourly: "20", overtimeHourly: "30", mileagePerMile: "0.5", travelBufferPct: "0", travelBufferMinutes: 0 },
    policy: { fairnessBudget: "0.02", dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, bookingDeadlineMs: 5000, regularWindowThreshold: 2 },
    technicians: [{ id: "tech", qualifications: ["svc"] }],
    technicianDays: fills.map(({ date }) => ({ technicianId: "tech", serviceDate: date, lastModified: at(date, "00"), shift: { start: at(date, "08"), end: at(date, "18") },
      absences: [], start: point, end: point, maxPaidMinutes: 600 })),
    appointments: fills.filter(({ percent }) => percent > 0).map(({ date, percent }) => ({ id: date, technicianId: "tech", serviceDate: date, serviceId: "svc", durationMinutes: percent * 6,
      window: { start: at(date, "08"), end: at(date, "18") }, location: point, sequence: 0, plannedStart: at(date, "08") })) };
}

test("the example's dynamic horizon ends where the booking horizon's own rule ends it", () => {
  // The calendar only tells a day's fill inside the horizon, so the longest fixed one tells them all.
  const fills = calendarOf(WEDNESDAY, { ...FIXED, weekdays: 15 }).days.flatMap(({ date, percent }) => percent === null ? [] : [{ date, percent }]);
  assert.equal(fills.length, 15);
  let compared = 0;
  for (let capWeekdays = 1; capWeekdays <= 15; capWeekdays++) {
    const window = new Set(bookingHorizon(WEDNESDAY, capWeekdays)), scan = snapshotOf(fills.filter(({ date }) => window.has(date)));
    for (let leadWeekdays = 1; leadWeekdays <= 5; leadWeekdays++) for (let fullPercent = 50; fullPercent <= 100; fullPercent += 5) {
      const rule: HorizonRule = { capWeekdays, leadWeekdays, fullPercent }, last = dynamicHorizon(WEDNESDAY, scan, rule).dates.at(-1);
      const { days, line } = calendarOf(WEDNESDAY, { mode: "DYNAMIC", weekdays: capWeekdays, leadWeekdays, fullPercent });
      assert.ok(last !== undefined);
      assert.equal(days.findLast(day => ["booked", "open", "added"].includes(day.kind))?.date, last, JSON.stringify(rule));
      assert.equal(line, `With this example schedule, customers can book through ${dayText(last)}.`);
      compared++;
    }
  }
  assert.equal(compared, 15 * 5 * 11);
});

test("the three schedules show how the two horizons differ: one length for all, or a length that follows the schedule", () => {
  assert.deepEqual(exampleStrips(FIXED).map(strip => strip.days), ["10 weekdays", "10 weekdays", "10 weekdays"]);
  assert.deepEqual(exampleStrips(DYNAMIC).map(strip => [strip.name, strip.days]), [["Quiet Schedule", "2 weekdays"], ["Steady Schedule", "6 weekdays"], ["Busy Schedule", "10 weekdays"]]);
  assert.deepEqual(exampleStrips({ ...FIXED, weekdays: 1 }).map(strip => [strip.days, strip.boxes.length]), [["1 weekday", 10], ["1 weekday", 10], ["1 weekday", 10]]);
  assert.deepEqual(exampleStrips({ ...DYNAMIC, weekdays: 15 }).map(strip => strip.boxes.length), [15, 15, 15]);
});

test("a dynamic horizon whose rule is not chosen yet has no example, never one from made-up values", () => {
  for (const unchosen of [{ ...DYNAMIC, leadWeekdays: null }, { ...DYNAMIC, fullPercent: null }]) {
    assert.equal(exampleCalendar(WEDNESDAY, unchosen), null);
    assert.ok(exampleStrips(unchosen).every(strip => strip.days === null && strip.boxes.every(kind => kind === "beyond")));
  }
  // A fixed horizon needs neither to have a length.
  assert.equal(calendarOf(WEDNESDAY, { ...FIXED, leadWeekdays: null, fullPercent: null }).line, "With this example schedule, customers can book through Wednesday the 6th.");
});

test("a day is said without its month, with the right ending", () => {
  assert.deepEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-31"].map(dayText),
    ["Tuesday the 1st", "Wednesday the 2nd", "Thursday the 3rd", "Friday the 4th", "Friday the 11th", "Saturday the 12th", "Sunday the 13th", "Monday the 21st", "Tuesday the 22nd",
      "Wednesday the 23rd", "Thursday the 31st"]);
});

test("the example day's parts add up to the totals over them, to the cent", () => {
  const costs = exampleCosts({ regular: 32, overtime: 48, mileage: 0.6725, fairnessPercent: 2 });
  assert.deepEqual(costs.parts.map(({ name, rate, cost }) => [name, rate, cost]), [["Regular Pay", "8 h at $32.00", "$256.00"], ["Overtime Pay", "1 h at $48.00", "$48.00"],
    ["Mileage", "60 mi at $0.6725", "$40.35"], ["Fairness", "at most 2% more", "+$6.89"]]);
  assert.deepEqual([costs.total, costs.most], ["$344.35", "$351.24"]);
  const cents = (text: string) => Math.round(Number(text.replace(/[+$,]/g, "")) * 100);
  for (const regular of [0.0001, 17.3333, 500]) for (const mileage of [0.0099, 0.67, 25]) for (const fairnessPercent of [0, 0.33, 100]) {
    const { total, most, parts } = exampleCosts({ regular, overtime: regular * 1.5, mileage, fairnessPercent });
    assert.equal(parts.reduce((sum, part) => sum + cents(part.cost), 0), cents(most));
    assert.equal(parts.slice(0, 3).reduce((sum, part) => sum + cents(part.cost), 0), cents(total));
    close(parts.reduce((sum, part) => sum + part.span.width, 0), cents(most) === 0 ? 0 : 100);
  }
  assert.equal(exampleCosts({ regular: 500, overtime: 500, mileage: 0, fairnessPercent: 0 }).total, "$4,500.00", "Thousands are grouped, as everywhere in the portal");
  assert.ok(exampleCosts({ regular: 0, overtime: 0, mileage: 0, fairnessPercent: 0 }).parts.every(part => part.span.width === 0), "Free work has no bar, not a broken one");
});

test("a drive's buffer is the scheduler's: the share rounded up to a whole minute, then the minutes added to every drive", () => {
  const drive = exampleDrive(20, 5);
  assert.deepEqual([drive.line, drive.drive, drive.buffer, drive.extra], ["A 20 min drive is planned as 29 min.", "20 min", "4 min", "5 min"]);
  close(drive.spans.drive.width + drive.spans.buffer.width + drive.spans.extra.width, 100);
  assert.equal(exampleDrive(0, 0).line, "A 20 min drive is planned as 20 min.");
  assert.equal(exampleDrive(0.01, 0).buffer, "1 min", "A started minute counts");
  assert.equal(exampleDrive(2.5, 0).buffer, "1 min");
  assert.equal(exampleDrive(100, 120).line, "A 20 min drive is planned as 160 min.");
});

test("the arrival buffer is the scheduler's, on the values its own test holds (ArrivalBufferApiTest)", () => {
  const buffer = { percent: 25, atLeast: 15, atMost: 60 };
  assert.deepEqual([60, 120, 240, 480, 20, 70].map(minutes => heldMinutes(minutes, buffer)), [15, 30, 60, 60, 10, 17]);
  assert.equal(heldMinutes(240, { percent: 25, atLeast: 0, atMost: 0 }), 0, "A largest buffer of 0 is off, whatever the share");
});

test("the arrival example follows the arrival window and says when the whole window is used", () => {
  const plain = (text: string) => text.replaceAll("\u00a0", " "), buffer = { percent: 25, atLeast: 15, atMost: 60 };
  const four = exampleArrival(4, buffer);
  assert.deepEqual([four.line, four.told, plain(four.planned), four.kept, four.start, four.end], ["The last 60 min of a 4 hour window stay free.", "8 AM to 12 PM", "Arrives by 11 AM", 25, "8 AM", "12 PM"]);
  assert.equal(plain(exampleArrival(1, buffer).planned), "Arrives by 8:45 AM");
  assert.equal(exampleArrival(8, buffer).line, "The last 60 min of an 8 hour window stay free.");
  const off = exampleArrival(2, { percent: 25, atLeast: 0, atMost: 0 });
  assert.deepEqual([off.line, plain(off.planned), off.kept], ["The whole 2 hour window is used.", "Arrives by 10 AM", 0]);
});

test("the search time bar is as long as the limit, and marks what goes past it", () => {
  const inside = exampleSearch(60, 30, 240);
  assert.deepEqual([inside.together, inside.over, inside.optimization, inside.fairness, inside.past.width], [90, false, { left: 0, width: 25 }, { left: 25, width: 12.5 }, 0]);
  assert.equal(exampleSearch(240, 0, 240).over, false, "The limit itself is allowed");
  const past = exampleSearch(200, 120, 240);
  assert.deepEqual([past.together, past.over, past.past], [320, true, { left: 75, width: 25 }]);
  close(past.optimization.width + past.fairness.width, 100);
});
