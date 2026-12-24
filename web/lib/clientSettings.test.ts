import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { BOOKING_DEADLINE_MS, bookingSettingsInput, bookingSettingsOf, canonicalDecimal, publicPolicy, publicRates, routingSettingsInput, routingSettingsOf, saveSolverSettings,
  solverSettingsInput, solverSettingsView, storedHorizon, toStored, toView } from "./clientSettings";

const input = { regularHourly: "30", overtimeHourly: "45.50", mileagePerMile: "0.67", travelBufferPercent: "20",
  travelBufferMinutes: 5, arrivalBufferPercent: 25, arrivalBufferMinMinutes: 15, arrivalBufferMaxMinutes: 60, fairnessBudgetPercent: "2.5", offerLimit: 4, windowHours: 4, bookingHorizonWeekdays: 10, horizonMode: "FIXED", horizonLeadWeekdays: 2, horizonFullPercent: 85, dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, unimprovedSearchSeconds: null, regularWindowThreshold: 2 };

const saved = { bookingVersion: 3, bookingSavedAt: new Date("2026-10-08T12:00:00Z"), routingVersion: 5, routingSavedAt: new Date("2026-10-09T12:00:00Z") };

function stored(change: Record<string, unknown> = {}) {
  return { ...toStored(solverSettingsInput.parse({ ...input, ...change })), ...saved };
}

test("percentages become exact API fractions and money stays canonical", () => {
  assert.deepEqual(publicRates(stored()), { regularHourly: "30", overtimeHourly: "45.5", mileagePerMile: "0.67",
    travelBufferPct: "0.2", travelBufferMinutes: 5, arrivalBuffer: { percent: 25, minMinutes: 15, maxMinutes: 60 } });
  assert.deepEqual(publicPolicy(stored()), { fairnessBudget: "0.025", dailySearch: "TABU_KOPT", costSearchSeconds: 10, fairnessSearchSeconds: 5, bookingDeadlineMs: 5000, regularWindowThreshold: 2 });
});

test("cost rates at their caps are accepted (spec 1.7.0)", () => {
  const atCaps = solverSettingsInput.parse({ ...input, regularHourly: "500", overtimeHourly: "500.0000", mileagePerMile: "25" });
  assert.equal(atCaps.overtimeHourly, "500.0000");
  assert.deepEqual(publicRates({ ...toStored(atCaps), ...saved }),
    { regularHourly: "500", overtimeHourly: "500", mileagePerMile: "25", travelBufferPct: "0.2", travelBufferMinutes: input.travelBufferMinutes,
      arrivalBuffer: { percent: 25, minMinutes: 15, maxMinutes: 60 } });
});

test("the view round-trips what was entered, each section with its own version and time", () => {
  const view = solverSettingsView.parse(JSON.parse(JSON.stringify(toView(stored()))));
  assert.deepEqual([view.booking.version, view.booking.savedAt, view.routing.version, view.routing.savedAt],
    [3, "2026-10-08T12:00:00.000Z", 5, "2026-10-09T12:00:00.000Z"]);
  assert.equal(view.routing.settings.travelBufferPercent, "20");
  assert.equal(view.routing.settings.fairnessBudgetPercent, "2.5");
  assert.equal(view.routing.settings.overtimeHourly, "45.5");
  assert.equal(view.booking.settings.windowHours, 4);
  const again = toStored(solverSettingsInput.parse({ ...view.booking.settings, ...view.routing.settings }));
  for (const key of ["regularHourly", "overtimeHourly", "mileagePerMile", "travelBufferPct", "fairnessBudget"] as const)
    assert.ok(again[key].equals(stored()[key]), key);
  assert.equal(again.windowHours, 4);
  assert.equal(again.dailySearch, "TABU_KOPT");
  assert.equal(again.costSearchSeconds, 10);
  assert.equal(again.fairnessSearchSeconds, 5);
  assert.equal(again.regularWindowThreshold, 2);
});

test("the two sections hold every setting between them, and none twice", () => {
  const booking = Object.keys(bookingSettingsOf(stored())), routing = Object.keys(routingSettingsOf(stored()));
  assert.deepEqual([...booking, ...routing].sort(), Object.keys(input).sort());
  assert.equal(bookingSettingsInput.safeParse(bookingSettingsOf(stored())).success, true);
  assert.equal(routingSettingsInput.safeParse(routingSettingsOf(stored())).success, true);
  assert.equal(bookingSettingsInput.safeParse({ ...bookingSettingsOf(stored()), regularHourly: "30" }).success, false, "a section takes only its own settings");
  assert.equal(routingSettingsInput.safeParse({ ...routingSettingsOf(stored()), offerLimit: 2 }).success, false);
});

test("every client's booking calls have the same deadline, which is no setting", () => {
  assert.equal(publicPolicy(stored()).bookingDeadlineMs, BOOKING_DEADLINE_MS);
  assert.equal(BOOKING_DEADLINE_MS, 5000);
  assert.equal(solverSettingsInput.safeParse({ ...input, bookingDeadlineMs: 5000 }).success, false);
});

test("the horizon is a fixed length, or a rule made of its cap, lead and full share", () => {
  assert.deepEqual(storedHorizon(stored()), { mode: "FIXED", weekdays: 10 });
  const dynamic = stored({ horizonMode: "DYNAMIC", bookingHorizonWeekdays: 15, horizonLeadWeekdays: 3, horizonFullPercent: 90 });
  assert.deepEqual(storedHorizon(dynamic), { mode: "DYNAMIC", rule: { capWeekdays: 15, leadWeekdays: 3, fullPercent: 90 } });
  assert.equal(toView(dynamic).booking.settings.horizonMode, "DYNAMIC");
  assert.deepEqual(Object.keys(publicPolicy(dynamic)).filter(key => key.startsWith("horizon")), [], "The horizon is the portal's choice, never sent as policy");
  const corrupted = { ...dynamic, horizonMode: "ROLLING" };
  assert.throws(() => storedHorizon(corrupted));
  assert.throws(() => toView(corrupted));
});

test("a fixed horizon may leave the dynamic values unchosen, and a dynamic one may not", () => {
  const unchosen = stored({ horizonLeadWeekdays: null, horizonFullPercent: null });
  assert.deepEqual(storedHorizon(unchosen), { mode: "FIXED", weekdays: 10 });
  assert.equal(toView(unchosen).booking.settings.horizonLeadWeekdays, null, "what was never chosen is shown as missing, not as a number");
  assert.throws(() => storedHorizon({ ...unchosen, horizonMode: "DYNAMIC" }), /without its lead weekdays/);
  for (const change of [{ horizonLeadWeekdays: null }, { horizonFullPercent: null }]) {
    const result = solverSettingsInput.safeParse({ ...input, horizonMode: "DYNAMIC", ...change });
    assert.deepEqual(result.error?.issues.map(issue => issue.path), [Object.keys(change)], JSON.stringify(change));
  }
});

test("a stored search method outside the allowed set is never shown or sent", () => {
  const corrupted = { ...stored(), dailySearch: "KOPT" };
  assert.throws(() => publicPolicy(corrupted));
  assert.throws(() => toView(corrupted));
});

test("canonical decimals match the public API pattern, including database scale padding", () => {
  const pattern = /^(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/;
  for (const [raw, expected] of [["30.0000", "30"], ["0.2000", "0.2"], ["0", "0"], ["0.0000", "0"], ["1e-7", "0.0000001"], ["120", "120"]] as const) {
    const value = canonicalDecimal(new Prisma.Decimal(raw));
    assert.equal(value, expected);
    assert.match(value, pattern);
  }
  assert.throws(() => canonicalDecimal(new Prisma.Decimal("-1")));
});

test("out-of-range or malformed settings are rejected, never clamped or defaulted", () => {
  const bad: Array<Record<string, unknown>> = [
    { offerLimit: 0 }, { offerLimit: 5 }, { offerLimit: 2.5 }, { windowHours: 0 }, { windowHours: 9 }, { windowHours: 2.5 },
    { windowHours: "4" }, { windowHours: undefined }, { windowHours: null }, { bookingHorizonWeekdays: 0 }, { bookingHorizonWeekdays: 16 },
    { travelBufferMinutes: 121 }, { travelBufferMinutes: -1 }, { travelBufferPercent: "100.01" }, { fairnessBudgetPercent: "2.555" },
    { regularHourly: "-1" }, { regularHourly: "30.12345" }, { regularHourly: "1e3" }, { regularHourly: "" }, { mileagePerMile: "abc" },
    { regularHourly: "500.0001" }, { overtimeHourly: "750" }, { mileagePerMile: "25.0001" }, { mileagePerMile: "30" },
    { regularHourly: undefined }, { extra: true },
    { dailySearch: "KOPT" }, { dailySearch: "tabu_kopt" }, { dailySearch: "" }, { dailySearch: undefined }, { dailySearch: null },
    { costSearchSeconds: 4 }, { costSearchSeconds: 241 }, { costSearchSeconds: 2.5 }, { costSearchSeconds: "10" }, { costSearchSeconds: null },
    { fairnessSearchSeconds: -1 }, { fairnessSearchSeconds: 241 }, { fairnessSearchSeconds: undefined },
    { costSearchSeconds: 200, fairnessSearchSeconds: 41 },
    { bookingDeadlineMs: 5000 },
    { regularWindowThreshold: -1 }, { regularWindowThreshold: 1001 }, { regularWindowThreshold: 2.5 }, { regularWindowThreshold: undefined },
    { regularWindowThreshold: null }, { utilizationThreshold: "0.9" },
    { horizonMode: "dynamic" }, { horizonMode: undefined }, { horizonMode: null },
    { horizonLeadWeekdays: 0 }, { horizonLeadWeekdays: 6 }, { horizonLeadWeekdays: 1.5 }, { horizonLeadWeekdays: undefined },
    { horizonFullPercent: 49 }, { horizonFullPercent: 101 }, { horizonFullPercent: 85.5 }, { horizonFullPercent: "85" }, { horizonFullPercent: undefined },
    { unimprovedSearchSeconds: undefined }, { unimprovedSearchSeconds: 0 }, { unimprovedSearchSeconds: -1 }, { unimprovedSearchSeconds: 2.5 },
    { unimprovedSearchSeconds: "5" }, { unimprovedSearchSeconds: 11 },
    { arrivalBufferPercent: 51 }, { arrivalBufferPercent: -1 }, { arrivalBufferPercent: 2.5 }, { arrivalBufferPercent: "25" }, { arrivalBufferPercent: null },
    { arrivalBufferMinMinutes: 61 }, { arrivalBufferMinMinutes: undefined }, { arrivalBufferMaxMinutes: 241 }, { arrivalBufferMaxMinutes: null },
    // The lunch rule is dated and saved on its own (lunchRuleChange), never with the other settings.
    { lunchEnabled: false }, { lunchOrder: "LUNCH_THEN_DRIVE" },
  ];
  for (const change of bad) assert.equal(solverSettingsInput.safeParse({ ...input, ...change }).success, false, JSON.stringify(change));
  assert.equal(solverSettingsInput.safeParse({ ...input, travelBufferPercent: "100", fairnessBudgetPercent: "0" }).success, true);
  assert.equal(solverSettingsInput.safeParse({ ...input, dailySearch: "TABU", costSearchSeconds: 240, fairnessSearchSeconds: 0 }).success, true);
  assert.equal(solverSettingsInput.safeParse({ ...input, costSearchSeconds: 200, fairnessSearchSeconds: 40 }).success, true);
  assert.equal(solverSettingsInput.safeParse({ ...input, regularWindowThreshold: 0 }).success, true);
  assert.equal(solverSettingsInput.safeParse({ ...input, regularWindowThreshold: 1000 }).success, true);
  assert.equal(solverSettingsInput.safeParse({ ...input, dailySearch: "TABU_KOPT_SIZE_3" }).success, true);
  assert.equal(solverSettingsInput.safeParse({ ...input, unimprovedSearchSeconds: 1 }).success, true);
  assert.equal(solverSettingsInput.safeParse({ ...input, unimprovedSearchSeconds: 10 }).success, true, "up to the cost search time");
});

test("an unimproved limit is sent only when the client set one, and round-trips through the view", () => {
  const limited = stored({ unimprovedSearchSeconds: 6 });
  assert.equal(publicPolicy(limited).unimprovedSearchSeconds, 6);
  assert.equal(toView(limited).routing.settings.unimprovedSearchSeconds, 6);
  assert.equal("unimprovedSearchSeconds" in publicPolicy(stored()), false, "no limit: the field is left out, so every search spends its whole time");
  assert.equal(toView(stored()).routing.settings.unimprovedSearchSeconds, null);
});

test("the late-arrival buffer round-trips and is always sent, a zero maximum being the client's own choice of none", () => {
  assert.deepEqual(publicRates(stored()).arrivalBuffer, { percent: 25, minMinutes: 15, maxMinutes: 60 });
  assert.equal(toView(stored()).routing.settings.arrivalBufferMaxMinutes, 60);
  const off = stored({ arrivalBufferPercent: 0, arrivalBufferMinMinutes: 0, arrivalBufferMaxMinutes: 0 });
  assert.deepEqual(publicRates(off).arrivalBuffer, { percent: 0, minMinutes: 0, maxMinutes: 0 });
  assert.equal(solverSettingsInput.safeParse({ ...input, arrivalBufferMinMinutes: 60, arrivalBufferMaxMinutes: 60 }).success, true, "min may equal max");
});

test("lunch is sent per technician-day, never as a rate or policy", () => {
  assert.equal("lunch" in publicRates(stored()) || "lunch" in publicPolicy(stored()), false);
});

test("a save names its section and the version it edits, or is a client's first and holds every setting", () => {
  const booking = bookingSettingsOf(stored()), routing = routingSettingsOf(stored());
  for (const save of [{ section: "booking", expectedVersion: 0, settings: booking }, { section: "routing", expectedVersion: 4, settings: routing }, { section: "first", settings: input }])
    assert.equal(saveSolverSettings.safeParse(save).success, true, save.section);
  for (const save of [{ settings: input }, { section: "booking", settings: booking }, { section: "booking", expectedVersion: null, settings: booking },
    { section: "booking", expectedVersion: -1, settings: booking }, { section: "routing", expectedVersion: 0, settings: booking },
    { section: "booking", expectedVersion: 0, settings: input }, { section: "first", settings: booking }, { section: "first", expectedVersion: 0, settings: input },
    { section: "lunch", expectedVersion: 0, settings: booking }])
    assert.equal(saveSolverSettings.safeParse(save).success, false, JSON.stringify(save).slice(0, 90));
});
