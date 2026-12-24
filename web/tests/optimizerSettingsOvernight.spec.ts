import { test, expect, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { fill, openOptimizer } from "./optimizerPage";
import { weekdays } from "./lunchCheckFake";
import { nights, NO_ONE_WORKS, WAS_BUSY, type Nights } from "./overnightRuns";

/**
 * The Overnight tab: when the run starts, and the run that waits, goes or has just ended. The browser suite has no
 * worker, so a test writes the rows one would, and the open page has to follow them.
 */

const prisma = createPrismaClient();
let night: Nights;
test.beforeEach(async () => { night = await nights(prisma); });
test.afterEach(async () => { await night.cleanup(); });
test.afterAll(async () => { await prisma.$disconnect(); });

/** Without the live stream a run is read every 30 seconds, so what shows within five came by the stream. */
const PUSHED = { timeout: 5_000 };
const DATES = weekdays("2026-12-24", 10), SKIPPED = { outcome: "SKIPPED", message: NO_ONE_WORKS } as const, FAILED = { outcome: "FAILED", message: WAS_BUSY } as const;
const at = (index: number) => { const date = DATES[index]; if (date === undefined) throw new Error("Expected a booked day"); return date; };
const nightly = (page: Page) => page.getByRole("switch", { name: "Run Every Night" });
const bar = (page: Page) => page.locator("[data-save-bar]");
const save = (page: Page) => page.getByRole("button", { name: "Save Changes" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const frame = (page: Page, title: string) => page.getByRole("group", { name: title, exact: true });
const note = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const question = (page: Page) => page.getByRole("dialog", { name: "Cancel This Run?" });
const states = (page: Page) => page.locator("main [data-state]:not(p)").evaluateAll(days => days.map(day => day.getAttribute("data-state")));
const stored = () => prisma.clientOvernightTime.findUnique({ where: { clientId: DEFAULT_CLIENT_ID }, select: { localMinute: true, enabled: true, version: true } });

test("a run time is turned on, changed, turned off and kept", async ({ page }) => {
  await openOptimizer(page, "overnight");
  await expect(nightly(page)).not.toBeChecked();
  await expect(page.getByText("Off. A run starts only with Run Now.")).toBeVisible();
  await expect(page.getByLabel("Run Time")).toBeDisabled();
  // A client that never saved a time has nothing to say it was saved.
  await expect(bar(page)).not.toContainText("Last saved");
  await expect(save(page)).toBeDisabled();
  await nightly(page).click();
  await expect(page.getByText("Once a night, in Central Time.")).toBeVisible();
  await fill(page, "Run Time", "3:30am");
  await expect(bar(page)).toContainText("2 Unsaved Changes");
  await expect(page.getByRole("tab", { name: "Overnight" })).toHaveAccessibleName("Overnight (unsaved changes)");
  await save(page).click();
  await expect(note(page, "The overnight settings were saved.")).toBeVisible();
  await expect(bar(page)).toContainText("Last saved ");
  await expect(page.getByLabel("Run Time")).toHaveValue("3:30 AM");
  expect(await stored()).toEqual({ localMinute: 210, enabled: true, version: 0 });

  await nightly(page).click();
  await expect(bar(page)).toContainText("1 Unsaved Change");
  await save(page).click();
  await expect(bar(page)).toContainText("Last saved ");
  await expect(page.getByLabel("Run Time")).toHaveValue("3:30 AM");
  expect(await stored()).toEqual({ localMinute: 210, enabled: false, version: 1 });
  await page.reload();
  await expect(nightly(page)).not.toBeChecked();
  await expect(page.getByLabel("Run Time")).toHaveValue("3:30 AM");
});

test("a time that is not one cannot be saved, the same one typed another way is no change, and the example follows what is typed", async ({ page }) => {
  await night.schedule(120);
  await openOptimizer(page, "overnight");
  const example = frame(page, "What a Run Does"), shown = await example.innerText();
  expect(shown).toContain("2:00 AM");
  for (const text of ["25:00", "", "soon"]) {
    await fill(page, "Run Time", text);
    await expect(bar(page)).toContainText("Enter a time like 2:00 AM.");
    await expect(page.getByText("Was 2:00 AM")).toBeVisible();
    await expect(save(page)).toBeDisabled();
    expect(await example.innerText(), "The example keeps the saved time meanwhile").toBe(shown);
  }
  await fill(page, "Run Time", "2am");
  await expect(bar(page)).toContainText("Last saved ");
  await expect(save(page)).toBeDisabled();
  await fill(page, "Run Time", "4:15 AM");
  await expect(example).toContainText("4:15 AM");
  // Turned off, what a run does is still what a run does; the time that was typed is set aside.
  await nightly(page).click();
  await expect(bar(page)).toContainText("1 Unsaved Change");
  expect(await example.innerText()).toBe(shown);
  await button(page, "Discard Changes").click();
  await expect(nightly(page)).toBeChecked();
  await expect(page.getByLabel("Run Time")).toHaveValue("2:00 AM");
});

test("a save over a newer one is refused, theirs are offered, and one that fails keeps what was typed", async ({ page }) => {
  await night.schedule(120);
  await openOptimizer(page, "overnight");
  await page.route("**/api/clients/overnight", route => route.request().method() === "PUT" ? route.abort("connectionrefused") : route.fallback());
  await fill(page, "Run Time", "3:00 AM");
  await save(page).click();
  await expect(bar(page)).toContainText(/portal/i);
  await expect(page.getByLabel("Run Time")).toHaveValue("3:00 AM");
  await page.unrouteAll();
  // Someone else's save lands just before this one.
  await page.route("**/api/clients/overnight", async route => { if (route.request().method() === "PUT") await night.schedule(300); await route.continue(); });
  await save(page).click();
  await expect(bar(page)).toContainText("These settings changed elsewhere.");
  await expect(save(page)).toBeDisabled();
  expect((await stored())?.localMinute).toBe(300);
  await button(page, "Load Their Changes").click();
  await expect(page.getByLabel("Run Time")).toHaveValue("5:00 AM");
  await expect(bar(page)).toContainText("Last saved ");
});

test("Run Now is followed day by day to its end, and then put away", async ({ page }) => {
  await night.schedule(120);
  await night.worker();
  await openOptimizer(page, "overnight");
  await button(page, "Run Now").click();
  await expect(frame(page, "Waiting to Start")).toContainText("The run is queued and starts in a moment.");
  await expect(button(page, "Cancel Run")).toBeFocused();
  const run = await prisma.portalOvernightRun.findFirstOrThrow({ where: { clientId: DEFAULT_CLIENT_ID } }), going = frame(page, "Run in Progress"), progress = page.getByRole("progressbar", { name: "Days optimized" });
  expect(run).toMatchObject({ trigger: "MANUAL", status: "QUEUED" });
  await night.begin(run.id, DATES);
  await expect(going).toContainText("Optimizing Thursday the 24th.", PUSHED);
  await expect(going).toContainText("0 of 10 days optimized");
  // Nothing tells yet how long a day takes, so nothing is said about it.
  await expect(going).not.toContainText("left");
  await night.make(run.id, at(0), "IMPROVED");
  await expect(going).toContainText("Optimizing Friday the 25th.", PUSHED);
  await expect(going).toContainText(/About \d+ min left/);
  await expect(progress).toHaveAttribute("aria-valuenow", "1");
  await night.make(run.id, at(1), "NO_IMPROVEMENT");
  await night.make(run.id, at(2), FAILED);
  await night.make(run.id, at(3), SKIPPED);
  await expect(going).toContainText("2 of 10 days optimized", PUSHED);
  await expect(going).toContainText("Monday the 28th could not be optimized. The scheduler was busy.");
  await expect(going).toContainText("Tuesday the 29th was skipped. No technicians work that day.");
  expect(await states(page)).toEqual(["done", "done", "failed", "skipped", "now", ...Array<string>(5).fill("next")]);
  for (const date of DATES.slice(4)) await night.make(run.id, date, "NO_IMPROVEMENT");
  await night.end(run.id, "FINISHED");
  const finished = frame(page, "Run Finished");
  await expect(finished).toContainText("8 days optimized. Review them on the Optimize page.", PUSHED);
  await expect(finished.getByRole("link", { name: "Optimize" })).toHaveAttribute("href", `/work-orders/optimize?metroId=${night.metroIds[0]}&date=${at(0)}`);
  await expect(button(page, "Run Now")).toBeEnabled();
  await finished.getByRole("button", { name: "Close" }).click();
  await expect(frame(page, "What a Run Does")).toBeVisible();
  // It ended before the page is opened again: what it found is on the Optimize page.
  await page.reload();
  await expect(frame(page, "What a Run Does")).toBeVisible();
  await expect(finished).toHaveCount(0);
});

test("a run can be cancelled with the keyboard alone, after a question, and the days it did stay", async ({ page }) => {
  await night.worker();
  const runId = await night.run({ status: "RUNNING", planned: DATES, made: ["IMPROVED", "IMPROVED"] });
  await openOptimizer(page, "overnight");
  await button(page, "Cancel Run").focus();
  await page.keyboard.press("Enter");
  await expect(question(page)).toContainText("Days already optimized stay for review.");
  await expect(question(page).getByRole("button", { name: "Keep Running" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(question(page)).toBeHidden();
  await expect(button(page, "Cancel Run")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question(page).getByRole("button", { name: "Keep Running" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question(page), "Keep Running closes it").toBeHidden();
  expect((await prisma.portalOvernightRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("RUNNING");
  await page.keyboard.press("Enter");
  await expect(question(page).getByRole("button", { name: "Keep Running" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(note(page, "The run was cancelled. Days already optimized stay for review.")).toBeVisible();
  await expect(frame(page, "What a Run Does")).toBeVisible();
  await expect(button(page, "Run Now")).toBeFocused();
  expect((await prisma.portalOvernightRun.findUniqueOrThrow({ where: { id: runId }, include: { days: true } }))).toMatchObject({ status: "CANCELLED", days: [{}, {}] });
});

test("a cancel that fails says so, one that comes too late says the run had finished, and one from elsewhere is told", async ({ page }) => {
  await night.worker();
  const runId = await night.run({ status: "RUNNING", planned: DATES.slice(0, 2), made: ["IMPROVED"] });
  await openOptimizer(page, "overnight");
  const cancelIt = async () => { await button(page, "Cancel Run").click(); await question(page).getByRole("button", { name: "Cancel Run" }).click(); };
  await page.route("**/api/clients/overnight/run/cancel", route => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Internal" }) }));
  await cancelIt();
  await expect(page.getByRole("alert").filter({ hasText: "The run could not be cancelled. Try again." })).toBeVisible();
  await expect(question(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.unrouteAll();
  // The run ends between the press and the portal's answer.
  await page.route("**/api/clients/overnight/run/cancel", async route => { await night.make(runId, at(1), "NO_IMPROVEMENT"); await night.end(runId, "FINISHED"); await route.continue(); });
  await cancelIt();
  await expect(note(page, "The run had already finished.")).toBeVisible();
  await expect(frame(page, "Run Finished")).toContainText("2 days optimized. Review them on the Optimize page.");

  await night.clear();
  const other = await night.run({ status: "QUEUED" });
  await expect(frame(page, "Waiting to Start")).toBeVisible(PUSHED);
  await night.end(other, "CANCELLED");
  await expect(note(page, "The run was cancelled elsewhere.")).toBeVisible(PUSHED);
  await expect(frame(page, "What a Run Does")).toBeVisible();
});

test("a run that cannot start, waits for a service that is not running, stops early or finds nothing booked says so", async ({ page }) => {
  await openOptimizer(page, "overnight");
  await page.route("**/api/clients/overnight/run", route => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Internal" }) }));
  await button(page, "Run Now").click();
  await expect(page.getByRole("alert").filter({ hasText: "The run could not start. Try again." })).toBeVisible();
  await page.unrouteAll();
  // No worker has reported, so the run would wait forever.
  await button(page, "Run Now").click();
  await expect(frame(page, "The Run Has Not Started")).toContainText("The overnight service is not running. Ask an administrator to start it, and this run starts by itself.");
  await expect(page.getByText("The run could not start. Try again.")).toHaveCount(0);

  await night.clear();
  await night.worker();
  const half = await night.run({ status: "RUNNING", planned: DATES, made: ["IMPROVED", "IMPROVED"] });
  await expect(frame(page, "Run in Progress")).toBeVisible(PUSHED);
  await night.end(half, "ABANDONED");
  const stopped = frame(page, "The Run Stopped Early");
  await expect(stopped).toContainText("The run stopped before it finished. 2 days were optimized and wait for review.", PUSHED);
  expect(await states(page)).toEqual(["done", "done", ...Array<string>(8).fill("next")]);
  await stopped.getByRole("button", { name: "Close" }).click();

  const none = await night.run({ status: "RUNNING" });
  await expect(frame(page, "Run in Progress")).toContainText("Finding the booked days.", PUSHED);
  await night.end(none, "FINISHED");
  await expect(frame(page, "Run Finished")).toContainText("No days are booked, so there was nothing to optimize.", PUSHED);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

test("a run through two metros counts each metro's days and names the metro", async ({ page }) => {
  await night.cleanup();
  night = await nights(prisma, ["Omaha", "Lincoln"]);
  await night.worker();
  await night.run({ status: "RUNNING", planned: [...DATES.slice(0, 2), { date: at(0), metro: 1 }, { date: at(1), metro: 1 }], made: ["IMPROVED", FAILED] });
  await openOptimizer(page, "overnight");
  const going = frame(page, "Run in Progress");
  await expect(going).toContainText("Optimizing Thursday the 24th in Lincoln.");
  await expect(going).toContainText("1 of 4 days optimized");
  await expect(going).toContainText("Friday the 25th in Omaha could not be optimized. The scheduler was busy.");
});

test("more than ten days slide along with the van", async ({ page }) => {
  await night.worker();
  const long = weekdays("2026-12-24", 14), run = await night.run({ status: "RUNNING", planned: long, made: Array<"IMPROVED">(3).fill("IMPROVED") });
  await openOptimizer(page, "overnight");
  const inSight = () => page.locator("main [data-state]:not(p):not([data-out]) strong").allInnerTexts(), numbers = long.map(date => String(Number(date.slice(8))));
  expect(await inSight()).toEqual(numbers.slice(0, 10));
  for (const date of long.slice(3, 13)) await night.make(run, date, "NO_IMPROVEMENT");
  await expect(frame(page, "Run in Progress")).toContainText("13 of 14 days optimized", PUSHED);
  await expect.poll(inSight).toEqual(numbers.slice(4));
});

test("the van sets off from the last day that was done, and stands still for someone who asked for less motion", async ({ page }) => {
  await night.worker();
  await night.run({ status: "RUNNING", planned: DATES, made: Array<"IMPROVED">(4).fill("IMPROVED"), dayMs: 600_000 });
  const middle = (selector: string) => page.locator(selector).evaluate(part => { const { x, width } = part.getBoundingClientRect(); return x + width / 2; });
  const van = () => middle("main svg[data-driving]"), done = () => middle('main [data-state="done"] >> nth=3'), now = () => middle('main [data-state="now"]');
  await openOptimizer(page, "overnight");
  const start = await van();
  expect(Math.abs(start - await done()), "Beside the fourth day").toBeLessThan(4);
  await expect.poll(async () => await van() - start, { message: "It is on its way" }).toBeGreaterThan(0.05);
  expect(await van()).toBeLessThan(await now());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openOptimizer(page, "overnight");
  expect(Math.abs(await van() - await now()), "At the day being optimized").toBeLessThan(1);
  for (const selector of ["main svg[data-driving]", "main svg [data-wheel] >> nth=0", 'main [data-state="now"] > i']) expect(await page.locator(selector).evaluate(part => getComputedStyle(part).animationName), selector).toBe("none");
});

test("a portal that cannot be reached is said and asked again, and what was shown of the run stays", async ({ page }) => {
  await night.worker();
  const run = await night.run({ status: "RUNNING", planned: DATES, made: ["IMPROVED"] });
  await openOptimizer(page, "overnight");
  const going = frame(page, "Run in Progress"), lost = page.getByRole("alert").filter({ hasText: "Lost contact with the portal. Retrying." });
  await expect(going).toContainText("1 of 10 days optimized");
  await page.route("**/api/clients/overnight", route => route.abort("connectionrefused"));
  await night.make(run, at(1), "IMPROVED");
  await expect(lost).toBeVisible(PUSHED);
  await expect(going).toContainText("1 of 10 days optimized");
  await page.unrouteAll();
  await expect(lost).toHaveCount(0, { timeout: 10_000 });
  await expect(going).toContainText("2 of 10 days optimized");
});

test("a tab whose run cannot be read says so and keeps asking, and a run without a worker is called one", async ({ page }) => {
  // Every value a run may lack is missing: it was never started, planned no day yet, and no time was ever saved.
  const run = { runId: "8f7d2a52-5a0f-4c39-9c86-4a1f0f6b2c11", trigger: "MANUAL", status: "QUEUED", scheduledFor: null, createdAt: "2026-12-18T20:19:06.000Z", startedAt: null, finishedAt: null, planned: [], days: [] };
  await page.route("**/api/clients/overnight/run", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ run, alreadyActive: false }) }));
  let answer: unknown = { schedule: { enabled: false, time: null, version: null, savedAt: null }, run: { ...run, days: undefined }, workerSilent: true };
  await page.route(/\/api\/clients\/overnight$/, route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) }));
  await page.goto("/settings/optimizer?tab=overnight");
  await page.getByRole("button", { name: "Run Now" }).click();
  // An answer without the run's days is not read as a run without days.
  await expect(page.getByRole("alert").filter({ hasText: "Lost contact with the portal. Retrying." })).toBeVisible();
  answer = { schedule: { enabled: false, time: null, version: null, savedAt: null }, run, workerSilent: true };
  await expect(page.getByRole("alert").filter({ hasText: "Lost contact" })).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByRole("group", { name: "The Run Has Not Started" })).toBeVisible();
  await expect(page.locator("[data-save-bar]")).not.toContainText("Last saved");
});
