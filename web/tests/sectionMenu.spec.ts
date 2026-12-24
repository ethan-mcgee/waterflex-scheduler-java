import { expect, test, type Page } from "./portalTest";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { createPrismaClient } from "../lib/portalDatabase";
import { withDefaultClientClock } from "./clientClockFixture";
import { widerText } from "./optimizerPage";

const prisma = createPrismaClient();

/** A page of every section, and of an open customer, whose menu has the longest names. */
const ACCOUNT = `MENU-${Date.now()}`;
const PAGES = [`/customers/${ACCOUNT}`, "/work-orders/schedule", "/technicians", "/branches", "/settings/optimizer", "/dispatch/testing"];
const menu = (page: Page) => page.locator("[data-section-menu]");

test.beforeAll(async () => { await prisma.account.create({ data: { clientId: DEFAULT_CLIENT_ID, accountNumber: ACCOUNT, name: "Menu Test", line1: "1 Test St", city: "Omaha", state: "NE", postalCode: "68102", source: "browser-test", importedAt: new Date() } }); });
test.afterAll(async () => { await prisma.account.deleteMany({ where: { accountNumber: ACCOUNT } }); await prisma.$disconnect(); });

test("every menu name stands on one line inside its link", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const path of PAGES) {
    await page.goto(path);
    await expect(menu(page).getByRole("link").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // Another system may draw the same name a few percent wider, so it has that much room to spare.
    const broken = await widerText(page, () => menu(page).getByRole("link").evaluateAll(links => links.filter(link => {
      const text = document.createRange();
      text.selectNodeContents(link);
      const name = text.getBoundingClientRect(), box = link.getBoundingClientRect(), style = getComputedStyle(link);
      return text.getClientRects().length !== 1 || name.right > box.right - parseFloat(style.paddingRight);
    }).map(link => link.textContent)));
    expect(broken, path).toEqual([]);
  }
});

test.describe("Beside a customer", () => {
  // A customer's page needs a clock to show its dates.
  withDefaultClientClock("Section menu");

  test("a customer's menu stays in view down a long page, and the search starts where the page does", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(`/customers/${ACCOUNT}`);
    const board = menu(page).getByRole("link", { name: "Customer Board" });
    await expect(board).toBeVisible();
    const [search, crumbs] = await Promise.all([page.locator("header [data-customer-search]").boundingBox(), page.getByRole("main").getByRole("link", { name: "Customer Search" }).boundingBox()]);
    if (search === null || crumbs === null) throw new Error("The search or the breadcrumb is not drawn");
    expect(Math.abs(search.x - crumbs.x)).toBeLessThanOrEqual(1);
    const before = await board.boundingBox();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    await expect(board).toBeInViewport({ ratio: 1 });
    const after = await board.boundingBox();
    if (before === null || after === null) throw new Error("The menu is not drawn");
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
  });
});
