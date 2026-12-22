// The parts CI runs the browser suite in, each on its own runner with its own database (.github/workflows/ci.yml,
// browser-regressions), balanced by how long their specs take. A part's specs share one database, one after another.
// `other` takes every spec no part below names, so a new spec always runs without being listed here.
const NAMED_SEGMENTS: Readonly<Record<string, readonly string[]>> = {
  schedule: ["schedule*.spec.ts"],
  "work-orders": ["workOrder*.spec.ts", "newWorkOrder.spec.ts", "followUp.spec.ts"],
  customers: ["customer*.spec.ts", "dealership*.spec.ts"],
  "optimize-recurring": ["dispatchBoard.spec.ts", "multiDepot.spec.ts", "repair-overtime.spec.ts", "dailySearchSettings.spec.ts",
    "lunchBreakSettings.spec.ts", "recurring*.spec.ts"],
};
const OTHER_SEGMENT = "other";
const ALL_SPECS = "*.spec.ts";
// The satellite maps have a configuration of their own (web/playwright.satellite.config.ts).
const SATELLITE_SPECS = "satellite/**";

export const BROWSER_SEGMENTS: readonly string[] = [...Object.keys(NAMED_SEGMENTS), OTHER_SEGMENT];

/** The spec files of one part, as Playwright's testMatch and testIgnore; without a part, the whole suite. */
export function browserSegmentFiles(segment: string | undefined): { testMatch: string[]; testIgnore: string[] } {
  if (segment === undefined) return { testMatch: [ALL_SPECS], testIgnore: [SATELLITE_SPECS] };
  if (segment === OTHER_SEGMENT) return { testMatch: [ALL_SPECS], testIgnore: [SATELLITE_SPECS, ...Object.values(NAMED_SEGMENTS).flat()] };
  const patterns = Object.hasOwn(NAMED_SEGMENTS, segment) ? NAMED_SEGMENTS[segment] : undefined;
  if (!patterns) throw new Error(`Unknown UI_SEGMENT "${segment}": expected one of ${BROWSER_SEGMENTS.join(", ")}`);
  return { testMatch: [...patterns], testIgnore: [SATELLITE_SPECS] };
}
