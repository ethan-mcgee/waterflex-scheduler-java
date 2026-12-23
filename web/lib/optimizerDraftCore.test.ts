import { test } from "node:test";
import assert from "node:assert/strict";
import { bookingSettingsInput, routingSettingsInput, type BookingSettingsInput, type RoutingSettingsInput } from "./clientSettings";
import { bookingDraftOf, bookingInputOf, bookingKeys, bookingMissing, bookingProblem, changedBooking, changedRouting, countedBooking, countedRouting, dollarsText, numberLabel, readNumber,
  routingDraftOf, routingInputOf, routingMissing, routingProblem, SEARCH_OPTIONS, shownNumber, unitOf, wasText, type BookingDraft, type NumberKey, type RoutingDraft } from "./optimizerDraftCore";
import { sameDraft, syncDraft } from "./syncedDraftCore";

const BOOKING: BookingSettingsInput = { offerLimit: 3, windowHours: 4, regularWindowThreshold: 2, horizonMode: "DYNAMIC", bookingHorizonWeekdays: 10, horizonLeadWeekdays: 2, horizonFullPercent: 80 };
const ROUTING: RoutingSettingsInput = { regularHourly: "32", overtimeHourly: "48", mileagePerMile: "0.6725", fairnessBudgetPercent: "2.5", travelBufferPercent: "20", travelBufferMinutes: 5,
  arrivalBufferPercent: 25, arrivalBufferMinMinutes: 15, arrivalBufferMaxMinutes: 60, dailySearch: "TABU_KOPT", costSearchSeconds: 60, fairnessSearchSeconds: 30, unimprovedSearchSeconds: 20 };
const booking = (typed: Partial<BookingDraft> = {}): BookingDraft => ({ ...bookingDraftOf(BOOKING), ...typed });
const routing = (typed: Partial<RoutingDraft> = {}): RoutingDraft => ({ ...routingDraftOf(ROUTING), ...typed });

test("a field's text is the number it writes, and anything else is no number at all", () => {
  assert.equal(readNumber("offerLimit", " 4 "), 4);
  assert.deepEqual(["32", "32.00", "$32", "$ 32.5", ".5", "7."].map(text => readNumber("regularHourly", text)), [32, 32, 32, 32.5, 0.5, 7]);
  for (const text of ["", " ", "four", "4x", "-1", "+1", "1e1", "0x2", "1,000", "2.5", "4.0", "5"]) assert.equal(readNumber("offerLimit", text), null, `"${text}"`);
  for (const text of ["", "$", ".", "1.2.3", "-5", "1e2", "500.01"]) assert.equal(readNumber("regularHourly", text), null, `"${text}"`);
  assert.equal(readNumber("regularHourly", "0.67250"), 0.6725, "A trailing zero is no further decimal place");
  assert.equal(readNumber("regularHourly", "0.67251"), null);
  assert.equal(readNumber("fairnessBudgetPercent", "2.55"), 2.55);
  assert.equal(readNumber("fairnessBudgetPercent", "2.555"), null);
});

test("each field allows exactly what the server's rules allow", () => {
  const limits = (key: NumberKey) => { const [min, max] = /must be (\d+) to (\d+)\.$/.exec((key in BOOKING ? bookingProblem(booking({ [key]: "99999" }), false) : routingProblem(routing({ [key]: "99999" }), false))?.text ?? "")?.slice(1).map(Number) ?? [];
    assert.ok(min !== undefined && max !== undefined, key); return { min, max }; };
  const bookingNumbers = ["offerLimit", "windowHours", "regularWindowThreshold", "bookingHorizonWeekdays", "horizonFullPercent", "horizonLeadWeekdays"] as const;
  for (const key of bookingNumbers) {
    const { min, max } = limits(key), allowed = (value: number) => bookingSettingsInput.safeParse({ ...BOOKING, [key]: value }).success;
    for (const value of [min - 1, min, max, max + 1]) assert.equal(readNumber(key, String(value)) !== null, allowed(value), `${key} ${value}`);
  }
  // Rates and percentages are sent as exact text, and early stopping of 0 as null.
  const roomy: RoutingSettingsInput = { ...ROUTING, arrivalBufferMinMinutes: 0, arrivalBufferMaxMinutes: 240, costSearchSeconds: 240, fairnessSearchSeconds: 0, unimprovedSearchSeconds: null };
  const text = new Set<NumberKey>(["regularHourly", "overtimeHourly", "mileagePerMile", "fairnessBudgetPercent", "travelBufferPercent"]);
  const routingNumbers = ["regularHourly", "overtimeHourly", "mileagePerMile", "fairnessBudgetPercent", "travelBufferPercent", "travelBufferMinutes", "arrivalBufferPercent", "arrivalBufferMinMinutes",
    "arrivalBufferMaxMinutes", "costSearchSeconds", "fairnessSearchSeconds", "unimprovedSearchSeconds"] as const;
  for (const key of routingNumbers) {
    const { min, max } = limits(key), others = key === "fairnessSearchSeconds" ? { ...roomy, costSearchSeconds: 5 } : key === "costSearchSeconds" ? { ...roomy, unimprovedSearchSeconds: null } : roomy;
    const allowed = (value: number) => routingSettingsInput.safeParse({ ...others, [key]: key === "unimprovedSearchSeconds" && value === 0 ? null : text.has(key) ? String(value) : value }).success;
    for (const value of key === "fairnessSearchSeconds" ? [min - 1, min, max + 1] : [min - 1, min, max, max + 1])
      assert.equal(readNumber(key, String(value)) !== null, allowed(value), `${key} ${value}`);
  }
});

test("saved settings read back as they were saved, in the shape the server takes", () => {
  assert.deepEqual(bookingInputOf(booking(), booking()), BOOKING);
  assert.deepEqual(routingInputOf(routing()), ROUTING);
  assert.deepEqual(bookingSettingsInput.parse(bookingInputOf(booking(), booking())), BOOKING);
  assert.deepEqual(routingSettingsInput.parse(routingInputOf(routing())), ROUTING);
  assert.deepEqual([routing().regularHourly, routing().mileagePerMile, routing().fairnessBudgetPercent], ["32.00", "0.6725", "2.5"]);
});

test("early stopping of 0 is off, which the settings keep as null", () => {
  assert.equal(routingDraftOf({ ...ROUTING, unimprovedSearchSeconds: null }).unimprovedSearchSeconds, "0");
  assert.equal(routingInputOf(routing({ unimprovedSearchSeconds: "0" }))?.unimprovedSearchSeconds, null);
});

test("what is wrong is said once, about the first field, with the name the page gives it", () => {
  assert.deepEqual(bookingProblem(booking({ offerLimit: "9", windowHours: "" }), false), { key: "offerLimit", text: "Offers per Search must be 1 to 4." });
  assert.equal(bookingProblem(booking({ bookingHorizonWeekdays: "16" }), false)?.text, "Longest Horizon must be 1 to 15.");
  assert.equal(bookingProblem(booking({ horizonMode: "FIXED", bookingHorizonWeekdays: "0" }), false)?.text, "Horizon Length must be 1 to 15.");
  assert.equal(bookingProblem(booking({ horizonFullPercent: "40" }), false)?.text, "Booked Out At must be 50 to 100.");
  assert.equal(routingProblem(routing({ regularHourly: "" }), false)?.text, "Regular Pay must be 0 to 500.");
  assert.equal(routingProblem(routing({ mileagePerMile: "0.67251" }), false)?.text, "Mileage can have at most 4 decimal places.");
  assert.equal(routingProblem(routing({ travelBufferPercent: "2.555" }), false)?.text, "Travel Buffer can have at most 2 decimal places.");
  assert.equal(bookingProblem(booking(), false), null);
  assert.equal(routingProblem(routing(), false), null);
});

test("the rules between two fields are said in words, and a save is refused while one is broken", () => {
  for (const [typed, key, text] of [
    [{ arrivalBufferMinMinutes: "61" }, "arrivalBufferMinMinutes", "The smallest arrival buffer must not be over the largest."],
    [{ costSearchSeconds: "200", fairnessSearchSeconds: "41" }, "fairnessSearchSeconds", "Optimization and fairness time together must be at most 240 seconds."],
    [{ unimprovedSearchSeconds: "61" }, "unimprovedSearchSeconds", "Early stopping must be at most the optimization time."],
  ] as const) {
    assert.deepEqual(routingProblem(routing(typed), false), { key, text });
    assert.equal(routingInputOf(routing(typed)), null);
  }
  assert.equal(routingProblem(routing({ costSearchSeconds: "200", fairnessSearchSeconds: "40" }), false), null, "240 seconds together is allowed");
});

test("what a fixed horizon hides is no problem, no change, and never sent as typed", () => {
  const fixed: BookingSettingsInput = { ...BOOKING, horizonMode: "FIXED" }, saved = bookingDraftOf(fixed), left = { ...saved, horizonFullPercent: "7", horizonLeadWeekdays: "" };
  assert.ok(!bookingKeys("FIXED").includes("horizonFullPercent") && bookingKeys("DYNAMIC").includes("horizonFullPercent"));
  assert.equal(bookingProblem(left, false), null);
  assert.deepEqual(changedBooking(left, saved), []);
  assert.ok(sameDraft(countedBooking(left), countedBooking(saved)));
  assert.deepEqual(bookingInputOf(left, saved), fixed, "The dynamic values stay as they were saved");
  // A client that never chose them keeps them unchosen, and has to choose them before it goes dynamic.
  const never: BookingSettingsInput = { ...fixed, horizonFullPercent: null, horizonLeadWeekdays: null }, draft = bookingDraftOf(never);
  assert.deepEqual([draft.horizonFullPercent, draft.horizonLeadWeekdays], ["", ""]);
  assert.deepEqual(bookingInputOf(draft, draft), never);
  assert.equal(bookingInputOf({ ...draft, horizonMode: "DYNAMIC" }, draft), null);
  assert.equal(bookingProblem({ ...draft, horizonMode: "DYNAMIC" }, false)?.text, "Booked Out At must be 50 to 100.");
});

test("a change is a different value, not different typing, and its field says what it was", () => {
  assert.deepEqual(changedRouting(routing({ regularHourly: "$32", overtimeHourly: "48.0", costSearchSeconds: " 60 " }), routing()), []);
  assert.ok(sameDraft(countedRouting(routing({ regularHourly: "$32" })), countedRouting(routing())));
  assert.deepEqual(changedRouting(routing({ regularHourly: "33", dailySearch: "TABU" }), routing()), ["regularHourly", "dailySearch"]);
  assert.deepEqual(changedRouting(routing({ regularHourly: "abc" }), routing()), ["regularHourly"], "Text that is no number is still a change");
  assert.deepEqual(changedBooking(booking({ horizonMode: "FIXED" }), booking()), ["horizonMode"]);
  assert.deepEqual([wasText("bookingHorizonWeekdays", "10"), wasText("bookingHorizonWeekdays", "1"), wasText("regularHourly", "32.00"), wasText("horizonFullPercent", "80"), wasText("offerLimit", "3"),
    wasText("costSearchSeconds", "60")], ["Was 10 weekdays", "Was 1 weekday", "Was $32.00", "Was 80%", "Was 3", "Was 60 s"]);
  assert.equal(wasText("horizonFullPercent", ""), null, "Nothing was saved, so nothing is named");
});

test("a draft typed on one tab survives another person's save only as a conflict, and an untouched one follows it", () => {
  const latest = routing({ travelBufferMinutes: "8" });
  assert.equal(syncDraft(routing(), routing({ regularHourly: "32.0" }), latest, countedRouting), "follow", "Retyping the same pay is no edit");
  assert.equal(syncDraft(routing(), routing({ regularHourly: "33" }), latest, countedRouting), "conflict");
});

test("a client's first settings are blank but for the buffer every client was given, and blanks are missing, not wrong", () => {
  const first = { booking: bookingDraftOf(null), routing: routingDraftOf(null) };
  assert.ok(Object.values(first.booking).every(text => text === ""));
  assert.deepEqual(Object.entries(first.routing).filter(([, text]) => text !== ""), [["arrivalBufferPercent", "25"], ["arrivalBufferMinMinutes", "15"], ["arrivalBufferMaxMinutes", "60"], ["unimprovedSearchSeconds", "0"]]);
  assert.deepEqual([bookingProblem(first.booking, true), routingProblem(first.routing, true)], [null, null]);
  assert.deepEqual([bookingMissing(first.booking), routingMissing(first.routing)], [true, true]);
  assert.deepEqual([bookingInputOf(first.booking, first.booking), routingInputOf(first.routing)], [null, null]);
  assert.equal(bookingProblem({ ...first.booking, offerLimit: "9" }, true)?.key, "offerLimit", "What is typed is still checked");
  assert.deepEqual([bookingMissing(booking()), routingMissing(routing())], [false, false]);
});

test("an example keeps the saved value while a field is not valid, and shows nothing when there is neither", () => {
  assert.equal(shownNumber("windowHours", "6", "4"), 6);
  assert.equal(shownNumber("windowHours", "60", "4"), 4);
  assert.equal(shownNumber("windowHours", "", ""), null);
});

test("fields are named and counted as people say them", () => {
  assert.deepEqual([numberLabel("bookingHorizonWeekdays", "FIXED"), numberLabel("bookingHorizonWeekdays", "DYNAMIC"), numberLabel("costSearchSeconds")], ["Horizon Length", "Longest Horizon", "Optimization Time"]);
  assert.deepEqual([unitOf("horizonLeadWeekdays", "1"), unitOf("horizonLeadWeekdays", "2"), unitOf("regularHourly", "1"), unitOf("mileagePerMile", "1"), unitOf("costSearchSeconds", "1")], ["weekday", "weekdays", "per hour", "per mile", "s"]);
  assert.deepEqual([dollarsText("32"), dollarsText("0.6"), dollarsText("0.6725")], ["32.00", "0.60", "0.6725"]);
  assert.deepEqual(SEARCH_OPTIONS.map(option => option.label), ["Tabu + K Opt", "Tabu", "Short Tabu"]);
});
