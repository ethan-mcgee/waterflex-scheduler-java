import { money } from "./moneyCore";
import { addCalendarDays } from "./date";
import { bufferedMinutes } from "./apiScheduleDriveCore";
import { dayOfWeek } from "./technicianAvailability";
import type { HorizonMode } from "./bookingHorizonCore";

/**
 * The made-up examples beside the settings on the Optimizer Settings page: what a search offers, how far ahead customers
 * can book, what a day costs, and what the buffers and search times come to. Each follows the settings as they are typed.
 * They show what a setting does and never the client's own schedule (owner's decision, 2026-12-23), so their fills,
 * miles and hours are fixed here; the rules applied to them are the scheduler's and the booking horizon's own.
 */

const DAY_START_HOUR = 8, DAY_END_HOUR = 17;
const DAY_HOURS = DAY_END_HOUR - DAY_START_HOUR;

/** An hour of the day as the examples write it: "8 AM", "12 PM". */
export function hourText(hour: number): string {
  return `${hour % 12 || 12} ${hour % 24 < 12 ? "AM" : "PM"}`;
}
/** Minutes after midnight, with the minutes only when there are some: "11 AM", "10:45 AM". */
export function clockText(minute: number): string {
  const rest = minute % 60, hour = Math.floor(minute / 60);
  return rest === 0 ? hourText(hour) : `${hour % 12 || 12}:${String(rest).padStart(2, "0")} ${hour % 24 < 12 ? "AM" : "PM"}`;
}

/** Where something stands on a scale, in percent of its length. */
export interface Span { left: number; width: number }

export interface ExampleOffer extends Span { name: string; hours: string; /** An hour is too short for its text, which stands on this side of it instead. */ beside: "left" | "right" | null }

/** Arrival windows a customer might be offered in one search, spread over an 8 AM to 5 PM day. */
export function exampleOffers(offers: number, windowHours: number): ExampleOffer[] {
  const free = DAY_HOURS - windowHours;
  return [free, 0, Math.round(free * 0.3), Math.ceil(free * 0.7)].slice(0, offers).map((offset, index) => {
    const start = DAY_START_HOUR + offset, end = start + windowHours, beside = windowHours > 1 ? null : offset === free ? "left" : "right";
    return { name: `Offer ${index + 1}`, hours: `${hourText(start)} to ${hourText(end)}`, left: offset / DAY_HOURS * 100, width: windowHours / DAY_HOURS * 100, beside };
  });
}

/** The marks under the offers. */
export const OFFER_SCALE = [DAY_START_HOUR, 12, DAY_END_HOUR].map(hour => ({ at: (hour - DAY_START_HOUR) / DAY_HOURS * 100, text: hourText(hour) }));

const hourWindow = (hours: number) => `${hours === 8 ? "an" : "a"} ${hours} hour`;

export function offersLine(offers: number, windowHours: number): string {
  return offers === 1 ? `1 appointment to choose from, with ${hourWindow(windowHours)} arrival window.`
    : `${offers} appointments to choose from, each with ${hourWindow(windowHours)} arrival window.`;
}

/** How full each weekday from tomorrow is, in percent, on three made-up schedules. Steady is the calendar's. */
const STEADY = [95, 90, 55, 85, 40, 25, 15, 10, 5, 0, 0, 0, 0, 0, 0];
const SCHEDULES = [
  { name: "Quiet Schedule", fill: [35, 20, 15, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { name: "Steady Schedule", fill: STEADY },
  { name: "Busy Schedule", fill: [100, 99, 98, 97, 96, 95, 94, 92, 91, 45, 30, 20, 10, 5, 0] },
] as const;
/** Colors the example's booked out days on a fixed horizon whose client never chose when a day counts as booked out. */
const EXAMPLE_FULL_PERCENT = 80;

/** What a horizon is chosen by; `weekdays` is a fixed horizon's length and the furthest a dynamic one reaches. */
export interface ExampleHorizon { mode: HorizonMode; weekdays: number; leadWeekdays: number | null; fullPercent: number | null }

/**
 * A weekday of an example: `booked` out or `open` to book, `added` by a dynamic horizon past the last booked out one,
 * `later` when a dynamic horizon may still reach it, or `beyond` every horizon the settings allow.
 */
export type ExampleKind = "booked" | "open" | "added" | "later" | "beyond";

interface Reach { end: number; kinds: ExampleKind[]; lastFull: number }

/** The rule of lib/bookingHorizonCore.ts on a made-up fill, or null for a dynamic horizon whose rule is not chosen yet. */
function reach(fill: readonly number[], { mode, weekdays, leadWeekdays, fullPercent }: ExampleHorizon): Reach | null {
  if (mode === "DYNAMIC" && (leadWeekdays === null || fullPercent === null)) return null;
  const full = fullPercent ?? EXAMPLE_FULL_PERCENT, lastFull = fill.findLastIndex((percent, index) => index < weekdays && percent >= full);
  const end = mode === "DYNAMIC" && leadWeekdays !== null ? Math.min(weekdays, lastFull + 1 + leadWeekdays) : weekdays;
  return { end, lastFull, kinds: fill.map((percent, index) => index >= weekdays ? "beyond" : index >= end ? "later" : percent >= full ? "booked"
    : mode === "DYNAMIC" && index > lastFull ? "added" : "open") };
}

const weekdaysText = (count: number) => `${count} weekday${count === 1 ? "" : "s"}`;

/** A schedule's days in a row of boxes; `days` is null, and every box plain, until the horizon's rule is chosen. */
export interface ExampleStrip { name: string; days: string | null; boxes: ExampleKind[] }

/** What a horizon opens on the three schedules, which is how a fixed and a dynamic one differ. */
export function exampleStrips(horizon: ExampleHorizon): ExampleStrip[] {
  const boxes = Math.max(10, horizon.weekdays);
  return SCHEDULES.map(({ name, fill }) => {
    const on = reach(fill, horizon);
    return on === null ? { name, days: null, boxes: Array.from({ length: boxes }, () => "beyond") } : { name, days: weekdaysText(on.end), boxes: on.kinds.slice(0, boxes) };
  });
}

export interface ExampleDate {
  date: string; day: number; today: boolean;
  /** `off` is a day the horizon never counts: today, days gone by and weekends. */
  kind: ExampleKind | "off";
  /** How full the example is that day, for a day customers can see. */
  percent: number | null;
  /** For an added day, which one it is, from 1. */
  added: number;
}

export interface ExampleCalendar { weeks: ExampleDate[][]; line: string }

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A date as the examples say it, without its month: "Wednesday the 6th". */
export function dayText(date: string): string {
  const day = Number(date.slice(8)), name = DAY_NAMES[dayOfWeek(date)];
  if (name === undefined) throw new Error(`No weekday for ${date}`);
  const ending = day % 100 > 10 && day % 100 < 14 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th";
  return `${name} the ${day}${ending}`;
}

/** The weeks the calendar shows at least, so a short horizon still reads as one. */
const FEWEST_WEEKS = 3;

/**
 * The steady schedule on a calendar from `today`'s week to the furthest day the settings allow, so changing between a
 * fixed and a dynamic horizon never adds or takes away a week. Null until a dynamic horizon's rule is chosen.
 */
export function exampleCalendar(today: string, horizon: ExampleHorizon): ExampleCalendar | null {
  const on = reach(STEADY, horizon);
  if (on === null) return null;
  const weekday = (date: string) => { const day = dayOfWeek(date); return day > 0 && day < 6; };
  const ahead: string[] = [];
  for (let date = addCalendarDays(today, 1); ahead.length < STEADY.length; date = addCalendarDays(date, 1)) if (weekday(date)) ahead.push(date);
  const sunday = addCalendarDays(today, -dayOfWeek(today)), furthest = ahead[horizon.weekdays - 1], last = ahead[on.end - 1];
  if (furthest === undefined || last === undefined) throw new Error(`No example day ${horizon.weekdays} weekdays ahead`);
  const weeks: ExampleDate[][] = [];
  for (let start = sunday; weeks.length < FEWEST_WEEKS || start <= furthest; start = addCalendarDays(start, 7))
    weeks.push(Array.from({ length: 7 }, (_, offset) => {
      const date = addCalendarDays(start, offset), index = ahead.indexOf(date), day = Number(date.slice(8));
      const kind = on.kinds[index], percent = STEADY[index];
      // A weekday past the last one the example fills is as far off as the ones beyond the horizon.
      if (kind === undefined || percent === undefined) return { date, day, today: date === today, kind: date > today && weekday(date) ? "beyond" : "off", percent: null, added: 0 };
      return { date, day, today: false, kind, percent: index < on.end ? percent : null, added: kind === "added" ? index - on.lastFull : 0 };
    }));
  return { weeks, line: `With this example schedule, customers can book through ${dayText(last)}.` };
}

/** A rate with every digit the settings keep, and always its cents: "$32.00", "$0.6725". */
const rateText = (dollars: number) => `$${dollars.toFixed(4).replace(/0{1,2}$/, "")}`;

export interface CostPart { key: "regular" | "overtime" | "mileage" | "fairness"; name: string; rate: string; cost: string; span: Span }
export interface ExampleCosts { total: string; most: string; parts: CostPart[] }

const EXAMPLE_REGULAR_HOURS = 8, EXAMPLE_OVERTIME_HOURS = 1, EXAMPLE_MILES = 60;

/**
 * A day of 8 regular hours, 1 overtime hour and 60 miles. The parts are rounded to cents before they are added, so what
 * is shown always adds up.
 */
export function exampleCosts(costs: { regular: number; overtime: number; mileage: number; fairnessPercent: number }): ExampleCosts {
  const regular = Math.round(EXAMPLE_REGULAR_HOURS * costs.regular * 100), overtime = Math.round(EXAMPLE_OVERTIME_HOURS * costs.overtime * 100),
    mileage = Math.round(EXAMPLE_MILES * costs.mileage * 100), total = regular + overtime + mileage, fairness = Math.round(total * costs.fairnessPercent / 100), most = total + fairness;
  const parts = [
    { key: "regular", name: "Regular Pay", rate: `${EXAMPLE_REGULAR_HOURS} h at ${rateText(costs.regular)}`, cents: regular, cost: money(regular) },
    { key: "overtime", name: "Overtime Pay", rate: `${EXAMPLE_OVERTIME_HOURS} h at ${rateText(costs.overtime)}`, cents: overtime, cost: money(overtime) },
    { key: "mileage", name: "Mileage", rate: `${EXAMPLE_MILES} mi at ${rateText(costs.mileage)}`, cents: mileage, cost: money(mileage) },
    { key: "fairness", name: "Fairness", rate: `at most ${costs.fairnessPercent}% more`, cents: fairness, cost: `+${money(fairness)}` },
  ] as const;
  let before = 0;
  return { total: money(total), most: money(most), parts: parts.map(({ cents, ...part }) => {
    const span = most === 0 ? { left: 0, width: 0 } : { left: before / most * 100, width: cents / most * 100 };
    before += cents;
    return { ...part, span };
  }) };
}

export interface ExampleDrive { line: string; drive: string; buffer: string; extra: string; spans: { drive: Span; buffer: Span; extra: Span } }

const EXAMPLE_DRIVE_MINUTES = 20;

/** A 20 minute drive with the travel buffer, rounded as the scheduler rounds it. `percent` has at most two decimal places. */
export function exampleDrive(percent: number, extraMinutes: number): ExampleDrive {
  const planned = bufferedMinutes(EXAMPLE_DRIVE_MINUTES * 60, (Math.round(percent * 100) / 10_000).toFixed(4), extraMinutes);
  const buffer = planned - extraMinutes - EXAMPLE_DRIVE_MINUTES, share = (minutes: number) => minutes / planned * 100;
  return { line: `A ${EXAMPLE_DRIVE_MINUTES} min drive is planned as ${planned} min.`, drive: `${EXAMPLE_DRIVE_MINUTES} min`, buffer: `${buffer} min`, extra: `${extraMinutes} min`, spans: {
    drive: { left: 0, width: share(EXAMPLE_DRIVE_MINUTES) }, buffer: { left: share(EXAMPLE_DRIVE_MINUTES), width: share(buffer) },
    extra: { left: share(EXAMPLE_DRIVE_MINUTES + buffer), width: share(extraMinutes) } } };
}

/**
 * How many minutes at the end of a window a plan keeps free: a share of the window, held between two bounds and never
 * more than half of it, in whole minutes rounded down (PlanFacts.ArrivalBuffer in the scheduler). A maximum of 0 is off.
 */
export function heldMinutes(windowMinutes: number, buffer: { percent: number; atLeast: number; atMost: number }): number {
  if (buffer.atMost === 0) return 0;
  return Math.min(Math.max(Math.floor(windowMinutes * buffer.percent / 100), buffer.atLeast), buffer.atMost, Math.floor(windowMinutes / 2));
}

export interface ExampleArrival { line: string; told: string; planned: string; kept: number; start: string; end: string }

/** A window that starts at 8 AM: what the customer is told, and by when the visit is planned to start. */
export function exampleArrival(windowHours: number, buffer: { percent: number; atLeast: number; atMost: number }): ExampleArrival {
  const length = windowHours * 60, held = heldMinutes(length, buffer), start = DAY_START_HOUR * 60, end = hourText(DAY_START_HOUR + windowHours);
  return { line: held === 0 ? `The whole ${windowHours} hour window is used.` : `The last ${held} min of ${hourWindow(windowHours)} window stay free.`,
    // A narrow bar breaks before the time, never inside it.
    told: `${hourText(DAY_START_HOUR)} to ${end}`, planned: `Arrives by ${clockText(start + length - held).replace(" ", "\u00a0")}`, kept: held / length * 100, start: hourText(DAY_START_HOUR), end };
}

export interface ExampleSearch { together: number; over: boolean; optimization: Span; fairness: Span; past: Span }

/** The two search times on a bar as long as the most they may come to, or as long as they are when they pass it. */
export function exampleSearch(optimization: number, fairness: number, limit: number): ExampleSearch {
  const together = optimization + fairness, length = Math.max(limit, together), share = (seconds: number) => seconds / length * 100;
  return { together, over: together > limit, optimization: { left: 0, width: share(optimization) }, fairness: { left: share(optimization), width: share(fairness) },
    past: { left: share(limit), width: share(Math.max(0, together - limit)) } };
}
