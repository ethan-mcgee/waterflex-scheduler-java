import { testConfig, testConfigInput, required } from "./contracts";
import { addCalendarDays, calendarDateInTz } from "./date";
import { createSeededRandom, FAKE_SERVICE_CODES, isWeekday } from "./fakeDataCore";

export const TEST_RADIUS_PRESETS = [10, 20, 30, 45, 65] as const;
export type TestRadiusMi = typeof TEST_RADIUS_PRESETS[number];
export const DEFAULT_TEST_CONFIG = { count: 20, seed: null, policy: "earliest", weights: [1, 1, 1, 1], radiusMi: 30 } as const;
/** One reason code of an accounts run's mix and its share. */
export interface TestCodeWeight { code: string; weight: number }
export type TestSource = "GENERATED" | "ACCOUNTS";
/**
 * A saved run: a generated run books new addresses in its metro with the four demo services by `weights`; an accounts
 * run books the client's accounts with `codes`.
 */
export interface TestConfig { count: number; seed: number; policy: "earliest" | "first" | "random"; weights: number[]; radiusMi: TestRadiusMi;
  metroId: string; source: TestSource; codes?: TestCodeWeight[] }
export interface TestConfigInput { count: number; seed?: number | null; policy: "earliest" | "first" | "random"; weights: number[]; radiusMi: TestRadiusMi }
export function validateTestConfig(value: unknown): TestConfig {
  return testConfig.parse(value);
}
export function validateTestConfigInput(value: unknown): TestConfigInput {
  return testConfigInput.parse(value);
}
/** The ten weekdays after today on the run's metro's clock. */
export function bookingHorizon(timeZone: string, now = new Date()): string[] {
  const days: string[] = [];
  let day = calendarDateInTz(now, timeZone);
  while (days.length < 10) {
    day = addCalendarDays(day, 1);
    if (isWeekday(day)) days.push(day);
  }
  return days;
}
/** Each request's reason code, drawn by weight, and its offer choice, both fixed by the seed. */
export function generateTestInputPlans(config: TestConfig) {
  const random = createSeededRandom(config.seed);
  const codes = config.source === "ACCOUNTS" ? required(config.codes, "Accounts run code mix")
    : FAKE_SERVICE_CODES.map((code, index) => ({ code, weight: required(config.weights[index], "Test service weight") }));
  const total = codes.reduce((sum, code) => sum + code.weight, 0);
  return Array.from({ length: config.count }, (_, ordinal) => {
    let weight = random() * total;
    const index = codes.findIndex(code => { weight -= code.weight; return weight < 0; });
    // Floating point can leave the last sliver unclaimed; it belongs to the last code with a share, never a zero-weight one.
    const chosen = index === -1 ? codes.findLast(code => code.weight > 0) : codes[index];
    return { ordinal, serviceCode: required(chosen, "Test service").code, selectionUnit: random() };
  });
}
/** One offered window as a test run records it. */
export interface SlotOffer {
  offerId: string;
  date: string;
  windowStart: string;
  windowEnd: string;
  expiresAt: string;
}

export function chooseTestOffer(offers: SlotOffer[], policy: TestConfig["policy"], unit: number): SlotOffer | null {
  if (!offers.length) return null;
  if (policy === "first") return required(offers[0]);
  if (policy === "random") return required(offers[Math.floor(unit * offers.length)], "Random offer");
  return required([...offers].sort((a, b) => a.windowStart.localeCompare(b.windowStart) || a.windowEnd.localeCompare(b.windowEnd))[0]);
}
