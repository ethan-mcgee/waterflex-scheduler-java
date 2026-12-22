import { test, expect, type Page } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { CLIENT_COOKIE } from "../lib/clients";

// The Help Center, whose feedback is kept for each client apart, and the rail that opens over the page.

const prisma = createPrismaClient();
const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const mine = `help-${run}`, other = `help-other-${run}`, clients = { in: [mine, other] };
const feedback = (page: Page) => page.locator("[data-feedback]");
const rail = (page: Page) => page.getByRole("navigation", { name: "Sections" });
const openRail = (page: Page) => rail(page).getByRole("button", { name: "Show section names" }).click();
const opened = (page: Page) => page.locator("[data-rail-open]");

test.beforeAll(async () => { for (const id of [mine, other]) await prisma.client.create({ data: { id, name: id } }); });
test.beforeEach(async ({ context, baseURL }) => {
  if (baseURL === undefined) throw new Error("The browser tests have no base URL");
  await context.addCookies([{ name: CLIENT_COOKIE, value: mine, url: baseURL }]);
});
test.afterEach(async () => { await prisma.portalFeedback.deleteMany({ where: { clientId: clients } }); });
test.afterAll(async () => { await prisma.client.deleteMany({ where: { id: clients } }); await prisma.$disconnect(); });

test("feedback is sent from the Help Center and listed there, for this client only", async ({ page }) => {
  await prisma.portalFeedback.create({ data: { clientId: other, name: "Someone Else", message: "Not for this client" } });
  await page.goto("/branches");
  await rail(page).getByRole("link", { name: "Help Center" }).click();
  await expect(page.getByRole("heading", { name: "Help Center", level: 1 })).toBeVisible();
  await expect(page.getByText("No feedback was sent yet.")).toBeVisible();
  // It has no other pages, so no menu: the page starts beside the rail.
  await expect(page.locator("[data-section-menu]")).toBeHidden();
  const [bar, main] = await Promise.all([rail(page).boundingBox(), page.getByRole("main").boundingBox()]);
  if (bar === null || main === null) throw new Error("The rail or the page is not drawn");
  expect(main.x).toBe(bar.x + bar.width);

  const send = page.getByRole("button", { name: "Send Feedback" }), problem = page.locator("form").getByRole("alert");
  await send.click();
  await expect(problem).toHaveText("Enter your name.");
  await page.getByLabel("Name", { exact: true }).fill("Sam Lee");
  await page.getByLabel("Email (Optional)").fill("sam");
  await send.click();
  await expect(problem).toHaveText("Enter a valid email address, or leave it empty.");
  await page.getByLabel("Email (Optional)").fill("sam@example.invalid");
  await page.getByLabel("Your Feedback and Ideas").fill("The archive is easy to search.");
  await send.click();
  await expect(feedback(page)).toHaveCount(1);
  await expect(feedback(page)).toContainText("The archive is easy to search.");
  await expect(feedback(page).getByRole("link")).toHaveAttribute("href", "mailto:sam@example.invalid");
  await expect(page.getByLabel("Your Feedback and Ideas")).toHaveValue("");
  // The name is kept for next time.
  await page.reload();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Sam Lee");
  // Without an email, none is stored as null.
  await page.getByLabel("Your Feedback and Ideas").fill("No reply needed.");
  await send.click();
  await expect(feedback(page)).toHaveCount(2);
  expect(await prisma.portalFeedback.findMany({ where: { clientId: mine }, orderBy: { createdAt: "asc" }, select: { name: true, email: true } })).toEqual([{ name: "Sam Lee", email: "sam@example.invalid" }, { name: "Sam Lee", email: null }]);
  const refused = await page.request.post("/api/help/feedback", { data: { name: "Sam", email: "", message: "Hello" } });
  expect([refused.status(), await refused.json()]).toEqual([400, { error: "Give your name and your feedback, and a valid email address if you add one." }]);
});

test("feedback sent elsewhere reaches the open page, and what is being typed stays", async ({ page }) => {
  await page.goto("/help");
  await page.getByLabel("Your Feedback and Ideas").fill("Half a thought");
  await prisma.portalFeedback.create({ data: { clientId: mine, name: "Ana", message: "Sent from another desk" } });
  await expect(feedback(page)).toContainText("Sent from another desk", PUSHED);
  await expect(page.getByLabel("Your Feedback and Ideas")).toHaveValue("Half a thought");
});

test("the rail opens over the page with the section's menu beside it, and nothing on the page moves", async ({ page }) => {
  await page.goto("/settings/reason-codes");
  const content = page.locator("main"), before = await content.boundingBox(), menu = page.getByRole("navigation", { name: "Pages", exact: true });
  await expect(opened(page)).toHaveCount(0);
  await openRail(page);
  await expect(rail(page).getByText("Work Orders", { exact: true })).toBeVisible();
  expect(await content.boundingBox()).toEqual(before);
  const railBox = await rail(page).boundingBox(), menuBox = await menu.boundingBox();
  if (railBox === null || menuBox === null) throw new Error("The rail or the menu is not drawn");
  expect(menuBox.x).toBeGreaterThanOrEqual(railBox.x + railBox.width);

  // Escape, its own button and a press beside it each close it; the press does nothing else.
  await page.keyboard.press("Escape");
  await expect(opened(page)).toHaveCount(0);
  await openRail(page);
  await rail(page).getByRole("button", { name: "Close" }).click();
  await expect(opened(page)).toHaveCount(0);
  await openRail(page);
  const add = await page.getByRole("button", { name: /^Add/ }).first().boundingBox();
  if (add === null) throw new Error("The page has no button to press through the open rail");
  await page.mouse.click(add.x + add.width / 2, add.y + add.height / 2);
  await expect(opened(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/reason-codes$/);

  // Going to a section closes it, and so does a page of the open section.
  await openRail(page);
  await menu.getByRole("link", { name: "Accounts" }).click();
  await expect(page).toHaveURL(/\/settings\/accounts$/);
  await expect(opened(page)).toHaveCount(0);
  await openRail(page);
  await rail(page).getByRole("link", { name: "Customers" }).click();
  await expect(page).toHaveURL(/\/customers$/);
  await expect(opened(page)).toHaveCount(0);
});
