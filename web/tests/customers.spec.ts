import { test, expect, type Locator, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { customerHref } from "../lib/customerSections";
import { addCalendarDays, todayInTz } from "../lib/date";
import { shortDate } from "../lib/customerWorkOrdersCore";
import { initialAvailability } from "../lib/technicianAvailability";
import { withDefaultClientClock } from "./clientClockFixture";

// The Customers section: finding a customer, their board and pages, what the portal keeps about them, and that every
// open page follows changes made elsewhere within five seconds (AGENTS.md, live updates).

const prisma = createPrismaClient();
withDefaultClientClock("Customers");

const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const ZONE = "America/Chicago";
const today = todayInTz(ZONE);
const other = `customers-other-${run}`;
/** A number an address must escape: a space, a slash, a percent sign and a hash. */
const ODD = `Q ${run}/7%#`;
const MAIN = `Q${run}-1`, NEAR = `Q${run}-2`, BARE = `Q${run}-3`, OTHERS = `Q${run}-9`;
const NAME = `Quill Harbor ${run}`;
const orders: number[] = [];

const account = (clientId: string, accountNumber: string, more: { name?: string; phone?: string; email?: string; line1?: string; lat?: number; lng?: number }) =>
  prisma.account.create({ data: { clientId, accountNumber, line1: "1 Test St", city: "Omaha", state: "NE", postalCode: "68102", source: "browser-test", importedAt: new Date(), ...more } });
const idOf = async (accountNumber: string) => (await prisma.account.findUniqueOrThrow({ where: { clientId_accountNumber: { clientId: DEFAULT_CLIENT_ID, accountNumber } } })).id;
const day = (date: string, time: string) => new Date(`${date}T${time}:00Z`);

test.beforeAll(async () => {
  await prisma.client.create({ data: { id: other, name: `Other dealership ${run}` } });
  await account(other, OTHERS, { name: `Quill Elsewhere ${run}` });
  const main = await account(DEFAULT_CLIENT_ID, MAIN, { name: NAME, phone: "4025550142", email: "quill@example.invalid", line1: `${run} Harborview Ln`, lat: 41.25, lng: -95.95 });
  await account(DEFAULT_CLIENT_ID, NEAR, { name: `Neighbor ${run}`, lat: 41.251, lng: -95.951 });
  await account(DEFAULT_CLIENT_ID, BARE, {});
  await account(DEFAULT_CLIENT_ID, ODD, { name: `Odd Number ${run}` });
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: `CU${run}`, name: `Customer check ${run}`, estDurationMin: 60 } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Customer Tech ${run}`, color: "#2563eb", homeLat: 41.2, homeLng: -95.9,
    shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020) } });
  const customer = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: main.id, firstName: "Quill", lastName: "Harbor", phone: "4025550142", email: "quill@example.invalid",
    addresses: { create: { line1: "1 Test St", city: "Omaha", state: "NE", postalCode: "68102" } } }, include: { addresses: true } });
  const addressId = customer.addresses[0]?.id ?? "";
  for (const [index, status] of (["COMPLETED", "CANCELLED", "SCHEDULED", "PENDING"] as const).entries()) {
    const date = addCalendarDays(today, index * 7 - 21);
    const job = await prisma.job.create({ data: { customerId: customer.id, addressId, serviceId: service.id, durationMin: 60, status, createdAt: day(addCalendarDays(today, index * 7 - 30), "15:00"),
      ...(status === "SCHEDULED" ? { purchaseOrder: "PO-77", customerRequest: "Use the side door", callFirst: true } : {}),
      ...(status === "PENDING" ? {} : { appointment: { create: { technicianId: technician.id, serviceDate: day(date, "00:00"), windowStart: day(date, "14:00"), windowEnd: day(date, "18:00"),
        plannedStart: day(date, "15:00"), plannedEnd: day(date, "16:00"), sequence: 0, ...(status === "CANCELLED" ? { cancelledAt: new Date(), cancellationReason: "Customer moved" } : {}) } } }) } });
    orders.push(job.orderNumber);
  }
});

test.afterAll(async () => {
  const mine = { clientId: { in: [DEFAULT_CLIENT_ID, other] }, source: "browser-test" };
  await prisma.appointment.deleteMany({ where: { job: { customer: { account: mine } } } });
  await prisma.job.deleteMany({ where: { customer: { account: mine } } });
  await prisma.address.deleteMany({ where: { customer: { account: mine } } });
  await prisma.customer.deleteMany({ where: { account: mine } });
  await prisma.account.deleteMany({ where: mine });
  await prisma.technician.deleteMany({ where: { name: `Customer Tech ${run}` } });
  await prisma.serviceCatalog.deleteMany({ where: { code: `CU${run}` } });
  await prisma.client.delete({ where: { id: other } });
  await prisma.$disconnect();
});

const search = (page: Page) => page.getByRole("combobox", { name: "Search customers" });
/** Types into the search until the page answers: what is typed before it is ready is lost. */
async function find(page: Page, text: string) {
  await expect(async () => {
    await search(page).fill("");
    await search(page).fill(text);
    await expect(search(page)).toHaveAttribute("aria-expanded", "true", { timeout: 2_000 });
  }).toPass();
}
const open = (page: Page, number: string, path: Parameters<typeof customerHref>[1] = "") => page.goto(customerHref(number, path));
const markDocument = (page: Page) => page.evaluate(() => { Reflect.set(window, "liveTestMark", true); });
const documentKept = (page: Page) => page.evaluate(() => Reflect.get(window, "liveTestMark") === true);
/** Presses a button until the window it opens is there, as a press before the page is ready does nothing. */
async function openDialog(page: Page, button: string, title: string) {
  const dialog = page.getByRole("dialog", { name: title });
  await expect(async () => { await page.getByRole("button", { name: button, exact: true }).click(); await expect(dialog).toBeVisible({ timeout: 1_000 }); }).toPass();
  return dialog;
}

test.describe("Search", () => {
  test("the search page has no side menu, and an open customer brings theirs", async ({ page }) => {
    const menu = page.locator("[data-section-menu]"), content = page.getByRole("main");
    await page.goto("/customers");
    await expect(search(page)).toBeVisible();
    await expect(menu).toBeHidden();
    const [rail, main] = await Promise.all([page.getByRole("navigation", { name: "Sections" }).boundingBox(), content.boundingBox()]);
    if (rail === null || main === null) throw new Error("The rail or the page is not drawn");
    expect(main.x).toBe(rail.x + rail.width);
    await open(page, MAIN);
    await expect(menu.getByRole("link", { name: "Customer Board" })).toBeVisible();
    // Going back by the breadcrumb, without a reload, takes the menu away again.
    await page.getByRole("main").getByRole("link", { name: "Customer Search" }).click();
    await expect(page).toHaveURL(/\/customers$/);
    await expect(menu).toBeHidden();
  });

  test("a customer is found by number, name, address or phone, with what matched marked, and opens with Enter", async ({ page }) => {
    await page.goto("/customers");
    await expect(page.locator("[data-portal-frame]")).toHaveAttribute("data-section", "customers");
    const option = page.getByRole("option").filter({ hasText: MAIN });
    for (const [typed, marked] of [[MAIN.toLowerCase(), MAIN], [NAME, NAME], [`${run} harbor`, `${run} Harbor`], ["555-0142", "555-0142"]] as const) {
      await find(page, typed);
      await expect(option).toBeVisible();
      await expect(option.locator("mark")).toHaveText(marked);
    }
    await find(page, MAIN);
    await expect(option).toHaveAttribute("aria-selected", "true");
    // The results open right under the box, not at the foot of the page.
    const [box, list] = await Promise.all([search(page).boundingBox(), page.getByRole("listbox").boundingBox()]);
    if (box === null || list === null) throw new Error("The search and its results are not on the page");
    expect(list.y - (box.y + box.height)).toBeLessThan(24);
    await search(page).press("Enter");
    await expect(page.getByRole("heading", { name: `Acct ${MAIN} | ${NAME}` })).toBeVisible();

    // From a customer, the top bar's search leads to another one.
    await find(page, `Neighbor ${run}`);
    await page.getByRole("option").filter({ hasText: NEAR }).click();
    await expect(page.getByRole("heading", { name: `Acct ${NEAR} | Neighbor ${run}` })).toBeVisible();
  });

  test("the Work Orders header finds a customer by number or name, and an invoice, and opens it", async ({ page }) => {
    const invoice = `INV-${run}`;
    await prisma.invoice.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: await idOf(MAIN), source: "browser-test", externalId: invoice, status: "Paid", invoiceDate: day(today, "00:00"), total: "12.50" } });
    for (const [path, typed, heading] of [["/work-orders/schedule", MAIN, `Acct ${MAIN} | ${NAME}`], ["/work-orders/follow-up", `Neighbor ${run}`, `Acct ${NEAR} | Neighbor ${run}`], ["/work-orders/archive", invoice, `Invoice ${invoice}`]] as const) {
      await page.goto(path);
      await expect(search(page)).toHaveCount(1);
      await find(page, typed);
      await expect(page.getByRole("listbox", { name: "Matching customers" }).getByRole("option")).toHaveCount(1);
      await search(page).press("Enter");
      await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
    }
  });

  test("another dealership's customers are never found or opened", async ({ page }) => {
    await page.goto("/customers");
    await find(page, `Quill Elsewhere ${run}`);
    await expect(page.getByText("No customer matches")).toBeVisible();
    await open(page, OTHERS);
    await expect(page.getByRole("heading", { name: "No Such Account for This Dealership" })).toBeVisible();
    for (const [path, body] of [["tasks", { task: { type: "Reminder", assignee: null, dueDate: today, subject: "Crossed", description: null, repeat: null }, createdBy: "Tester" }],
      ["activities", { occurredAt: `${addCalendarDays(today, -1)}T09:00`, type: "Email", callerName: null, description: "Crossed", createdBy: "Tester", task: null }]] as const)
      expect((await page.request.post(`/api/customers/${OTHERS}/${path}`, { data: body })).status(), path).toBe(404);
    expect((await page.request.patch(`/api/customers/${OTHERS}/profile`, { data: { version: 0, remark: "Crossed", phone: null, email: null, textOptOut: false, emailOptOut: false } })).status()).toBe(404);
    expect(await prisma.accountTask.count({ where: { account: { clientId: other } } })).toBe(0);
  });

  test("switching the dealership on a customer's page says it has no such account, with a way back", async ({ page }) => {
    await open(page, MAIN);
    await expect(async () => { await page.locator("[data-dealership-menu]").click(); await expect(page.getByRole("menu")).toBeVisible({ timeout: 1_000 }); }).toPass();
    await page.getByRole("menuitemradio", { name: `Other dealership ${run}` }).click();
    await expect(page.getByRole("heading", { name: "No Such Account for This Dealership" })).toBeVisible();
    await page.getByRole("link", { name: "Search Customers" }).click();
    await expect(page).toHaveURL(/\/customers$/);
  });
});

test.describe("Board and pages", () => {
  test("an account number that an address must escape opens every page", async ({ page }) => {
    for (const [path, title] of [["", `Acct ${ODD} | Odd Number ${run}`], ["billing", "Billing & Statements"], ["deliveries", "Deliveries"], ["work-orders", "Work Orders"], ["map", "Maps"], ["services", "Services"], ["transactions", "Transactions"], ["equipment", "Equipment"], ["details", "Customer Details"], ["tasks", "Tasks & Activities"]] as const) {
      await open(page, ODD, path);
      if (path !== "map") await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Pages", exact: true }).locator("[aria-current=page]")).toHaveCount(1);
    }
    expect((await page.request.patch(`/api/customers/${encodeURIComponent(ODD)}/profile`, { data: { version: 0, remark: "Escaped", phone: null, email: null, textOptOut: false, emailOptOut: false } })).status()).toBe(200);
    await open(page, ODD);
    await expect(page.getByText("Escaped")).toBeVisible();
  });

  test("what the portal does not have is said, never shown as zero or none", async ({ page }) => {
    await open(page, BARE);
    await expect(page.getByRole("heading", { name: `Acct ${BARE} | Name not given` })).toBeVisible();
    await expect(page.getByText("No phone on file")).toBeVisible();
    await expect(page.getByRole("region", { name: "Balances" })).toContainText("Balances have not been imported for this dealership yet.");
    await expect(page.getByRole("region", { name: "Map", exact: true })).toContainText("WaterFlex has no location for this account.");
    await expect(page.getByRole("main")).not.toContainText("$");
    await open(page, BARE, "map");
    await expect(page.getByRole("heading", { name: "No Location" })).toBeVisible();
  });

  test("the board's cards are chosen and ordered, and stay that way in this browser", async ({ page }) => {
    const cards = () => page.locator("section[data-board-card]").evaluateAll(items => items.map(item => item.getAttribute("data-board-card")));
    await open(page, MAIN);
    expect((await cards()).slice(0, 2)).toEqual(["services", "balances"]);
    const dialog = await openDialog(page, "Customize Board", "Customize Board");
    await dialog.getByRole("checkbox", { name: "Services" }).uncheck();
    await dialog.getByRole("button", { name: "Move Work Orders up" }).click();
    await dialog.getByRole("button", { name: "Move Work Orders up" }).click();
    await dialog.locator("li[data-board-card=map]").dragTo(dialog.locator("li[data-board-card=services]"));
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("region", { name: "Services" })).toHaveCount(0);
    const chosen = ["map", "work-orders", "balances", "deliveries", "transactions", "invoices", "equipment"];
    await expect.poll(cards).toEqual(chosen);
    await open(page, NEAR);
    expect(await cards()).toEqual(chosen);
  });

  test("the map page shows the customers near by and opens one", async ({ page }) => {
    await open(page, MAIN, "map");
    await expect(async () => { await page.getByLabel("View All").check(); await expect(page.locator(`[data-neighbour="${NEAR}"]`)).toBeVisible({ timeout: 2_000 }); }).toPass();
    await page.locator(`[data-neighbour="${NEAR}"]`).click();
    await expect(page.locator("[data-chosen-neighbour]")).toContainText(`Account ${NEAR}`);
    await page.getByRole("link", { name: "Open Customer" }).click();
    await expect(page.getByRole("heading", { name: `Acct ${NEAR} | Neighbor ${run}` })).toBeVisible();
  });
});

test.describe("Coming back to a customer", () => {
  test.use({ viewport: { width: 1280, height: 600 } });
  const rail = (page: Page, section: string) => page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: section, exact: true });
  const scrollY = (page: Page) => page.evaluate(() => window.scrollY);
  /** Scrolls the customer's page down once it is there: the gray shapes drawn before it are shorter. */
  async function scrollDown(page: Page, to: number) {
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
    await page.evaluate(top => window.scrollTo(0, top), to);
    await expect.poll(() => scrollY(page)).toBe(to);
  }
  /** Goes to another section and waits for its page, whose own heading replaces the customer's. */
  async function leave(page: Page, section = "Technicians", address = /\/technicians$/) {
    await rail(page, section).click();
    await expect(page).toHaveURL(address);
    await expect(page.getByRole("heading", { name: new RegExp(MAIN) })).toHaveCount(0);
  }
  const boardTitle = (page: Page) => page.getByRole("heading", { name: `Acct ${MAIN} | ${NAME}` });

  test("the Customers icon opens the customer's board where it was left, as it was left", async ({ page }) => {
    await page.goto("/customers");
    await find(page, MAIN);
    await search(page).press("Enter");
    await expect(boardTitle(page)).toBeVisible();
    const information = page.getByRole("button", { name: "Customer information" });
    await information.click();
    await expect(information).toHaveAttribute("aria-expanded", "false");
    await scrollDown(page, 260);
    const card = page.getByRole("region", { name: "Transactions" });
    const before = await card.boundingBox();
    await leave(page);
    // The page left behind may be reloaded: the place is the browser tab's.
    await page.reload();
    await rail(page, "Customers").click();
    await expect(page).toHaveURL(new RegExp(`${customerHref(MAIN)}$`));
    await expect(boardTitle(page)).toBeAttached();
    await expect.poll(() => scrollY(page)).toBe(260);
    await expect(information).toHaveAttribute("aria-expanded", "false");
    expect((await card.boundingBox())?.y).toBe(before?.y);
  });

  test("it opens the page they were on, with the view chosen there or the record open there", async ({ page }) => {
    // Low enough that these short pages scroll too.
    await page.setViewportSize({ width: 1280, height: 320 });
    for (const address of [`${customerHref(MAIN, "transactions")}?from=2026-02-01`, `${customerHref(MAIN, "billing")}?view=statements`, customerHref(MAIN, "work-orders", orders[2]), customerHref(ODD, "tasks")]) {
      await page.goto(address);
      await scrollDown(page, 40);
      await leave(page);
      await rail(page, "Customers").click();
      await expect.poll(() => { const { pathname, search: query } = new URL(page.url()); return pathname + query; }).toBe(address);
      await expect.poll(() => scrollY(page), address).toBe(40);
    }
  });

  test("finished tasks that were opened are open again, so the page is as long as it was", async ({ page }) => {
    const accountId = await idOf(BARE);
    await prisma.accountTask.createMany({ data: Array.from({ length: 12 }, (_, index) => ({ accountId, type: "Reminder", dueDate: day(today, "00:00"), subject: `Finished ${index}`, createdBy: "Tester", completedAt: new Date(), completedBy: "Tester" })) });
    await open(page, BARE, "tasks");
    await scrollDown(page, 0);
    await page.getByText("Finished Tasks (12)").click();
    await scrollDown(page, 400);
    await leave(page);
    await rail(page, "Customers").click();
    await expect(page.getByText("Finished 11")).toBeAttached();
    await expect.poll(() => scrollY(page)).toBe(400);
  });

  test("the search stays a press away, and opening it forgets the customer", async ({ page }) => {
    await open(page, MAIN);
    await expect(boardTitle(page)).toBeVisible();
    await rail(page, "Customers").click();
    await expect(page).toHaveURL(/\/customers$/);
    await expect(search(page)).toBeVisible();
    await leave(page);
    await rail(page, "Customers").click();
    await expect(page).toHaveURL(/\/customers$/);
  });

  test("a customer opened by any other link starts at its top", async ({ page }) => {
    await open(page, MAIN);
    await scrollDown(page, 260);
    await leave(page, "Work Orders", /\/work-orders\/schedule/);
    await find(page, MAIN);
    await search(page).press("Enter");
    await expect(boardTitle(page)).toBeVisible();
    await expect.poll(() => scrollY(page)).toBe(0);
  });

  test("the browser's Back returns to the same place", async ({ page }) => {
    await open(page, MAIN);
    await scrollDown(page, 260);
    await leave(page);
    await page.goBack();
    await expect(boardTitle(page)).toBeAttached();
    await expect.poll(() => scrollY(page)).toBe(260);
  });

  test("each dealership has its own: another one's customer is never come back to", async ({ page }) => {
    const dealership = async (name: string | RegExp) => {
      await expect(async () => { await page.locator("[data-dealership-menu]").click(); await expect(page.getByRole("menu")).toBeVisible({ timeout: 1_000 }); }).toPass();
      await page.getByRole("menuitemradio", { name }).click();
    };
    const { name: own } = await prisma.client.findUniqueOrThrow({ where: { id: DEFAULT_CLIENT_ID } });
    await open(page, MAIN);
    await expect(boardTitle(page)).toBeVisible();
    await leave(page);
    await dealership(`Other dealership ${run}`);
    await expect(page.locator("[data-dealership-menu]")).toHaveText(`Other dealership ${run}`);
    await rail(page, "Customers").click();
    await expect(page).toHaveURL(/\/customers$/);
    // An account the dealership does not have is not a place to come back to either.
    await open(page, MAIN);
    await expect(page.getByRole("heading", { name: "No Such Account for This Dealership" })).toBeVisible();
    await leave(page);
    await expect(rail(page, "Customers")).toHaveAttribute("href", "/customers");
    // The first dealership's customer is still there to come back to.
    await dealership(own);
    await expect(page.locator("[data-dealership-menu]")).toHaveText(own);
    await rail(page, "Customers").click();
    await expect(boardTitle(page)).toBeVisible();
  });
});

test.describe("Work orders", () => {
  test("the list says where each stands, and each opens with the ones before and after it", async ({ page }) => {
    const [completed, cancelled, scheduled, waiting] = orders;
    await open(page, MAIN, "work-orders");
    const row = (number: number | undefined) => page.locator(`tr[data-order="${number}"]`);
    await expect(row(completed)).toContainText(`Completed on ${shortDate(addCalendarDays(today, -21))}`);
    await expect(row(cancelled)).toContainText("Was scheduled for");
    await expect(row(scheduled)).toContainText("Scheduled for");
    await expect(row(waiting)).toContainText("Not scheduled yet");
    // The latest taken in is first.
    expect(await page.locator("tr[data-order]").evaluateAll(rows => rows.map(item => Number(item.getAttribute("data-order"))))).toEqual([...orders].reverse());

    await row(scheduled).getByRole("link").click();
    await expect(page.getByRole("heading", { name: `Work Order ${scheduled}` })).toBeVisible();
    await expect(page.getByText("PO-77")).toBeVisible();
    await expect(page.getByText("Use the side door")).toBeVisible();
    // Back is at the left, the orders beside it at the right; the message is on the technician's row, as designed.
    const at = (item: Locator) => item.evaluate(node => { const box = node.getBoundingClientRect(); return { left: box.left, top: box.top }; });
    const [back, next, technician, message] = await Promise.all([at(page.getByRole("link", { name: "Back to all work orders" })), at(page.getByRole("link", { name: /^Next work order/ })),
      at(page.getByText("Technician", { exact: true })), at(page.getByText("Message to Technician", { exact: true }))]);
    expect(back.left).toBeLessThan(400);
    expect(next.left).toBeGreaterThan(720);
    expect(message.top).toBe(technician.top);
    await page.getByRole("link", { name: `Next work order, ${cancelled}` }).click();
    await expect(page.getByText("Customer moved")).toBeVisible();
    await page.getByRole("link", { name: `Next work order, ${completed}` }).click();
    await expect(page.getByRole("heading", { name: `Work Order ${completed}` })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Next work order/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: `Previous work order, ${cancelled}` })).toBeVisible();

    // Printed, the sheet stands alone.
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("navigation", { name: "Sections" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Print" })).toBeHidden();
    await expect(page.getByRole("heading", { name: `Work Order ${completed}` })).toBeVisible();
  });

  test("another customer's work order does not open under this one", async ({ page }) => {
    await page.goto(customerHref(NEAR, "work-orders", orders[0]));
    await expect(page.getByRole("heading", { name: "No Such Work Order" })).toBeVisible();
  });
});

test.describe("Tasks and activity log", () => {
  test("a repeating task is added, and finishing it makes the next one due an interval later", async ({ page }) => {
    await open(page, NEAR, "tasks");
    const dialog = await openDialog(page, "Add Task", "Add Task");
    // Save waits for what every task needs; a value that is wrong is said when it is pressed.
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByLabel("Due Date").fill("2031-01-31");
    await dialog.getByLabel("Subject").fill("Check the salt");
    await dialog.getByLabel("Make This Task Recurring").check();
    await expect(dialog.getByLabel("First Due Date")).toHaveValue("2031-01-31");
    await dialog.getByLabel("Repeat Every").fill("30");
    await dialog.getByLabel("Your Name").fill("Pat Tester");
    // No type is assumed.
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByLabel("Task Type").selectOption("Reminder");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("A task repeats every 1 to 24 months.");
    await dialog.getByLabel("Repeat Every").fill("1");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    const task = page.locator("[data-task]:not([data-done])").filter({ hasText: "Check the salt" });
    await expect(task).toContainText("01/31/31");
    await expect(task).toContainText("Every month");

    await task.getByRole("button", { name: "Mark Done" }).click();
    const finish = page.getByRole("dialog", { name: "Mark Task Done" });
    await expect(finish).toContainText("the next one will be due 02/28/31");
    // The name typed before is remembered.
    await expect(finish.getByLabel("Your Name")).toHaveValue("Pat Tester");
    await finish.getByRole("button", { name: "Mark Done" }).click();
    await expect(task).toContainText("02/28/31");
    await expect(task).toHaveCount(1);
    await expect(page.getByText("Finished Tasks (1)")).toBeVisible();

    // A task finished twice at once makes only one next task.
    const id = (await prisma.accountTask.findFirstOrThrow({ where: { accountId: await idOf(NEAR), completedAt: null } })).id;
    const answers = await Promise.all([1, 2].map(() => page.request.post(`/api/customers/${NEAR}/tasks/${id}/done`, { data: { completedBy: "Pat Tester" } })));
    expect(answers.map(answer => answer.status()).sort()).toEqual([200, 409]);
    expect(await prisma.accountTask.count({ where: { accountId: await idOf(NEAR), completedAt: null } })).toBe(1);
  });

  test("an activity is logged with a task to follow it up, and typed details are not lost without asking", async ({ page }) => {
    await open(page, MAIN);
    const dialog = await openDialog(page, "Add Activity Log", "Add Activity Log");
    await dialog.getByLabel("Activity Description").fill("Asked to move the visit");
    await page.keyboard.press("Escape");
    const quit = page.getByRole("dialog", { name: "Are you sure you want to quit adding this activity?" });
    await expect(quit).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(quit).toHaveCount(0);
    await expect(dialog.getByLabel("Activity Description")).toHaveValue("Asked to move the visit");

    // No type is assumed, and it is logged once it has happened.
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByLabel("Activity Type").selectOption({ index: 1 });
    await dialog.getByLabel("Your Name").fill("Pat Tester");
    const now = await dialog.getByLabel("Activity Date and Time").inputValue();
    await dialog.getByLabel("Activity Date and Time").fill(`${addCalendarDays(today, 2)}T09:00`);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toContainText("cannot be in the future");
    await dialog.getByLabel("Activity Date and Time").fill(now);
    await dialog.getByLabel("Add Task").check();
    // The task is a second step, and going back keeps both.
    await dialog.getByRole("button", { name: "Continue to Add Task" }).click();
    const second = page.getByRole("dialog", { name: "Add Task" });
    await expect(second.getByLabel("Step 2 of 2")).toBeVisible();
    await second.getByRole("button", { name: "Back" }).click();
    await expect(dialog.getByLabel("Activity Description")).toHaveValue("Asked to move the visit");
    await dialog.getByRole("button", { name: "Continue to Add Task" }).click();
    await expect(second.getByRole("button", { name: "Save" })).toBeDisabled();
    await second.getByLabel("Task Type").selectOption("Reminder");
    await second.getByLabel("Due Date").fill(addCalendarDays(today, -1));
    await second.getByLabel("Subject").fill("Find a new day");
    await second.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-activity]").filter({ hasText: "Asked to move the visit" })).toBeVisible();
    await expect(page.locator("[data-task][data-overdue]").filter({ hasText: "Find a new day" })).toContainText("Overdue");
    const task = await prisma.accountTask.findFirstOrThrow({ where: { subject: "Find a new day", account: { accountNumber: MAIN } }, include: { activity: true } });
    expect(task.activity?.description).toBe("Asked to move the visit");
  });

  test("a request the portal cannot read is refused", async ({ page }) => {
    const task = { type: "Reminder", assignee: null, dueDate: today, subject: "Bad", description: null, repeat: null };
    for (const [label, body] of [["no name", { task, createdBy: " " }], ["unknown type", { task: { ...task, type: "Nap" }, createdBy: "Pat" }], ["not a date", { task: { ...task, dueDate: "2026-02-30" }, createdBy: "Pat" }],
      ["too often", { task: { ...task, repeat: { unit: "MONTH", count: 25 } }, createdBy: "Pat" }], ["no subject", { task: { ...task, subject: "" }, createdBy: "Pat" }]] as const)
      expect((await page.request.post(`/api/customers/${MAIN}/tasks`, { data: body })).status(), label).toBe(400);
  });
});

test.describe("Live updates", () => {
  test("the open board follows the account, its tasks, activity and work orders", async ({ page }) => {
    await open(page, MAIN);
    await expect(page.getByRole("heading", { name: `Acct ${MAIN} | ${NAME}` })).toBeVisible();
    await markDocument(page);
    const accountId = await idOf(MAIN);
    await prisma.accountTask.create({ data: { accountId, type: "Reminder", dueDate: day(today, "00:00"), subject: "Added elsewhere", createdBy: "Elsewhere" } });
    await expect(page.locator("[data-task]").filter({ hasText: "Added elsewhere" })).toBeVisible(PUSHED);
    await prisma.accountActivity.create({ data: { accountId, type: "Email", occurredAt: new Date(), description: "Written elsewhere", createdBy: "Elsewhere" } });
    await expect(page.locator("[data-activity]").filter({ hasText: "Written elsewhere" })).toBeVisible(PUSHED);
    await prisma.job.update({ where: { orderNumber: orders[3] ?? 0 }, data: { status: "CANCELLED" } });
    await expect(page.getByRole("region", { name: "Work Orders" }).getByRole("row")).toHaveCount(2, PUSHED);
    await prisma.account.update({ where: { id: accountId }, data: { name: `${NAME} Renamed` } });
    await expect(page.getByRole("heading", { name: `Acct ${MAIN} | ${NAME} Renamed` })).toBeVisible(PUSHED);
    await prisma.account.update({ where: { id: accountId }, data: { name: NAME } });
    expect(await documentKept(page)).toBe(true);
  });

  test("the details form saves a correction, follows changes made elsewhere, and never overwrites what is typed", async ({ page }) => {
    await open(page, BARE, "details");
    const phone = page.getByLabel("Corrected Phone"), remark = page.getByLabel("Remark", { exact: true });
    const save = page.getByRole("button", { name: "Save" });
    await expect(async () => { await phone.fill("12"); await expect(save).toBeEnabled({ timeout: 1_000 }); }).toPass();
    await save.click();
    await expect(page.getByRole("alert").filter({ hasText: "at least seven digits" })).toBeVisible();
    await phone.fill("402 555 0177");
    await save.click();
    await expect(page.getByText("The customer's details were saved.")).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(page.getByText("were changed elsewhere")).toHaveCount(0);

    const accountId = await idOf(BARE);
    const elsewhere = (text: string) => prisma.accountProfile.update({ where: { accountId }, data: { remark: text, version: { increment: 1 } } });
    await elsewhere("From another desk");
    await expect(remark).toHaveValue("From another desk", PUSHED);
    await remark.fill("Typed here");
    await elsewhere("Again from another desk");
    await expect(page.getByText("This customer's details were changed elsewhere.")).toBeVisible(PUSHED);
    await expect(remark).toHaveValue("Typed here");
    await expect(save).toBeDisabled();
    // A save over the newer one is refused, whatever the page shows.
    expect((await page.request.patch(`/api/customers/${BARE}/profile`, { data: { version: 1, remark: "Stale", phone: null, email: null, textOptOut: false, emailOptOut: false } })).status()).toBe(409);
    await page.getByRole("button", { name: "Load Their Changes" }).click();
    await expect(remark).toHaveValue("Again from another desk");
    await open(page, BARE);
    await expect(page.getByText("(402) 555-0177")).toBeVisible();
  });

  test("a work order and a missing account's page follow changes too", async ({ page }) => {
    const [, , scheduled] = orders;
    await page.goto(customerHref(MAIN, "work-orders", scheduled));
    await expect(page.getByText("PO-77")).toBeVisible();
    await prisma.job.update({ where: { orderNumber: scheduled ?? 0 }, data: { purchaseOrder: "PO-88" } });
    await expect(page.getByText("PO-88")).toBeVisible(PUSHED);
    const late = `Q${run}-LATE`;
    await open(page, late);
    await expect(page.getByRole("heading", { name: "No Such Account for This Dealership" })).toBeVisible();
    await account(DEFAULT_CLIENT_ID, late, { name: `Late Import ${run}` });
    await expect(page.getByRole("heading", { name: `Acct ${late} | Late Import ${run}` })).toBeVisible(PUSHED);
  });
});
