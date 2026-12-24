import { test, expect, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { withDefaultClientClock } from "./clientClockFixture";
import { fill, keepSettings, openOptimizer, saveBooking, saveRouting } from "./optimizerPage";

// Optimizer Settings: Booking and Routing and Costs are saved apart, so two people on different tabs never block each
// other, and beside each group of settings an example follows what is typed.

// The Lunch Break tab needs the client's clock, which comes from a branch.
withDefaultClientClock("Optimizer settings");
const prisma = createPrismaClient();
let restore: () => Promise<void>;
test.beforeEach(async () => { restore = await keepSettings(prisma); await saveBooking(prisma); await saveRouting(prisma); });
test.afterEach(async () => { await restore(); });
test.afterAll(async () => { await prisma.$disconnect(); });

const stored = () => prisma.clientSolverSettings.findUniqueOrThrow({ where: { clientId: DEFAULT_CLIENT_ID } });
const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: false });
const save = (page: Page) => page.getByRole("button", { name: "Save Changes" });
const example = (page: Page, name: string) => page.getByRole("group", { name });

test("the tabs are kept in the address, and the old address, the arrow keys and the Back button lead to them", async ({ page }) => {
  await page.goto("/settings/solver");
  await expect(page).toHaveURL(/\/settings\/optimizer$/);
  await expect(page.getByRole("heading", { name: "Optimizer Settings", level: 1 })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText(["Booking", "Routing and Costs", "Lunch Break", "Overnight"]);
  await page.getByLabel("Offers per Search").selectOption("2");
  await tab(page, "Booking").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Routing and Costs")).toBeFocused();
  await expect(page).toHaveURL(/\?tab=routing$/);
  await expect(page.getByRole("region", { name: "Costs" })).toBeVisible();
  await page.keyboard.press("End");
  await expect(page).toHaveURL(/\?tab=overnight$/);
  await expect(page.getByRole("region", { name: "Overnight Run" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/\?tab=booking$/);
  // What was typed is kept from tab to tab, and the Back button walks them the other way.
  await page.goBack();
  await expect(tab(page, "Overnight")).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await page.goBack();
  await expect(page.getByLabel("Offers per Search")).toHaveValue("2");
  await page.goto("/settings/optimizer?tab=nothing");
  await expect(tab(page, "Booking")).toHaveAttribute("aria-selected", "true");
});

test("a tab saves only its own settings, and what is typed on the other one waits", async ({ page }) => {
  const before = await stored();
  await openOptimizer(page, "routing");
  await fill(page, "Regular Pay", "35.5");
  await page.getByLabel("Search Method").selectOption("TABU");
  await tab(page, "Booking").click();
  await expect(page.getByText(/^Last saved \d\d\/\d\d\/\d\d, \d+:\d\d [AP]M$/)).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await page.getByLabel("Offers per Search").selectOption("2");
  await page.getByRole("radio", { name: "Dynamic" }).check();
  await fill(page, "Booked Out At", "75");
  await expect(page.getByText("3 Unsaved Changes")).toBeVisible();
  await save(page).click();
  await expect(page.getByRole("status").filter({ hasText: "The booking settings were saved." })).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await expect(tab(page, "Booking")).toHaveAccessibleName("Booking");
  await expect(tab(page, "Routing and Costs")).toHaveAccessibleName("Routing and Costs (unsaved changes)");
  const booked = await stored();
  expect(booked).toMatchObject({ offerLimit: 2, horizonMode: "DYNAMIC", horizonFullPercent: 75, bookingVersion: before.bookingVersion + 1, routingVersion: before.routingVersion, dailySearch: "TABU_KOPT" });
  expect(booked.regularHourly.toString()).toBe("32");
  expect(booked.routingSavedAt).toEqual(before.routingSavedAt);

  await tab(page, "Routing and Costs").click();
  await expect(page.getByLabel("Regular Pay")).toHaveValue("$35.5");
  await fill(page, "Early Stopping", "20");
  await save(page).click();
  await expect(page.getByRole("status").filter({ hasText: "The routing and cost settings were saved." })).toBeVisible();
  const routed = await stored();
  expect(routed).toMatchObject({ dailySearch: "TABU", unimprovedSearchSeconds: 20, bookingVersion: before.bookingVersion + 1, routingVersion: before.routingVersion + 1 });
  await page.reload();
  await expect(page.getByLabel("Regular Pay")).toHaveValue("$35.50");
  await expect(page.getByLabel("Search Method")).toHaveValue("TABU");
  // Early stopping of 0 is off, which is stored as no limit at all.
  await fill(page, "Early Stopping", "0");
  await save(page).click();
  await expect.poll(async () => (await stored()).unimprovedSearchSeconds).toBeNull();
});

test("a save over newer settings is refused, and theirs are offered", async ({ page }) => {
  // Without the live stream the page does not hear of the other save before it sends its own.
  await page.route(/\/api\/live/, route => route.abort());
  await openOptimizer(page);
  await page.getByLabel("Offers per Search").selectOption("1");
  await saveBooking(prisma, { offerLimit: 3, windowHours: 2 });
  await save(page).click();
  await expect(page.getByText("These settings changed elsewhere.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Load Their Changes" })).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await expect(page.getByLabel("Offers per Search")).toHaveValue("1");
  expect(await stored()).toMatchObject({ offerLimit: 3, windowHours: 2 });
  await page.getByRole("button", { name: "Load Their Changes" }).click();
  await expect(page.getByLabel("Offers per Search")).toHaveValue("3");
  await expect(page.getByLabel("Arrival Window")).toHaveValue("2");
  await expect(page.getByText("These settings changed elsewhere.")).toHaveCount(0);
});

test("a save that fails says so and keeps what was typed, also what was typed while it ran", async ({ page }) => {
  await openOptimizer(page, "routing");
  await fill(page, "Regular Pay", "40");
  await page.route("**/api/clients/settings", route => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Boom" }) }), { times: 1 });
  await save(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "The changes could not be saved. Try again." })).toBeVisible();
  await expect(page.getByLabel("Regular Pay")).toHaveValue("$40");
  const sent = Promise.withResolvers<void>();
  await page.route("**/api/clients/settings", async route => { await sent.promise; await route.continue(); }, { times: 1 });
  await save(page).click();
  await expect(page.getByRole("button", { name: "Saving" })).toBeDisabled();
  await fill(page, "Mileage", "0.7");
  sent.resolve();
  await expect(page.getByText("1 Unsaved Change", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Mileage")).toHaveValue("0.7");
  await expect(page.getByLabel("Regular Pay")).toHaveValue("$40.00");
  await expect(page.getByText("Was $0.67")).toBeVisible();
});

test("a changed field shows what it was, and Discard Changes brings it back", async ({ page }) => {
  await openOptimizer(page);
  const added = page.getByLabel("Weekdays Added");
  await page.getByRole("radio", { name: "Dynamic" }).check();
  await expect(page.getByText("Was Fixed")).toBeVisible();
  await added.fill("1");
  await expect(added).toHaveAccessibleDescription("Was 2 weekdays");
  await added.fill("2");
  await expect(page.getByText("Was 2 weekdays")).toHaveCount(0);
  await page.getByRole("button", { name: "Discard Changes" }).click();
  await expect(page.getByRole("radio", { name: "Fixed" })).toBeChecked();
  await expect(added).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Discard Changes" })).toHaveCount(0);
});

test("more than 240 seconds of searching is said, turns the total red and cannot be saved", async ({ page }) => {
  await openOptimizer(page, "routing");
  const total = example(page, "Searching One Day Takes").getByText("245 s");
  await fill(page, "Optimization Time", "215");
  await expect(total).toHaveCSS("color", "rgb(198, 40, 40)");
  await expect(page.getByRole("alert").filter({ hasText: "Optimization and fairness time together must be at most 240 seconds." })).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await fill(page, "Optimization Time", "210");
  await expect(save(page)).toBeEnabled();
  await fill(page, "Early Stopping", "211");
  await expect(page.getByText("Early stopping must be at most the optimization time.")).toBeVisible();
  await expect(save(page)).toBeDisabled();
});

test("the examples follow what is typed, and the arrival buffer follows the window on Booking before it is saved", async ({ page }) => {
  await openOptimizer(page);
  await expect(example(page, "What a Search Offers").getByText(/^Offer \d$/)).toHaveCount(4);
  await page.getByLabel("Offers per Search").selectOption("1");
  await page.getByLabel("Arrival Window").selectOption("2");
  await expect(example(page, "What a Search Offers")).toContainText("1 appointment to choose from, with a 2 hour arrival window.");
  // A blank or impossible number keeps the example it had, from the saved settings.
  const horizon = example(page, "How Far Ahead Customers Can Book"), before = await horizon.getByRole("row").count();
  await fill(page, "Horizon Length", "");
  await expect(page.getByText("Horizon Length must be 1 to 15.")).toBeVisible();
  await expect(horizon.getByRole("row")).toHaveCount(before);
  await fill(page, "Horizon Length", "15");
  await expect(horizon.getByRole("row")).toHaveCount(before + 1);
  await page.getByRole("radio", { name: "Dynamic" }).check();
  await expect(horizon.locator('[data-kind="added"]')).toHaveCount(2);
  await fill(page, "Weekdays Added", "3");
  await expect(horizon.locator('[data-kind="added"]')).toHaveCount(3);

  await tab(page, "Routing and Costs").click();
  await expect(example(page, "Arrival Buffer")).toContainText("The last 30 min of a 2 hour window stay free.");
  await expect(example(page, "Arrival Buffer")).toContainText("8 AM to 10 AM");
  await fill(page, "Travel Buffer", "50");
  await expect(example(page, "Travel Buffer")).toContainText("A 20 min drive is planned as 35 min.");
  await expect(example(page, "An Example Day Costs")).toContainText("$344.20");
  await fill(page, "Regular Pay", "40");
  await expect(example(page, "An Example Day Costs")).toContainText("$408.20");
});

test("each i explains its section's settings, and closes on its X, Escape or a press outside", async ({ page }) => {
  for (const [open, sections] of [["booking", { Offers: ["Offers per Search", "Arrival Window", "Window Threshold"], "Booking Horizon": ["Fixed", "Dynamic", "Horizon Length"] }],
    ["routing", { Costs: ["Regular Pay", "Overtime Pay", "Mileage", "Fairness Budget"], Buffers: ["Travel Buffer", "Plus per Drive", "Arrival Buffer", "At Least", "At Most"],
      "Search Time": ["Search Method", "Optimization Time", "Fairness Time", "Early Stopping"] }],
    ["lunch", { "Lunch Window": ["Lunch", "Lunch Length", "Earliest Start", "Latest End"], "Lunch on the Route": ["Lunch, Then Drive", "Drive, Then Lunch"] }],
    ["overnight", { "Overnight Run": ["Run Every Night", "Run Time", "Run Now"] }]] as const) {
    await openOptimizer(page, open);
    for (const [name, settings] of Object.entries<readonly string[]>(sections)) {
      const about = page.getByRole("button", { name: `About ${name}` }), popup = page.getByRole("dialog", { name: `About ${name}` });
      await about.click();
      await expect(popup.getByRole("term")).toHaveText(settings.map(setting => new RegExp(`^${setting}`)));
      const box = await popup.boundingBox(), window = page.viewportSize();
      if (box === null || window === null) throw new Error("Expected the popup on screen");
      expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= window.width && box.y + box.height <= window.height, `${name} fits the window`).toBe(true);
      await page.keyboard.press("Escape");
      await expect(popup).toBeHidden();
      await expect(about).toBeFocused();
      await page.keyboard.press("Enter");
      await popup.getByRole("button", { name: "Close" }).click();
      await expect(popup).toBeHidden();
      await about.click();
      await page.getByRole("heading", { level: 1 }).click();
      await expect(popup).toBeHidden();
    }
  }
  await openOptimizer(page);
  await page.getByRole("radio", { name: "Dynamic" }).check();
  await page.getByRole("button", { name: "About Booking Horizon" }).click();
  await expect(page.getByRole("dialog").getByRole("term")).toHaveText([/^Fixed/, /^Dynamic/, /^Booked Out At/, /^Weekdays Added/, /^Longest Horizon/]);
  await expect(page.getByRole("dialog")).toContainText("The dashed days on the calendar are not open yet");
});

test("nothing moves for someone who asked for less motion", async ({ page }) => {
  const motion = async () => {
    await openOptimizer(page);
    await page.getByRole("radio", { name: "Dynamic" }).check();
    const plus = await page.locator('[data-kind="added"] svg').last().evaluate(icon => getComputedStyle(icon.parentElement ?? icon).animationName);
    await tab(page, "Routing and Costs").click();
    return { plus, bar: await example(page, "Searching One Day Takes").locator("[data-part]").first().evaluate(part => getComputedStyle(part).transitionDuration) };
  };
  expect((await motion()).plus).not.toBe("none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await motion()).toEqual({ plus: "none", bar: "0s" });
});

test("a new client's first save holds both tabs, and nothing is made up for it before", async ({ page, context }) => {
  const client = await prisma.client.create({ data: { id: `optimizer-new-${Date.now()}`, name: "New settings fixture" } });
  try {
    await context.addCookies([{ name: "wf_client", value: client.id, url: "http://127.0.0.1:13000" }]);
    await openOptimizer(page);
    await expect(page.getByText("This client has no settings yet.")).toBeVisible();
    await expect(page.getByText("An example shows here once these settings are filled in.")).toHaveCount(2);
    for (const mode of ["Fixed", "Dynamic"]) await expect(page.getByRole("radio", { name: mode })).not.toBeChecked();
    await page.getByLabel("Offers per Search").selectOption("3");
    await page.getByLabel("Arrival Window").selectOption("4");
    await fill(page, "Window Threshold", "2");
    await page.getByRole("radio", { name: "Fixed" }).check();
    await fill(page, "Horizon Length", "5");
    await expect(page.locator("[data-example-calendar]")).toBeVisible();
    await expect(save(page)).toBeDisabled();
    // Lunch is planned with these settings, so its tab says to save them first and leads back; what is typed stays.
    await tab(page, "Lunch Break").click();
    await expect(page.getByText("Save Booking and Routing and Costs first. Lunch is planned with them.")).toBeVisible();
    await expect(page.locator("[data-save-bar]")).toHaveCount(0);
    await tab(page, "Overnight").click();
    await expect(page.getByText("Save Booking and Routing and Costs first. A run plans with them.")).toBeVisible();
    await expect(page.locator("[data-save-bar]")).toHaveCount(0);
    await page.getByRole("button", { name: "Open Booking" }).click();
    await expect(page.getByLabel("Horizon Length")).toHaveValue("5");
    await tab(page, "Routing and Costs").click();
    // The buffer every client was given is filled in; the rest is the client's to choose.
    await expect(page.getByLabel("At Most")).toHaveValue("60");
    await expect(page.getByLabel("Regular Pay")).toHaveValue("");
    for (const [label, text] of [["Regular Pay", "30"], ["Overtime Pay", "45"], ["Mileage", "0.67"], ["Fairness Budget", "2"], ["Travel Buffer", "20"], ["Plus per Drive", "5"], ["Optimization Time", "60"],
      ["Fairness Time", "30"]] as const) await fill(page, label, text);
    await expect(save(page)).toBeDisabled();
    await page.getByLabel("Search Method").selectOption("TABU_KOPT");
    await save(page).click();
    await expect(page.getByRole("status").filter({ hasText: "The settings were saved." })).toBeVisible();
    await expect(page.getByText(/^Last saved /)).toBeVisible();
    // The client still has no branch, and so no clock to put a lunch on.
    await tab(page, "Lunch Break").click();
    await expect(page.getByText("Add a branch first. Lunch times are in the client's time zone, which comes from its main branch.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open Branches" })).toHaveAttribute("href", "/branches");
    await tab(page, "Overnight").click();
    await expect(page.getByText("Add a branch first. The run time is in the client's time zone, which comes from its main branch.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Run Now" })).toHaveCount(0);
    const saved = await prisma.clientSolverSettings.findUniqueOrThrow({ where: { clientId: client.id } });
    // A fixed horizon never asked for the dynamic one's values, so none are stored.
    expect(saved).toMatchObject({ offerLimit: 3, bookingHorizonWeekdays: 5, horizonMode: "FIXED", horizonLeadWeekdays: null, horizonFullPercent: null, unimprovedSearchSeconds: null, bookingVersion: 0, routingVersion: 0 });
    // Its first Dynamic horizon has to be chosen, never assumed.
    await tab(page, "Booking").click();
    await page.getByRole("radio", { name: "Dynamic" }).check();
    await expect(page.getByLabel("Booked Out At")).toHaveValue("");
    await expect(page.getByText("Booked Out At must be 50 to 100.")).toBeVisible();
    await expect(save(page)).toBeDisabled();
  } finally {
    await prisma.clientLunchRule.deleteMany({ where: { clientId: client.id } });
    await prisma.clientSolverSettings.deleteMany({ where: { clientId: client.id } });
    await prisma.client.delete({ where: { id: client.id } });
  }
});

test("typing in an amount reached with the Tab key replaces it, as in every other field", async ({ page }) => {
  await openOptimizer(page, "routing");
  const regular = page.getByLabel("Regular Pay"), overtime = page.getByLabel("Overtime Pay");
  await expect(regular).toHaveValue("$32.00");
  await page.getByRole("button", { name: "About Costs" }).focus();
  await page.keyboard.press("Tab");
  await expect(regular).toBeFocused();
  await page.keyboard.type("35");
  await page.keyboard.press("Tab");
  await expect(regular).toHaveValue("$35");
  await page.keyboard.type("52.5");
  await expect(overtime).toHaveValue("52.5");
  // A press puts the caret where it lands, so an amount can also be corrected in place.
  await regular.click();
  await page.keyboard.press("End");
  await page.keyboard.type(".25");
  await expect(regular).toHaveValue("35.25");
});
