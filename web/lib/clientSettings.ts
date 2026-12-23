import { Prisma } from "@prisma/client";
import { z } from "zod";
import { HORIZON_MODES, MAX_FULL_PERCENT, MAX_LEAD_WEEKDAYS, MIN_FULL_PERCENT, MIN_LEAD_WEEKDAYS, type HorizonMode, type HorizonRule } from "./bookingHorizonCore";

/**
 * A client's booking and routing settings: what the portal sends as `rates`, `policy` (including the daily search method
 * and times, and the window threshold), `offerLimit`, `windowHours` and the booking horizon (fixed, or dynamic under a
 * cap) with every public API calculation for that client. Money and fractions stay exact decimals end to end.
 * Percentages are what people edit; the API takes fractions ("20" percent is "0.2").
 *
 * The settings page edits them in two sections, booking and routing, each saved on its own under its own version. A
 * client's first save holds both, since nothing can be booked or routed for it until every setting is known.
 */

/** Dollars with at most four decimal places, as the database stores them. */
const DOLLARS = /^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$/;
const dollars = z.string().trim().regex(DOLLARS, "Enter dollars, for example 30 or 0.67");
/** The scheduler's cost rate caps (spec 1.7.0): it prices these exactly in integer arithmetic. */
export const MAX_HOURLY_RATE = 500;
export const MAX_MILEAGE_RATE = 25;
/** At most `cap` dollars; a value that is not dollars at all fails the regex above and is never read as a number. */
const capped = (cap: number, message: string) => dollars.refine(value => !DOLLARS.test(value) || new Prisma.Decimal(value).lte(cap), message);
const hourly = capped(MAX_HOURLY_RATE, `An hourly rate is at most $${MAX_HOURLY_RATE}`);
const perMile = capped(MAX_MILEAGE_RATE, `A mileage rate is at most $${MAX_MILEAGE_RATE}`);
/** A percentage from 0 to 100 with at most two decimal places, so the fraction fits four places. */
const percent = z.string().trim().regex(/^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$/, "Enter a percentage, for example 20 or 2.5")
  .refine(value => new Prisma.Decimal(value).lte(100), "A percentage is at most 100");

/** The daily search methods a client may choose; the scheduler accepts exactly these. */
export const DAILY_SEARCHES = ["TABU_KOPT", "TABU", "TABU_KOPT_SIZE_3"] as const;
export const dailySearch = z.enum(DAILY_SEARCHES);
export type DailySearch = z.infer<typeof dailySearch>;
export const horizonMode = z.enum(HORIZON_MODES);
/** Cost and fairness search seconds together may be at most this, and the cost search is at least the minimum. */
export const MAX_SEARCH_SECONDS = 240;
export const MIN_COST_SEARCH_SECONDS = 5;
/** Every client's deadline for a booking search or confirm at the scheduler, in milliseconds: the latency target. */
export const BOOKING_DEADLINE_MS = 5000;
/** The scheduler's bound on the regular window threshold. */
export const MAX_REGULAR_WINDOW_THRESHOLD = 1000;
export const MAX_OFFERS = 4;
export const MAX_WINDOW_HOURS = 8;
export const MAX_HORIZON_WEEKDAYS = 15;
export const MAX_TRAVEL_BUFFER_MINUTES = 120;
/** The scheduler's bounds on the late-arrival buffer (spec 1.9.0): a share of each window, held between two minute bounds. */
export const MAX_ARRIVAL_BUFFER_PERCENT = 50;
export const MAX_ARRIVAL_BUFFER_MINUTES = 240;

const bookingFields = {
  offerLimit: z.int().min(1).max(MAX_OFFERS),
  windowHours: z.int().min(1).max(MAX_WINDOW_HOURS),
  regularWindowThreshold: z.int().min(0).max(MAX_REGULAR_WINDOW_THRESHOLD),
  horizonMode,
  bookingHorizonWeekdays: z.int().min(1).max(MAX_HORIZON_WEEKDAYS),
  // Null is a client on a fixed horizon that never chose them; the keys are required so that is never assumed.
  horizonLeadWeekdays: z.int().min(MIN_LEAD_WEEKDAYS).max(MAX_LEAD_WEEKDAYS).nullable(),
  horizonFullPercent: z.int().min(MIN_FULL_PERCENT).max(MAX_FULL_PERCENT).nullable(),
};
const routingFields = {
  regularHourly: hourly,
  overtimeHourly: hourly,
  mileagePerMile: perMile,
  fairnessBudgetPercent: percent,
  travelBufferPercent: percent,
  travelBufferMinutes: z.int().min(0).max(MAX_TRAVEL_BUFFER_MINUTES),
  arrivalBufferPercent: z.int().min(0).max(MAX_ARRIVAL_BUFFER_PERCENT),
  arrivalBufferMinMinutes: z.int().min(0).max(MAX_ARRIVAL_BUFFER_MINUTES),
  arrivalBufferMaxMinutes: z.int().min(0).max(MAX_ARRIVAL_BUFFER_MINUTES),
  dailySearch,
  costSearchSeconds: z.int().min(MIN_COST_SEARCH_SECONDS).max(MAX_SEARCH_SECONDS),
  fairnessSearchSeconds: z.int().min(0).max(MAX_SEARCH_SECONDS),
  // Null is the client's choice that every search spends its whole time; the key is required so it is never assumed.
  unimprovedSearchSeconds: z.int().min(1).max(MAX_SEARCH_SECONDS).nullable(),
};

/** The rules between a section's settings, for the section saved alone and for a first save, which holds both. */
function bookingRules(settings: { horizonMode: HorizonMode; horizonLeadWeekdays: number | null; horizonFullPercent: number | null }, context: z.RefinementCtx) {
  if (settings.horizonMode === "FIXED") return;
  for (const path of ["horizonLeadWeekdays", "horizonFullPercent"] as const)
    if (settings[path] === null) context.addIssue({ code: "custom", path: [path], message: "A dynamic horizon needs its weekdays added and its booked out share" });
}
function routingRules(settings: { costSearchSeconds: number; fairnessSearchSeconds: number; unimprovedSearchSeconds: number | null;
  arrivalBufferMinMinutes: number; arrivalBufferMaxMinutes: number }, context: z.RefinementCtx) {
  if (settings.costSearchSeconds + settings.fairnessSearchSeconds > MAX_SEARCH_SECONDS)
    context.addIssue({ code: "custom", path: ["fairnessSearchSeconds"], message: `Optimization and fairness time together must be at most ${MAX_SEARCH_SECONDS} seconds` });
  if (settings.unimprovedSearchSeconds !== null && settings.unimprovedSearchSeconds > settings.costSearchSeconds)
    context.addIssue({ code: "custom", path: ["unimprovedSearchSeconds"], message: "Early stopping must be at most the optimization time" });
  if (settings.arrivalBufferMinMinutes > settings.arrivalBufferMaxMinutes)
    context.addIssue({ code: "custom", path: ["arrivalBufferMinMinutes"], message: "The smallest arrival buffer must not be over the largest" });
}

export const bookingSettingsInput = z.object(bookingFields).strict().superRefine(bookingRules);
export const routingSettingsInput = z.object(routingFields).strict().superRefine(routingRules);
export type BookingSettingsInput = z.infer<typeof bookingSettingsInput>;
export type RoutingSettingsInput = z.infer<typeof routingSettingsInput>;
/** Every setting of a client, as its first save holds them. */
export const solverSettingsInput = z.object({ ...bookingFields, ...routingFields }).strict().superRefine(bookingRules).superRefine(routingRules);
export type SolverSettingsInput = z.infer<typeof solverSettingsInput>;

/** A save of one section carries the version it was edited from; a client without settings saves every one of them first. */
export const saveSolverSettings = z.discriminatedUnion("section", [
  z.object({ section: z.literal("booking"), expectedVersion: z.int().nonnegative(), settings: bookingSettingsInput }).strict(),
  z.object({ section: z.literal("routing"), expectedVersion: z.int().nonnegative(), settings: routingSettingsInput }).strict(),
  z.object({ section: z.literal("first"), settings: solverSettingsInput }).strict(),
]);
export type SaveSolverSettings = z.infer<typeof saveSolverSettings>;

/** Settings as stored. */
export interface StoredSolverSettings {
  regularHourly: Prisma.Decimal; overtimeHourly: Prisma.Decimal; mileagePerMile: Prisma.Decimal;
  travelBufferPct: Prisma.Decimal; travelBufferMinutes: number; fairnessBudget: Prisma.Decimal;
  /** The late-arrival buffer; a maximum of 0 is no buffer. */
  arrivalBufferPercent: number; arrivalBufferMinMinutes: number; arrivalBufferMaxMinutes: number;
  offerLimit: number; windowHours: number; bookingHorizonWeekdays: number;
  /** Stored as text under a CHECK constraint; validated with `horizonMode` before use. */
  horizonMode: string;
  /** Null when the client is on a fixed horizon and never chose them. */
  horizonLeadWeekdays: number | null; horizonFullPercent: number | null;
  /** Stored as text under a CHECK constraint; validated with `dailySearch` before use. */
  dailySearch: string; costSearchSeconds: number; fairnessSearchSeconds: number;
  /** Null: every daily search spends its whole time. */
  unimprovedSearchSeconds: number | null;
  regularWindowThreshold: number;
  bookingVersion: number; bookingSavedAt: Date; routingVersion: number; routingSavedAt: Date;
}

/**
 * The settings as the page shows them and as the portal answers a save: each section's settings, checked as a save checks
 * them, with its stored version and when it was last saved.
 */
const savedSection = { version: z.int().nonnegative(), savedAt: z.iso.datetime() };
export const bookingSettingsView = z.object({ settings: bookingSettingsInput, ...savedSection }).strict();
export const routingSettingsView = z.object({ settings: routingSettingsInput, ...savedSection }).strict();
export const solverSettingsView = z.object({ booking: bookingSettingsView, routing: routingSettingsView }).strict();
export type SolverSettingsView = z.infer<typeof solverSettingsView>;

/** The canonical decimal string the public API requires: no exponent, no trailing zeros, no trailing point. */
export function canonicalDecimal(value: Prisma.Decimal): string {
  if (!value.isFinite() || value.isNegative()) throw new Error(`Not a non-negative decimal: ${value.toString()}`);
  const fixed = value.toFixed();
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

/** The columns a section's settings are stored in. */
export function bookingColumns(input: BookingSettingsInput) {
  return {
    offerLimit: input.offerLimit,
    windowHours: input.windowHours,
    regularWindowThreshold: input.regularWindowThreshold,
    horizonMode: input.horizonMode,
    bookingHorizonWeekdays: input.bookingHorizonWeekdays,
    horizonLeadWeekdays: input.horizonLeadWeekdays,
    horizonFullPercent: input.horizonFullPercent,
  };
}

export function routingColumns(input: RoutingSettingsInput) {
  return {
    regularHourly: new Prisma.Decimal(input.regularHourly),
    overtimeHourly: new Prisma.Decimal(input.overtimeHourly),
    mileagePerMile: new Prisma.Decimal(input.mileagePerMile),
    fairnessBudget: new Prisma.Decimal(input.fairnessBudgetPercent).div(100),
    travelBufferPct: new Prisma.Decimal(input.travelBufferPercent).div(100),
    travelBufferMinutes: input.travelBufferMinutes,
    arrivalBufferPercent: input.arrivalBufferPercent,
    arrivalBufferMinMinutes: input.arrivalBufferMinMinutes,
    arrivalBufferMaxMinutes: input.arrivalBufferMaxMinutes,
    dailySearch: input.dailySearch,
    costSearchSeconds: input.costSearchSeconds,
    fairnessSearchSeconds: input.fairnessSearchSeconds,
    unimprovedSearchSeconds: input.unimprovedSearchSeconds,
  };
}

export function toStored(input: SolverSettingsInput) {
  return { ...bookingColumns(input), ...routingColumns(input) };
}

/** The stored search method, checked: a value outside the allowed set fails instead of being sent or shown. */
function storedSearch(stored: StoredSolverSettings): DailySearch {
  return dailySearch.parse(stored.dailySearch);
}

/** How a client's booking horizon is chosen: always the same weekdays, or by a rule that follows its schedule. */
export type StoredHorizon = { mode: "FIXED"; weekdays: number } | { mode: "DYNAMIC"; rule: HorizonRule };

/**
 * The client's booking horizon, checked: a stored mode outside the allowed set fails instead of being used, and so does a
 * dynamic horizon without its lead or full share, which the database refuses too.
 */
export function storedHorizon(stored: StoredSolverSettings): StoredHorizon {
  const mode = horizonMode.parse(stored.horizonMode);
  if (mode === "FIXED") return { mode, weekdays: stored.bookingHorizonWeekdays };
  if (stored.horizonLeadWeekdays === null || stored.horizonFullPercent === null) throw new Error("A dynamic booking horizon is stored without its lead weekdays or its full share");
  return { mode, rule: { capWeekdays: stored.bookingHorizonWeekdays, leadWeekdays: stored.horizonLeadWeekdays, fullPercent: stored.horizonFullPercent } };
}

export function bookingSettingsOf(stored: StoredSolverSettings): BookingSettingsInput {
  return {
    offerLimit: stored.offerLimit,
    windowHours: stored.windowHours,
    regularWindowThreshold: stored.regularWindowThreshold,
    horizonMode: horizonMode.parse(stored.horizonMode),
    bookingHorizonWeekdays: stored.bookingHorizonWeekdays,
    horizonLeadWeekdays: stored.horizonLeadWeekdays,
    horizonFullPercent: stored.horizonFullPercent,
  };
}

export function routingSettingsOf(stored: StoredSolverSettings): RoutingSettingsInput {
  return {
    regularHourly: canonicalDecimal(stored.regularHourly),
    overtimeHourly: canonicalDecimal(stored.overtimeHourly),
    mileagePerMile: canonicalDecimal(stored.mileagePerMile),
    fairnessBudgetPercent: canonicalDecimal(stored.fairnessBudget.mul(100)),
    travelBufferPercent: canonicalDecimal(stored.travelBufferPct.mul(100)),
    travelBufferMinutes: stored.travelBufferMinutes,
    arrivalBufferPercent: stored.arrivalBufferPercent,
    arrivalBufferMinMinutes: stored.arrivalBufferMinMinutes,
    arrivalBufferMaxMinutes: stored.arrivalBufferMaxMinutes,
    dailySearch: storedSearch(stored),
    costSearchSeconds: stored.costSearchSeconds,
    fairnessSearchSeconds: stored.fairnessSearchSeconds,
    unimprovedSearchSeconds: stored.unimprovedSearchSeconds,
  };
}

export function toView(stored: StoredSolverSettings): SolverSettingsView {
  return { booking: { settings: bookingSettingsOf(stored), version: stored.bookingVersion, savedAt: stored.bookingSavedAt.toISOString() },
    routing: { settings: routingSettingsOf(stored), version: stored.routingVersion, savedAt: stored.routingSavedAt.toISOString() } };
}

/** The public API's `Snapshot.rates` for this client. */
export function publicRates(stored: StoredSolverSettings) {
  return {
    regularHourly: canonicalDecimal(stored.regularHourly),
    overtimeHourly: canonicalDecimal(stored.overtimeHourly),
    mileagePerMile: canonicalDecimal(stored.mileagePerMile),
    travelBufferPct: canonicalDecimal(stored.travelBufferPct),
    travelBufferMinutes: stored.travelBufferMinutes,
    // Always sent: every client has a buffer setting, and a maximum of 0 is the client's own choice of none.
    arrivalBuffer: { percent: stored.arrivalBufferPercent, minMinutes: stored.arrivalBufferMinMinutes, maxMinutes: stored.arrivalBufferMaxMinutes },
  };
}

/** The public API's `Snapshot.policy` for this client: every policy rule, since the scheduler holds none. */
export function publicPolicy(stored: StoredSolverSettings) {
  return {
    fairnessBudget: canonicalDecimal(stored.fairnessBudget),
    dailySearch: storedSearch(stored),
    costSearchSeconds: stored.costSearchSeconds,
    fairnessSearchSeconds: stored.fairnessSearchSeconds,
    // Optional in the API: sent only when the client set a limit, so its absence means the whole time.
    ...(stored.unimprovedSearchSeconds === null ? {} : { unimprovedSearchSeconds: stored.unimprovedSearchSeconds }),
    bookingDeadlineMs: BOOKING_DEADLINE_MS,
    regularWindowThreshold: stored.regularWindowThreshold,
  };
}
