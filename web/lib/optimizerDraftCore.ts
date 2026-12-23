import { DAILY_SEARCHES, MAX_ARRIVAL_BUFFER_MINUTES, MAX_ARRIVAL_BUFFER_PERCENT, MAX_HORIZON_WEEKDAYS, MAX_HOURLY_RATE, MAX_MILEAGE_RATE, MAX_OFFERS,
  MAX_REGULAR_WINDOW_THRESHOLD, MAX_SEARCH_SECONDS, MAX_TRAVEL_BUFFER_MINUTES, MAX_WINDOW_HOURS, MIN_COST_SEARCH_SECONDS, type BookingSettingsInput,
  type DailySearch, type RoutingSettingsInput } from "./clientSettings";
import { MAX_FULL_PERCENT, MAX_LEAD_WEEKDAYS, MIN_FULL_PERCENT, MIN_LEAD_WEEKDAYS, type HorizonMode } from "./bookingHorizonCore";

/**
 * What is typed on the Booking and Routing and Costs tabs of Optimizer Settings, and what it means: the value a field's
 * text stands for, what is wrong with it, what changed from the saved settings, and what a save sends. A field that is
 * blank or not valid stays so: it is never read as some other number. Pure, so it is tested without a browser.
 */

interface NumberRule {
  label: string; min: number; max: number;
  /** Decimal places the settings keep; 0 is a whole number. */
  places: 0 | 2 | 4;
  /** What the number counts, as it stands beside it; `$` is written before it instead. */
  unit: "hours" | "windows" | "weekdays" | "%" | "min" | "s" | "$" | "";
}

const NUMBERS = {
  offerLimit: { label: "Offers per Search", min: 1, max: MAX_OFFERS, places: 0, unit: "" },
  windowHours: { label: "Arrival Window", min: 1, max: MAX_WINDOW_HOURS, places: 0, unit: "hours" },
  regularWindowThreshold: { label: "Window Threshold", min: 0, max: MAX_REGULAR_WINDOW_THRESHOLD, places: 0, unit: "windows" },
  bookingHorizonWeekdays: { label: "Horizon Length", min: 1, max: MAX_HORIZON_WEEKDAYS, places: 0, unit: "weekdays" },
  horizonFullPercent: { label: "Booked Out At", min: MIN_FULL_PERCENT, max: MAX_FULL_PERCENT, places: 0, unit: "%" },
  horizonLeadWeekdays: { label: "Weekdays Added", min: MIN_LEAD_WEEKDAYS, max: MAX_LEAD_WEEKDAYS, places: 0, unit: "weekdays" },
  regularHourly: { label: "Regular Pay", min: 0, max: MAX_HOURLY_RATE, places: 4, unit: "$" },
  overtimeHourly: { label: "Overtime Pay", min: 0, max: MAX_HOURLY_RATE, places: 4, unit: "$" },
  mileagePerMile: { label: "Mileage", min: 0, max: MAX_MILEAGE_RATE, places: 4, unit: "$" },
  fairnessBudgetPercent: { label: "Fairness Budget", min: 0, max: 100, places: 2, unit: "%" },
  travelBufferPercent: { label: "Travel Buffer", min: 0, max: 100, places: 2, unit: "%" },
  travelBufferMinutes: { label: "Plus per Drive", min: 0, max: MAX_TRAVEL_BUFFER_MINUTES, places: 0, unit: "min" },
  arrivalBufferPercent: { label: "Arrival Buffer", min: 0, max: MAX_ARRIVAL_BUFFER_PERCENT, places: 0, unit: "%" },
  arrivalBufferMinMinutes: { label: "At Least", min: 0, max: MAX_ARRIVAL_BUFFER_MINUTES, places: 0, unit: "min" },
  arrivalBufferMaxMinutes: { label: "At Most", min: 0, max: MAX_ARRIVAL_BUFFER_MINUTES, places: 0, unit: "min" },
  costSearchSeconds: { label: "Optimization Time", min: MIN_COST_SEARCH_SECONDS, max: MAX_SEARCH_SECONDS, places: 0, unit: "s" },
  fairnessSearchSeconds: { label: "Fairness Time", min: 0, max: MAX_SEARCH_SECONDS, places: 0, unit: "s" },
  // 0 is off, which the settings keep as null: every search spends its whole time.
  unimprovedSearchSeconds: { label: "Early Stopping", min: 0, max: MAX_SEARCH_SECONDS, places: 0, unit: "s" },
} as const satisfies Record<string, NumberRule>;
export type NumberKey = keyof typeof NUMBERS;

type BookingNumber = "offerLimit" | "windowHours" | "regularWindowThreshold" | "bookingHorizonWeekdays" | "horizonFullPercent" | "horizonLeadWeekdays";
type RoutingNumber = Exclude<NumberKey, BookingNumber>;
export type BookingKey = BookingNumber | "horizonMode";
export type RoutingKey = RoutingNumber | "dailySearch";
/** `""` is a choice nobody has made yet: a client's first settings, or a dynamic horizon's values on a fixed one. */
export type BookingDraft = Record<BookingNumber, string> & { horizonMode: HorizonMode | "" };
export type RoutingDraft = Record<RoutingNumber, string> & { dailySearch: DailySearch | "" };

export const HORIZON_LABELS: Readonly<Record<HorizonMode, string>> = { FIXED: "Fixed", DYNAMIC: "Dynamic" };
export const SEARCH_LABELS: Readonly<Record<DailySearch, string>> = { TABU_KOPT: "Tabu + K Opt", TABU: "Tabu", TABU_KOPT_SIZE_3: "Short Tabu" };
export const SEARCH_OPTIONS = DAILY_SEARCHES.map(value => ({ value, label: SEARCH_LABELS[value] }));

const ROUTING_KEYS: readonly RoutingKey[] = ["regularHourly", "overtimeHourly", "mileagePerMile", "fairnessBudgetPercent", "travelBufferPercent", "travelBufferMinutes",
  "arrivalBufferPercent", "arrivalBufferMinMinutes", "arrivalBufferMaxMinutes", "dailySearch", "costSearchSeconds", "fairnessSearchSeconds", "unimprovedSearchSeconds"];

/** The booking settings the page shows for a horizon mode, in their order. What a mode hides is no part of the draft. */
export function bookingKeys(mode: HorizonMode | ""): readonly BookingKey[] {
  const always: readonly BookingKey[] = ["offerLimit", "windowHours", "regularWindowThreshold", "horizonMode"];
  if (mode === "") return always;
  return mode === "FIXED" ? [...always, "bookingHorizonWeekdays"] : [...always, "horizonFullPercent", "horizonLeadWeekdays", "bookingHorizonWeekdays"];
}

/** What a field is called. One stored number is the length of a fixed horizon and the limit of a dynamic one. */
export function numberLabel(key: NumberKey, mode: HorizonMode | "" = ""): string {
  return key === "bookingHorizonWeekdays" && mode === "DYNAMIC" ? "Longest Horizon" : NUMBERS[key].label;
}

/** The unit beside a number: "1 weekday", "2 weekdays". */
export function unitOf(key: NumberKey, text: string): string {
  const unit: NumberRule["unit"] = NUMBERS[key].unit;
  if (unit === "$") return key === "mileagePerMile" ? "per mile" : "per hour";
  return text.trim() === "1" && (unit === "hours" || unit === "windows" || unit === "weekdays") ? unit.slice(0, -1) : unit;
}

/** The number a field's text writes, whatever the field allows; null when it is blank or no number. */
function numberIn(key: NumberKey, text: string): { value: number; places: number } | null {
  const plain = text.trim().replace(/^\$\s*/, "");
  if (!(NUMBERS[key].places === 0 ? /^\d+$/ : /^(\d+(\.\d*)?|\.\d+)$/).test(plain)) return null;
  return { value: Number(plain), places: (plain.split(".")[1] ?? "").replace(/0+$/, "").length };
}

/** The value a field's text stands for, or null when it is blank or the field may not hold it. */
export function readNumber(key: NumberKey, text: string): number | null {
  const rule = NUMBERS[key], read = numberIn(key, text);
  return read === null || read.places > rule.places || read.value < rule.min || read.value > rule.max ? null : read.value;
}

/** What is wrong with a tab, in a sentence, and the field it is about. */
export interface DraftProblem { key: BookingKey | RoutingKey; text: string }

function numberProblem(key: NumberKey, text: string, label: string): string | null {
  if (readNumber(key, text) !== null) return null;
  const rule = NUMBERS[key], read = numberIn(key, text);
  return read !== null && read.value >= rule.min && read.value <= rule.max ? `${label} can have at most ${rule.places} decimal places.`
    : `${label} must be ${rule.min} to ${rule.max}.`;
}

const isNumber = (key: BookingKey | RoutingKey): key is NumberKey => key !== "horizonMode" && key !== "dailySearch";
const blank = (text: string) => text.trim() === "";

/** The first thing wrong with the booking settings. A client's first settings may still have blanks, which are not wrong. */
export function bookingProblem(draft: BookingDraft, first: boolean): DraftProblem | null {
  for (const key of bookingKeys(draft.horizonMode)) {
    if (!isNumber(key) || (first && blank(draft[key]))) continue;
    const text = numberProblem(key, draft[key], numberLabel(key, draft.horizonMode));
    if (text !== null) return { key, text };
  }
  return null;
}

export function routingProblem(draft: RoutingDraft, first: boolean): DraftProblem | null {
  for (const key of ROUTING_KEYS) {
    if (!isNumber(key) || (first && blank(draft[key]))) continue;
    const text = numberProblem(key, draft[key], numberLabel(key));
    if (text !== null) return { key, text };
  }
  const { arrivalBufferMinMinutes: least, arrivalBufferMaxMinutes: most, costSearchSeconds: optimize, fairnessSearchSeconds: fairness, unimprovedSearchSeconds: stop } = routingNumbers(draft);
  if (least !== null && most !== null && least > most) return { key: "arrivalBufferMinMinutes", text: "The smallest arrival buffer must not be over the largest." };
  if (optimize !== null && fairness !== null && optimize + fairness > MAX_SEARCH_SECONDS)
    return { key: "fairnessSearchSeconds", text: `Optimization and fairness time together must be at most ${MAX_SEARCH_SECONDS} seconds.` };
  if (optimize !== null && stop !== null && stop > optimize) return { key: "unimprovedSearchSeconds", text: "Early stopping must be at most the optimization time." };
  return null;
}

/** Whether a client's first settings still have something to fill in. */
export function bookingMissing(draft: BookingDraft): boolean {
  return draft.horizonMode === "" || bookingKeys(draft.horizonMode).some(key => blank(draft[key]));
}
export function routingMissing(draft: RoutingDraft): boolean {
  return ROUTING_KEYS.some(key => blank(draft[key]));
}

/** What a field's text counts as when drafts are compared: "32" and "32.00" are the same pay. */
const counted = (key: BookingKey | RoutingKey, text: string): string | number => isNumber(key) ? readNumber(key, text) ?? text.trim() : text;

/** The part of a draft that counts: what its mode hides is left out, so hidden text is never an unsaved change. */
export function countedBooking(draft: BookingDraft) {
  return bookingKeys(draft.horizonMode).map(key => [key, counted(key, draft[key])]);
}
export function countedRouting(draft: RoutingDraft) {
  return ROUTING_KEYS.map(key => [key, counted(key, draft[key])]);
}

export function changedBooking(draft: BookingDraft, saved: BookingDraft): BookingKey[] {
  return bookingKeys(draft.horizonMode).filter(key => counted(key, draft[key]) !== counted(key, saved[key]));
}
export function changedRouting(draft: RoutingDraft, saved: RoutingDraft): RoutingKey[] {
  return ROUTING_KEYS.filter(key => counted(key, draft[key]) !== counted(key, saved[key]));
}

/** A saved value as the note under its changed field names it, "Was 10 weekdays"; null when nothing was saved. */
export function wasText(key: NumberKey, saved: string): string | null {
  if (blank(saved)) return null;
  const unit: NumberRule["unit"] = NUMBERS[key].unit;
  return `Was ${unit === "$" ? `$${saved}` : unit === "%" ? `${saved}%` : unit === "" ? saved : `${saved} ${unitOf(key, saved)}`}`;
}

/** An exact amount with its cents: "32" is "32.00", and "0.6725" keeps every digit. */
export function dollarsText(amount: string): string {
  const [whole = "0", cents = ""] = amount.split(".");
  return `${whole}.${cents.padEnd(2, "0")}`;
}

/** The page's text for a client's saved booking settings, or blank fields for a client that has none. */
export function bookingDraftOf(saved: BookingSettingsInput | null): BookingDraft {
  if (saved === null) return { offerLimit: "", windowHours: "", regularWindowThreshold: "", horizonMode: "", bookingHorizonWeekdays: "", horizonFullPercent: "", horizonLeadWeekdays: "" };
  const chosen = (value: number | null) => value === null ? "" : String(value);
  return { offerLimit: String(saved.offerLimit), windowHours: String(saved.windowHours), regularWindowThreshold: String(saved.regularWindowThreshold), horizonMode: saved.horizonMode,
    bookingHorizonWeekdays: String(saved.bookingHorizonWeekdays), horizonFullPercent: chosen(saved.horizonFullPercent), horizonLeadWeekdays: chosen(saved.horizonLeadWeekdays) };
}

/** A client without settings starts from the owner's arrival buffer, the one existing clients were given, and no early stopping. */
export function routingDraftOf(saved: RoutingSettingsInput | null): RoutingDraft {
  if (saved === null) return { regularHourly: "", overtimeHourly: "", mileagePerMile: "", fairnessBudgetPercent: "", travelBufferPercent: "", travelBufferMinutes: "",
    arrivalBufferPercent: "25", arrivalBufferMinMinutes: "15", arrivalBufferMaxMinutes: "60", dailySearch: "", costSearchSeconds: "", fairnessSearchSeconds: "", unimprovedSearchSeconds: "0" };
  return { regularHourly: dollarsText(saved.regularHourly), overtimeHourly: dollarsText(saved.overtimeHourly), mileagePerMile: dollarsText(saved.mileagePerMile),
    fairnessBudgetPercent: saved.fairnessBudgetPercent, travelBufferPercent: saved.travelBufferPercent, travelBufferMinutes: String(saved.travelBufferMinutes),
    arrivalBufferPercent: String(saved.arrivalBufferPercent), arrivalBufferMinMinutes: String(saved.arrivalBufferMinMinutes), arrivalBufferMaxMinutes: String(saved.arrivalBufferMaxMinutes),
    dailySearch: saved.dailySearch, costSearchSeconds: String(saved.costSearchSeconds), fairnessSearchSeconds: String(saved.fairnessSearchSeconds),
    unimprovedSearchSeconds: String(saved.unimprovedSearchSeconds ?? 0) };
}

function routingNumbers(draft: RoutingDraft): Record<RoutingNumber, number | null> {
  const at = (key: RoutingNumber) => readNumber(key, draft[key]);
  return { regularHourly: at("regularHourly"), overtimeHourly: at("overtimeHourly"), mileagePerMile: at("mileagePerMile"), fairnessBudgetPercent: at("fairnessBudgetPercent"),
    travelBufferPercent: at("travelBufferPercent"), travelBufferMinutes: at("travelBufferMinutes"), arrivalBufferPercent: at("arrivalBufferPercent"),
    arrivalBufferMinMinutes: at("arrivalBufferMinMinutes"), arrivalBufferMaxMinutes: at("arrivalBufferMaxMinutes"), costSearchSeconds: at("costSearchSeconds"),
    fairnessSearchSeconds: at("fairnessSearchSeconds"), unimprovedSearchSeconds: at("unimprovedSearchSeconds") };
}

/** The value an example draws for a field: what is typed, or while that is not valid, what is saved; null with neither. */
export function shownNumber(key: NumberKey, text: string, saved: string): number | null {
  return readNumber(key, text) ?? readNumber(key, saved);
}

/**
 * The booking settings a save sends, or null while the draft has a problem or a blank. A fixed horizon sends the dynamic
 * values as they were saved, so text left in the fields it hides is never stored.
 */
export function bookingInputOf(draft: BookingDraft, saved: BookingDraft): BookingSettingsInput | null {
  const fixed = draft.horizonMode === "FIXED", rule = fixed ? saved : draft;
  const offerLimit = readNumber("offerLimit", draft.offerLimit), windowHours = readNumber("windowHours", draft.windowHours),
    regularWindowThreshold = readNumber("regularWindowThreshold", draft.regularWindowThreshold), bookingHorizonWeekdays = readNumber("bookingHorizonWeekdays", draft.bookingHorizonWeekdays),
    horizonLeadWeekdays = readNumber("horizonLeadWeekdays", rule.horizonLeadWeekdays), horizonFullPercent = readNumber("horizonFullPercent", rule.horizonFullPercent);
  if (offerLimit === null || windowHours === null || regularWindowThreshold === null || bookingHorizonWeekdays === null || draft.horizonMode === "") return null;
  if (!fixed && (horizonLeadWeekdays === null || horizonFullPercent === null)) return null;
  return { offerLimit, windowHours, regularWindowThreshold, horizonMode: draft.horizonMode, bookingHorizonWeekdays, horizonLeadWeekdays, horizonFullPercent };
}

/** The routing settings a save sends, or null while the draft has a problem or a blank. Early stopping of 0 is off. */
export function routingInputOf(draft: RoutingDraft): RoutingSettingsInput | null {
  const of = routingNumbers(draft);
  if (draft.dailySearch === "" || routingProblem(draft, false) !== null || of.regularHourly === null || of.overtimeHourly === null || of.mileagePerMile === null
    || of.fairnessBudgetPercent === null || of.travelBufferPercent === null || of.travelBufferMinutes === null || of.arrivalBufferPercent === null || of.arrivalBufferMinMinutes === null
    || of.arrivalBufferMaxMinutes === null || of.costSearchSeconds === null || of.fairnessSearchSeconds === null || of.unimprovedSearchSeconds === null) return null;
  return { regularHourly: String(of.regularHourly), overtimeHourly: String(of.overtimeHourly), mileagePerMile: String(of.mileagePerMile), fairnessBudgetPercent: String(of.fairnessBudgetPercent),
    travelBufferPercent: String(of.travelBufferPercent), travelBufferMinutes: of.travelBufferMinutes, arrivalBufferPercent: of.arrivalBufferPercent,
    arrivalBufferMinMinutes: of.arrivalBufferMinMinutes, arrivalBufferMaxMinutes: of.arrivalBufferMaxMinutes, dailySearch: draft.dailySearch, costSearchSeconds: of.costSearchSeconds,
    fairnessSearchSeconds: of.fairnessSearchSeconds, unimprovedSearchSeconds: of.unimprovedSearchSeconds === 0 ? null : of.unimprovedSearchSeconds };
}
