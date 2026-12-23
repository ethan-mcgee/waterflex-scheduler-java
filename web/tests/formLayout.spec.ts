import { test, expect, type Locator, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { CLIENT_COOKIE } from "../lib/clients";
import { customerHref } from "../lib/customerSections";
import { addCalendarDays, todayInTz } from "../lib/date";
import { initialAvailability } from "../lib/technicianAvailability";

// How the portal's windows are laid out: every window takes its fields from the one kit (app/portal/ui/fields.tsx), so
// they are as tall as each other, share one top edge across a row, and fit the window at both widths the office uses.

const prisma = createPrismaClient();
const run = `${Date.now()}`, ZONE = "America/Chicago", mine = `layout-${run}`, SOURCE = "browser-test-layout";
const today = todayInTz(ZONE), midnight = (date: string) => new Date(`${date}T00:00:00.000Z`);
const FORM = 26, WORK = 17, FIELD = 32, ROW = 34;

test.beforeAll(async () => {
  await prisma.client.create({ data: { id: mine, name: mine } });
  const metro = await prisma.metro.create({ data: { name: mine, timezone: ZONE } });
  const dealership = await prisma.dealership.create({ data: { clientId: mine, name: "Clear Water" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: mine, lat: 41.25, lng: -95.93 } });
  const technician = await prisma.technician.create({ data: { clientId: mine, name: "Lou Layout", color: "#2563eb", homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
    availabilityVersions: initialAvailability(480, 1020), depotAssignments: { create: { depotId: depot.id, effectiveDate: midnight("1900-01-01") } } } });
  const service = await prisma.serviceCatalog.create({ data: { clientId: mine, code: "FILTER", name: "Filter Change", estDurationMin: 60 } });
  const owned = { clientId: mine, source: SOURCE }, place = { line1: "5 Layout St", city: "Omaha", state: "NE", postalCode: "68102" }, reach = { phone: "4025550177", email: "layout@example.invalid" };
  const account = await prisma.account.create({ data: { ...owned, ...place, ...reach, accountNumber: "L-1", name: "Lena Layout", lat: 41.25, lng: -95.94, importedAt: new Date() } });
  await prisma.product.create({ data: { ...owned, externalId: "P1", name: "Carbon Filter", unitPrice: "12.5000", taxable: true } });
  await prisma.resultCode.create({ data: { clientId: mine, code: "FIXED", name: "Repaired" } });
  await prisma.accountTask.create({ data: { accountId: account.id, type: "Reminder", dueDate: midnight(today), subject: "Call back", createdBy: "Lou" } });
  const plan = { clientId: mine, serviceId: service.id, workOrderType: "Maintenance", durationMin: 60, intervalUnit: "MONTH", intervalCount: 6 } as const;
  const template = await prisma.recurringTemplate.create({ data: { ...plan, name: "Filter Service", callFirst: false, showBalance: false, source: SOURCE } }), due = midnight(addCalendarDays(today, 10));
  const series = await prisma.recurringSeries.create({ data: { ...plan, accountId: account.id, templateId: template.id, startDate: due } });
  await prisma.reservation.create({ data: { seriesId: series.id, dueDate: due, depotId: depot.id, technicianId: technician.id, serviceDate: due, startMin: 540, endMin: 600 } });
  // A visit whose time has passed, to review.
  const customer = await prisma.customer.create({ data: { clientId: mine, accountId: account.id, firstName: "Lena", lastName: "Layout", ...reach, addresses: { create: place } }, include: { addresses: true } });
  const [home] = customer.addresses, visited = addCalendarDays(today, -2);
  if (home === undefined) throw new Error("The layout customer has no address");
  await prisma.job.create({ data: { customerId: customer.id, addressId: home.id, serviceId: service.id, durationMin: 60, status: "SCHEDULED", appointment: { create: { technicianId: technician.id, serviceDate: midnight(visited),
    windowStart: new Date(`${visited}T15:00:00Z`), windowEnd: new Date(`${visited}T17:00:00Z`), plannedStart: new Date(`${visited}T15:00:00Z`), plannedEnd: new Date(`${visited}T16:00:00Z`), sequence: 1 } } } });
});

test.beforeEach(async ({ context, baseURL }) => {
  if (baseURL === undefined) throw new Error("The browser tests have no base URL");
  await context.addCookies([{ name: CLIENT_COOKIE, value: mine, url: baseURL }]);
});

test.afterAll(async () => {
  const theirs = { customer: { clientId: mine } };
  await prisma.appointment.deleteMany({ where: { job: theirs } });
  await prisma.job.deleteMany({ where: theirs });
  await prisma.address.deleteMany({ where: theirs });
  await prisma.customer.deleteMany({ where: { clientId: mine } });
  await prisma.reservation.deleteMany({ where: { series: { clientId: mine } } });
  await prisma.recurringSeries.deleteMany({ where: { clientId: mine } });
  await prisma.recurringTemplate.deleteMany({ where: { clientId: mine } });
  await prisma.account.deleteMany({ where: { clientId: mine } });
  await prisma.product.deleteMany({ where: { clientId: mine } });
  await prisma.resultCode.deleteMany({ where: { clientId: mine } });
  await prisma.technician.deleteMany({ where: { clientId: mine } });
  await prisma.serviceCatalog.deleteMany({ where: { clientId: mine } });
  await prisma.reasonCodeCategory.deleteMany({ where: { clientId: mine } });
  await prisma.depot.deleteMany({ where: { dealership: { clientId: mine } } });
  await prisma.dealership.deleteMany({ where: { clientId: mine } });
  await prisma.metro.deleteMany({ where: { name: mine } });
  await prisma.client.deleteMany({ where: { id: mine } });
  await prisma.$disconnect();
});

/** What is wrong with a window's layout, in words; empty when nothing is. */
const flaws = (dialog: Locator, title: number, field: number | null) => dialog.evaluate((window, { title, field }) => {
  const found: string[] = [], box = window.getBoundingClientRect(), near = (a: number, b: number) => Math.abs(a - b) <= 1;
  const heading = window.querySelector("h2"), size = heading === null ? 0 : Number.parseFloat(getComputedStyle(heading).fontSize);
  if (!near(size, title)) found.push(`its title is ${size}px, not ${title}px`);
  if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) found.push("it reaches past the screen");
  if (window.scrollWidth > window.clientWidth) found.push("it scrolls sideways");
  for (const control of window.querySelectorAll<HTMLElement>("input:not([type=checkbox], [type=radio]), select, textarea"))
    // The calendar's own date picker, behind its button, is a way to move the day and not a field of the form.
    if (control.closest("[data-field], [data-day]") === null) found.push(`${control.id} is not one of the kit's fields`);
  const fields = [...window.querySelectorAll<HTMLElement>("[data-field]")].filter(item => item.offsetHeight > 0).map(item => {
    const label = item.querySelector("label"), frame = item.firstElementChild?.getBoundingClientRect() ?? item.getBoundingClientRect();
    return { name: label?.textContent ?? "A field", column: item.closest("fieldset"), cut: label !== null && !label.classList.contains("sr-only") && label.scrollWidth > label.clientWidth, tall: item.querySelector("textarea") !== null, frame };
  });
  for (const { name, cut, tall, frame } of fields) {
    if (cut) found.push(`the label ${name} is cut off`);
    if (field !== null && (tall ? frame.height < field - 1 : !near(frame.height, field))) found.push(`${name} is ${frame.height}px tall, not ${field}px`);
    if (frame.right > box.right || frame.left < box.left) found.push(`${name} reaches past the window`);
  }
  // Two fields of one column that overlap down the page stand side by side, so they start level.
  for (const [index, one] of fields.entries()) for (const other of fields.slice(index + 1))
    if (one.column === other.column && one.frame.top < other.frame.bottom && other.frame.top < one.frame.bottom && !near(one.frame.top, other.frame.top)) found.push(`${one.name} and ${other.name} do not start level`);
  return found;
}, { title, field });

async function check(page: Page, name: string, title: number, field: number | null = FIELD) {
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => flaws(dialog, title, field), { message: `${name} at ${width}px` }).toEqual([]);
  }
  return dialog;
}
const press = (inside: Page | Locator, name: string | RegExp) => inside.getByRole("button", { name, exact: true }).first().click();
const customer = (section?: "deliveries" | "work-orders" | "tasks") => customerHref("L-1", section);

test("the customer's forms", async ({ page }) => {
  await page.goto(customer("tasks"));
  await press(page, "Add Task");
  let dialog = await check(page, "Add Task", FORM);
  await dialog.getByLabel("Make This Task Recurring").check();
  await check(page, "Add Task", FORM);
  await press(dialog, "Cancel");
  await check(page, "Are you sure you want to quit adding this task?", WORK);
  await press(page.getByRole("dialog").last(), "Quit");
  await press(page, "Add Activity Log");
  dialog = await check(page, "Add Activity Log", FORM);
  await dialog.getByLabel("Activity Type").selectOption({ index: 1 });
  await dialog.getByLabel("Activity Description").fill("Called back");
  await dialog.getByLabel("Your Name").fill("Lou");
  await dialog.getByLabel("Add Task").check();
  await press(dialog, "Continue to Add Task");
  await check(page, "Add Task", FORM);
  await page.goto(customer("tasks"));
  await press(page, "Mark Done");
  await check(page, "Mark Task Done", WORK);
  await page.goto(customer("deliveries"));
  await press(page, "Add Delivery");
  dialog = await check(page, "Add Delivery", FORM);
  await press(dialog, "Add Another Product");
  await dialog.getByLabel("Product of item 1").selectOption({ label: "Carbon Filter" });
  await check(page, "Add Delivery", FORM);
  await page.goto(customer());
  await press(page, "Customize Board");
  await check(page, "Customize Board", FORM);
});

test("work orders and recurring work orders", async ({ page }) => {
  await page.goto(customer("work-orders"));
  await press(page, "Create Recurring Work Order");
  await check(page, "New Recurring Work Order", WORK);
  await page.getByRole("dialog").getByLabel("Template", { exact: true }).selectOption({ label: "Filter Service" });
  await page.getByRole("dialog").getByLabel("First Visit Due").fill(addCalendarDays(today, 5));
  await check(page, "New Recurring Work Order", WORK);
  await page.goto(customer("work-orders"));
  await press(page, "Edit");
  await check(page, "Edit Recurring Work Order", WORK);
  await page.goto(customer("work-orders"));
  await press(page, "Add Work Order");
  await check(page, "Add Work Order", WORK, ROW);
  await page.goto("/work-orders/recurring/templates");
  await press(page, "New Template");
  await check(page, "New Template", WORK);
  await page.goto("/work-orders/recurring/templates");
  await press(page, /^More for/);
  await press(page, "Edit");
  await check(page, "Edit Template", WORK);
  await page.goto("/work-orders/recurring/templates");
  await press(page, "1 customer");
  await check(page, "Filter Service", WORK);
  // The schedule's own window keeps its three columns, and its fields follow the window's height.
  await page.goto("/work-orders/schedule");
  await press(page, "New Work Order");
  await check(page, "New Work Order", WORK, null);
  await press(page.getByRole("dialog"), "Typed Address");
  await check(page, "New Work Order", WORK, null);
});

test("customer outreach, reviews and reason code categories", async ({ page }) => {
  const outreach = "/work-orders/recurring";
  for (const [action, title] of [["Log a Call", "Log a Call"], ["Edit Contact", "Edit Contact"], ["Skip This Visit", "Skip This Visit?"], ["View Outreach History", "Lena Layout"]] as const) {
    await page.goto(outreach);
    await press(page, /^More for/);
    await press(page.getByRole("group", { name: /^More for/ }), action);
    await check(page, title, WORK);
  }
  for (const [action, title] of [[/^Book the time/, "Book the Reserved Time"], [/^Release/, "Release the reserved time?"]] as const) {
    await page.goto(outreach);
    await press(page, action);
    await check(page, title, WORK);
  }
  await page.goto(outreach);
  await page.getByRole("checkbox", { name: "Select all" }).check();
  await press(page, "Notify 1 Customer");
  await press(page, "Preview Filter Change");
  await check(page, "Message Preview", WORK);
  // With a send still to come, the customer is under Waiting for Reply.
  const { id: seriesId, startDate: dueDate } = await prisma.recurringSeries.findFirstOrThrow({ where: { clientId: mine } });
  await prisma.outreachCycle.create({ data: { seriesId, dueDate, messages: { create: { number: 1, channel: "TEXT", recipient: "4025550177", body: "Your visit is due.", status: "SCHEDULED", scheduledFor: dueDate, createdBy: "Lou" } } } });
  await page.goto(`${outreach}?tab=waiting`);
  await press(page, "Cancel Scheduled Send");
  await check(page, "Cancel the Scheduled Send?", WORK);
  await page.goto("/work-orders/outstanding");
  await page.getByRole("link", { name: /Review & Finalize/ }).click();
  const dialog = await check(page, "Repair Update", FORM);
  await dialog.getByLabel("Result Code", { exact: true }).selectOption("FIXED");
  await press(dialog, "Continue");
  await check(page, "Equipment Update", FORM);
  await press(page.getByRole("dialog"), "Continue");
  await check(page, "Transaction Update", FORM);
  await page.goto("/settings/reason-codes");
  await press(page, "Add Category");
  await check(page, "Add Category", WORK);
});
