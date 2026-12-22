import { defineConfig } from "@playwright/test";
import { browserSegmentFiles } from "./lib/browserSegments";

if (!process.env.DATABASE_URL?.includes("schema=nullability_ui")) throw new Error("Browser tests require the isolated nullability_ui schema");
export default defineConfig({
  forbidOnly: !!process.env.CI,
  testDir: "./tests", workers: 1, timeout: 60000,
  // CI runs the suite in parts, each on its own runner (UI_SEGMENT, lib/browserSegments.ts); without one, all of it runs.
  // The satellite maps run with a Google key against a stand-in server: playwright.satellite.config.ts.
  ...browserSegmentFiles(process.env.UI_SEGMENT),
  reporter: [["list"], ["junit", { outputFile: "test-results/browser.xml" }], ["html", { outputFolder: "playwright-report", open: "never" }]],
  use: { baseURL: "http://127.0.0.1:13000", headless: true, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: { command: "npm run dev -- --port 13000", url: "http://127.0.0.1:13000", reuseExistingServer: false, timeout: 120000,
    env: { ...process.env, LOCAL_BOOKING_TESTS: "true" } },
});
