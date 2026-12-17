import { defineConfig } from "@playwright/test";

// The maps on Google satellite imagery: the portal runs with a key and a stand-in for Google's tile service
// (tests/satellite/googleTilesStub.ts), so it makes sessions and relays tiles as it would in use. The main browser suite
// runs without a key and keeps every map on the local streets.
if (!process.env.DATABASE_URL?.includes("schema=nullability_ui")) throw new Error("Browser tests require the isolated nullability_ui schema");
const STUB_PORT = 13091, PORTAL_PORT = 13010;
export default defineConfig({
  forbidOnly: !!process.env.CI,
  testDir: "./tests/satellite", workers: 1, timeout: 60000,
  reporter: [["list"], ["junit", { outputFile: "test-results/browser-satellite.xml" }], ["html", { outputFolder: "playwright-report-satellite", open: "never" }]],
  use: { baseURL: `http://127.0.0.1:${PORTAL_PORT}`, headless: true, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: [
    { command: `npx tsx tests/satellite/googleTilesStub.ts ${STUB_PORT}`, url: `http://127.0.0.1:${STUB_PORT}/health`, reuseExistingServer: false, timeout: 30000 },
    { command: `npm run dev -- --port ${PORTAL_PORT}`, url: `http://127.0.0.1:${PORTAL_PORT}`, reuseExistingServer: false, timeout: 120000,
      env: { ...process.env, LOCAL_BOOKING_TESTS: "true", GOOGLE_MAPS_API_KEY: "browser-test-key", GOOGLE_TILES_URL: `http://127.0.0.1:${STUB_PORT}`,
        GOOGLE_TILES_MONTHLY_CAP: "100000" } },
  ],
});
