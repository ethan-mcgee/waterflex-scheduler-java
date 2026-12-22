import { test, expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { z } from "zod";
import { createPrismaClient } from "../lib/portalDatabase";
import { CLIENT_COOKIE } from "../lib/clients";
import { customerHref } from "../lib/customerSections";
import { shortDate } from "../lib/customerWorkOrdersCore";
import { addCalendarDays, todayInTz } from "../lib/date";
import { nextDue } from "../lib/recurrenceCore";
import { initialAvailability } from "../lib/technicianAvailability";
import { zoneOffsetMs } from "../lib/zonedTime";

// Recurring templates and the recurring work orders made from them. The tests have a client of their own, so its lists
// hold only what is made here.

const prisma = createPrismaClient();
const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const ZONE = "America/Chicago";
const mine = `recurring-${run}`, other = `recurring-other-${run}`;
const today = todayInTz(ZONE), first = addCalendarDays(today, 10);
const midnight = (date: string) => new Date(`${date}T00:00:00.000Z`);
const day = (date: Date | null | undefined) => date?.toISOString().slice(0, 10) ?? null;
const ACCOUNTS = ["T-1", "T-2", "T-3"] as const;
const templatesPage = "/work-orders/recurring/templates";

interface Made { technicianId: string; depotId: string; codes: Record<"FILTER" | "CHECK" | "SALT", string>; accounts: Record<(typeof ACCOUNTS)[number], string> }
const made = new Map<string, Made>();
const of = (clientId: string): Made => { const found = made.get(clientId); if (found === undefined) throw new Error(`No fixture for ${clientId}`); return found; };

/** A template of six-monthly filter changes, 30 minutes whatever its code suggests. */
const template = (clientId: string, name: string) => prisma.recurringTemplate.create({ data: { clientId, name, serviceId: of(clientId).codes.FILTER, workOrderType: "Maintenance", durationMin: 30, customerRequest: "Replace the filters",
  callFirst: true, showBalance: true, intervalUnit: "MONTH", intervalCount: 6, source: "PORTAL" } });
const DETAILS = { workOrderType: "Maintenance", reasonCodes: ["FILTER"], durationMin: 30, customerRequest: "Replace the filters", callFirst: true, showBalance: true, intervalUnit: "MONTH", intervalCount: 6 };
const SERIES = { ...DETAILS, templateId: null as string | null, purchaseOrder: null, firstVisitDate: first, endDate: null as string | null, endAfterVisits: null as number | null, preferredTechnicianId: null as string | null, preferredTime: null, revision: null };
async function addSeries(request: APIRequestContext, account: string, changed: Partial<typeof SERIES>): Promise<string> {
  const response = await request.post(`/api/customers/${account}/recurring`, { data: { ...SERIES, ...changed } });
  expect(response.status(), await response.text()).toBe(201);
  return z.object({ id: z.string() }).parse(await response.json()).id;
}
const stored = (id: string) => prisma.recurringSeries.findUniqueOrThrow({ where: { id }, include: { service: true, reasonCodes: { include: { reasonCode: true } } } });
const row = (page: Page, name: string) => page.locator(`[data-template="${name}"]`);
const plan = (page: Page, id: string) => page.locator(`[data-recurring="${id}"]`);
const press = (inside: Page | Locator, name: string) => inside.getByRole("button", { name, exact: true }).click();
async function fromMenu(page: Page, name: string, action: string) { await press(row(page, name), `More for ${name}`); await press(page.getByRole("group", { name: `More for ${name}` }), action); }
async function chooseCode(dialog: Locator, label: string, name: string) {
  await dialog.getByRole("combobox", { name: label, exact: true }).fill(name);
  await dialog.getByRole("option", { name: new RegExp(name) }).first().click();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  for (const clientId of [mine, other]) {
    await prisma.client.create({ data: { id: clientId, name: clientId } });
    const metro = await prisma.metro.create({ data: { name: clientId, timezone: ZONE } });
    const dealership = await prisma.dealership.create({ data: { clientId, name: clientId } });
    const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: clientId, lat: 41.25, lng: -95.93 } });
    const technician = await prisma.technician.create({ data: { clientId, name: `Tess Template ${run}`, color: "#2563eb", homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
      availabilityVersions: initialAvailability(480, 1020), depotAssignments: { create: { depotId: depot.id, effectiveDate: midnight("1900-01-01") } } } });
    const code = async (value: string, name: string, estDurationMin: number) => (await prisma.serviceCatalog.create({ data: { clientId, code: value, name, estDurationMin, bufferPct: 0 } })).id;
    const account = async (accountNumber: string) => (await prisma.account.create({ data: { clientId, accountNumber, name: `Tara ${accountNumber}`, phone: "4025550177", email: "templates@example.invalid", line1: "5 Template St", city: "Omaha",
      state: "NE", postalCode: "68102", lat: 41.25, lng: -95.94, source: "browser-test-templates", importedAt: new Date() } })).id;
    made.set(clientId, { technicianId: technician.id, depotId: depot.id, codes: { FILTER: await code("FILTER", "Filter Change", 45), CHECK: await code("CHECK", "System Check", 20), SALT: await code("SALT", "Salt Refill", 15) },
      accounts: { "T-1": await account("T-1"), "T-2": await account("T-2"), "T-3": await account("T-3") } });
  }
});

test.beforeEach(async ({ context, baseURL }) => {
  if (baseURL === undefined) throw new Error("The browser tests have no base URL");
  await context.addCookies([{ name: CLIENT_COOKIE, value: mine, url: baseURL }]);
});

/** Each test starts without templates or recurring work orders. */
test.afterEach(async () => {
  const clients = { in: [mine, other] };
  await prisma.appointment.deleteMany({ where: { job: { customer: { clientId: clients } } } });
  await prisma.reservation.deleteMany({ where: { series: { clientId: clients } } });
  await prisma.job.deleteMany({ where: { customer: { clientId: clients } } });
  await prisma.address.deleteMany({ where: { customer: { clientId: clients } } });
  await prisma.customer.deleteMany({ where: { clientId: clients } });
  await prisma.recurringSeries.deleteMany({ where: { clientId: clients } });
  await prisma.recurringTemplate.deleteMany({ where: { clientId: clients } });
});

test.afterAll(async () => {
  const clients = { in: [mine, other] };
  await prisma.resultCode.deleteMany({ where: { clientId: clients } });
  await prisma.account.deleteMany({ where: { clientId: clients } });
  await prisma.technician.deleteMany({ where: { clientId: clients } });
  await prisma.serviceCatalog.deleteMany({ where: { clientId: clients } });
  await prisma.depot.deleteMany({ where: { dealership: { clientId: clients } } });
  await prisma.dealership.deleteMany({ where: { clientId: clients } });
  await prisma.metro.deleteMany({ where: { name: clients } });
  await prisma.client.deleteMany({ where: { id: clients } });
  await prisma.$disconnect();
});

test("a template is added, found, changed, retired, restored and deleted", async ({ page }) => {
  await page.goto("/work-orders/recurring");
  await page.getByRole("link", { name: "View Templates" }).click();
  await expect(page.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/work-orders/recurring");
  await expect(page.getByRole("heading", { name: "No Templates Yet" })).toBeVisible();
  await press(page, "New Template");
  const dialog = page.getByRole("dialog", { name: "New Template" });
  // What is still needed stands beside Save, which waits for it.
  await expect(dialog.getByText("Give the template a name.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save Template" })).toBeDisabled();
  await dialog.getByLabel("Template Name").fill("Filter Service");
  await dialog.getByLabel("Work Order Type").fill("Maintenance");
  await chooseCode(dialog, "Reason Code", "Filter Change");
  await expect(dialog.getByLabel("Time Allotted").locator("option:checked")).toHaveText("45m (suggested)");
  await dialog.getByLabel("Customer Request (Optional)").fill("Replace both filters");
  await dialog.getByLabel("Call First").check();
  await expect(dialog.getByText("Choose how often it repeats.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save Template" })).toBeDisabled();
  await dialog.getByLabel("Every", { exact: true }).selectOption({ label: "6 months" });
  await press(dialog, "Save Template");
  await expect(page.getByText("The template Filter Service was added.")).toBeVisible();
  for (const text of ["Replace both filters", "Maintenance", "FILTER Filter Change", "Every 6 months", "45m", "Call first", "Not used yet"]) await expect(row(page, "Filter Service")).toContainText(text);

  await press(page, "New Template");
  await dialog.getByLabel("Template Name").fill("FILTER SERVICE");
  await dialog.getByLabel("Work Order Type").fill("Service");
  await chooseCode(dialog, "Reason Code", "Salt Refill");
  await dialog.getByLabel("Repeats").selectOption({ label: "Weekly" });
  await dialog.getByLabel("Every", { exact: true }).selectOption({ label: "2 weeks" });
  await press(dialog, "Save Template");
  await expect(dialog.getByRole("alert")).toHaveText("There is already a template named Filter Service.");
  await dialog.getByLabel("Template Name").fill("Salt Visit");
  await press(dialog, "Save Template");
  await expect(row(page, "Salt Visit")).toContainText("Every 2 weeks");

  await page.getByLabel("Search Templates").fill("salt refill");
  await expect(row(page, "Filter Service")).toHaveCount(0);
  await expect(page.getByText("1 of 2 templates")).toBeVisible();
  await page.getByLabel("Search Templates").fill("nothing like it");
  await expect(page.getByRole("heading", { name: "No Templates Match" })).toBeVisible();
  await press(page, "Clear Search");

  await fromMenu(page, "Filter Service", "Edit");
  const editing = page.getByRole("dialog", { name: "Edit Template" });
  await editing.getByLabel("Time Allotted").selectOption({ label: "1h 15m" });
  await press(editing, "Save Changes");
  await expect(row(page, "Filter Service")).toContainText("1h 15m");

  await fromMenu(page, "Filter Service", "Retire");
  await expect(row(page, "Filter Service")).toContainText("Retired");
  await page.goto(customerHref("T-1", "work-orders"));
  await press(page, "Create Recurring Work Order");
  await expect(page.getByRole("dialog").getByLabel("Template", { exact: true }).locator("option")).toHaveText(["No template", "Salt Visit"]);
  await page.goto(templatesPage);
  await fromMenu(page, "Filter Service", "Restore");
  await expect(row(page, "Filter Service")).not.toContainText("Retired");
  await fromMenu(page, "Filter Service", "Delete");
  await press(page.getByRole("dialog"), "Delete");
  await expect(row(page, "Filter Service")).toHaveCount(0);
});

test("a customer's recurring work order is made from a template, changed for them, and ended", async ({ page }) => {
  const { id: templateId } = await template(mine, "Filter Service");
  await page.goto(customerHref("T-1", "work-orders"));
  await expect(page.getByRole("heading", { name: "Recurring Work Orders" })).toHaveCount(0);
  await press(page, "Create Recurring Work Order");
  const dialog = page.getByRole("dialog", { name: "New Recurring Work Order" });
  const visits = dialog.getByRole("complementary", { name: "Visit Plan" });
  await dialog.getByLabel("Template", { exact: true }).selectOption({ label: "Filter Service" });
  await expect(dialog.getByLabel("Customer Request (Optional)")).toHaveValue("Replace the filters");
  await expect(dialog.getByText("Filled in from Filter Service.")).toBeVisible();
  await dialog.getByLabel("First Visit Due").fill(first);
  const second = nextDue({ intervalUnit: "MONTH", intervalCount: 6, startDate: first, lastVisitDate: first });
  await expect(visits.getByRole("listitem").first()).toContainText(`${shortDate(first)}in 10 days`);
  await expect(visits.getByRole("listitem").nth(1)).toContainText(shortDate(second));
  await expect(visits).toContainText("Then every 6 months, with no end.");

  await dialog.getByLabel("End Date").fill(addCalendarDays(first, -1));
  await expect(visits).toContainText("No visit is due before it ends.");
  await expect(dialog.getByText("It ends before its next visit is due. Give a later end.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Create Recurring Work Order" })).toBeDisabled();
  await dialog.getByLabel("Visits", { exact: true }).fill("2");
  await expect(visits).toContainText("Then it ends.");
  await dialog.getByLabel("Time Allotted").selectOption({ label: "1h" });
  await expect(dialog.getByText("Changed for this customer: time allotted. A later change to the template leaves it alone.")).toBeVisible();
  await dialog.getByLabel("Preferred Technician").selectOption({ label: `Tess Template ${run}` });
  await dialog.getByLabel("Preferred Time").selectOption({ label: "Morning" });
  await press(dialog, "Create Recurring Work Order");
  await expect(page.getByText(`The recurring work order was created. Its first visit is due ${shortDate(first)}.`)).toBeVisible();
  const series = await prisma.recurringSeries.findFirstOrThrow({ where: { accountId: of(mine).accounts["T-1"] } });
  expect({ templateId: series.templateId, own: series.ownFields, minutes: series.durationMin, after: series.endAfterVisits, done: series.visitsDone, time: series.preferredTime })
    .toEqual({ templateId, own: ["durationMin"], minutes: 60, after: 2, done: 0, time: "MORNING" });
  for (const text of ["Maintenance", "Filter Service", "Every 6 months", "0 of 2 visits done", shortDate(first), "1h", `Tess Template ${run}, Morning`]) await expect(plan(page, series.id)).toContainText(text);

  // The same service again is refused: a customer has one recurring work order for each first reason code.
  await press(page, "Create Recurring Work Order");
  await dialog.getByLabel("Template", { exact: true }).selectOption({ label: "Filter Service" });
  await dialog.getByLabel("First Visit Due").fill(first);
  await press(dialog, "Create Recurring Work Order");
  await expect(dialog.getByRole("alert")).toContainText("already has a recurring work order for FILTER Filter Change");
  await press(dialog, "Cancel");
  await press(page.getByRole("dialog", { name: "Are you sure you want to quit adding this recurring work order?" }), "Quit");

  // The template names who has it, each a way to their own recurring work order.
  await page.goto(templatesPage);
  await press(row(page, "Filter Service"), "1 customer");
  const users = page.getByRole("dialog", { name: "Filter Service" });
  await expect(users.getByRole("listitem")).toHaveText([`Tara T-1Acct T-1Next due ${shortDate(first)}`]);
  await users.getByRole("link", { name: "Tara T-1" }).click();
  await press(plan(page, series.id), "Edit");
  const editing = page.getByRole("dialog", { name: "Edit Recurring Work Order" });
  await editing.getByLabel("Never").check();
  await editing.getByLabel("Purchase Order (Optional)").fill("PO-9");
  await press(editing, "Save Changes");
  await expect(plan(page, series.id)).toContainText("No end");
  expect(await stored(series.id)).toMatchObject({ endAfterVisits: null, visitsDone: null, purchaseOrder: "PO-9", ownFields: ["durationMin"] });

  await press(plan(page, series.id), "End");
  await press(page.getByRole("dialog", { name: "End this recurring work order?" }), "End Recurring Work Order");
  await expect(plan(page, series.id)).toContainText("Ended");
  await expect(plan(page, series.id).getByRole("button")).toHaveCount(0);
  await page.goto(templatesPage);
  await expect(row(page, "Filter Service")).toContainText("Not used now");
});

test("a change to a template reaches the customers who follow it, but for what is their own", async ({ page, context }) => {
  const { id: templateId } = await template(mine, "Filter Service");
  const follows = await addSeries(context.request, "T-1", { templateId }), own = await addSeries(context.request, "T-2", { templateId, durationMin: 90 }), ended = await addSeries(context.request, "T-3", { templateId });
  expect((await context.request.delete(`/api/customers/T-3/recurring/${ended}`)).status()).toBe(200);
  await page.goto(templatesPage);
  await expect(row(page, "Filter Service")).toContainText("2 customers");
  await press(row(page, "Filter Service"), "More for Filter Service");
  await expect(page.getByRole("group", { name: "More for Filter Service" }).getByRole("button")).toHaveText([/^Edit/, /^Retire/]);
  await page.keyboard.press("Escape");
  await fromMenu(page, "Filter Service", "Edit");
  const dialog = page.getByRole("dialog", { name: "Edit Template" });
  await expect(dialog).toContainText("used by 2 customers");
  await dialog.getByLabel("Time Allotted").selectOption({ label: "45m" });
  await dialog.getByLabel("Every", { exact: true }).selectOption({ label: "3 months" });
  await press(dialog, "Add Another Reason Code");
  await chooseCode(dialog, "Second Reason Code", "System Check");
  await press(dialog, "Save Changes");
  await expect(page.getByText("so were the recurring work orders of 2 customers.")).toBeVisible();
  const shape = async (id: string) => { const series = await stored(id); return [series.durationMin, series.intervalCount, series.service.code, ...series.reasonCodes.map(item => item.reasonCode.code)]; };
  expect(await shape(follows)).toEqual([45, 3, "FILTER", "CHECK"]);
  expect(await shape(own)).toEqual([90, 3, "FILTER", "CHECK"]);
  expect(await shape(ended)).toEqual([30, 6, "FILTER"]);

  // T-1 has a plan of its own for the salt, so the template cannot take that as its first code; nothing of the save is kept.
  await addSeries(context.request, "T-1", { reasonCodes: ["SALT"] });
  const revision = await opened(page, "Filter Service");
  const refused = await context.request.patch(`/api/recurring/templates/${templateId}`, { data: { ...DETAILS, name: "Salted", reasonCodes: ["SALT"], revision } });
  expect(refused.status()).toBe(409);
  expect(await refused.json()).toEqual({ error: "Reason code SALT cannot come first: account T-1 already had a recurring work order of its own for it." });
  expect(await shape(follows)).toEqual([45, 3, "FILTER", "CHECK"]);
  expect((await prisma.recurringTemplate.findUniqueOrThrow({ where: { id: templateId } })).name).toBe("Filter Service");
  expect((await context.request.delete(`/api/recurring/templates/${templateId}`)).status()).toBe(409);
});

/** The revision the page holds for a template, read from the request its own window sends; the save itself is stopped. */
async function opened(page: Page, name: string): Promise<string> {
  await page.goto(templatesPage);
  await page.route("**/api/recurring/templates/*", route => route.fulfill({ status: 503, json: { error: "Stopped by the test." } }));
  await fromMenu(page, name, "Edit");
  const [request] = await Promise.all([page.waitForRequest("**/api/recurring/templates/*"), press(page.getByRole("dialog"), "Save Changes")]);
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("Stopped by the test.");
  await page.unroute("**/api/recurring/templates/*");
  return z.object({ revision: z.string() }).parse(request.postDataJSON()).revision;
}

test("booking a reserved visit carries the plan's details, and a changed plan gives an outdated reservation back", async ({ page, context }) => {
  const id = await addSeries(context.request, "T-1", { firstVisitDate: today, durationMin: 30 });
  const reserve = (date: string) => prisma.reservation.create({ data: { seriesId: id, dueDate: midnight(date), depotId: of(mine).depotId, technicianId: of(mine).technicianId, serviceDate: midnight(addCalendarDays(today, 1)), startMin: 540, endMin: 570 } });
  const held = await reserve(today);
  const contact = { firstName: "Tara", lastName: "Template", email: "templates@example.invalid", phone: "4025550177" };
  const booked = await context.request.post(`/api/recurring/reservations/${held.id}/book`, { data: contact });
  expect(booked.status(), await booked.text()).toBe(200);
  const { jobId } = z.object({ jobId: z.string() }).parse(await booked.json());
  expect(await prisma.job.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ durationMin: 30, workOrderType: "Maintenance", customerRequest: "Replace the filters", callFirst: true, showBalance: true });

  const second = await addSeries(context.request, "T-2", { firstVisitDate: today });
  const other = await prisma.reservation.create({ data: { seriesId: second, dueDate: midnight(today), depotId: of(mine).depotId, technicianId: of(mine).technicianId, serviceDate: midnight(addCalendarDays(today, 1)), startMin: 600, endMin: 630 } });
  await page.goto(customerHref("T-2", "work-orders"));
  await press(plan(page, second), "Edit");
  await page.getByRole("dialog").getByLabel("First Visit Due").fill(first);
  await press(page.getByRole("dialog"), "Save Changes");
  await expect(plan(page, second)).toContainText(shortDate(first));
  expect((await prisma.reservation.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("RELEASED");
  expect((await prisma.reservation.findUniqueOrThrow({ where: { id: held.id } })).status).toBe("BOOKED");
});

test("finalizing a plan's last visit finishes it", async ({ page, context }) => {
  const id = await addSeries(context.request, "T-1", { firstVisitDate: addCalendarDays(today, -2), endAfterVisits: 1 });
  const { accounts, codes, technicianId } = of(mine), date = addCalendarDays(today, -2);
  const at = (hour: number) => { const wall = Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`); return new Date(wall - zoneOffsetMs(wall, ZONE)); };
  const customer = await prisma.customer.create({ data: { clientId: mine, accountId: accounts["T-1"], firstName: "Tara", lastName: "Template", phone: "4025550177", email: "templates@example.invalid",
    addresses: { create: { line1: "5 Template St", city: "Omaha", state: "NE", postalCode: "68102" } } }, include: { addresses: true } });
  const job = await prisma.job.create({ data: { customerId: customer.id, addressId: customer.addresses[0]?.id ?? "", serviceId: codes.FILTER, durationMin: 60, status: "SCHEDULED",
    appointment: { create: { technicianId, serviceDate: midnight(date), windowStart: at(9), windowEnd: at(11), plannedStart: at(9), plannedEnd: at(10), sequence: 0 } } } });
  await prisma.resultCode.create({ data: { clientId: mine, code: "DONE", name: "Done" } });
  await page.goto(`/work-orders/outstanding?review=${job.orderNumber}`);
  const review = (title: string) => page.getByRole("dialog", { name: title });
  await press(review("Repair Update"), "Use Planned Times");
  await review("Repair Update").getByLabel("Result Code", { exact: true }).selectOption("DONE");
  await press(review("Repair Update"), "Continue");
  await press(review("Equipment Update"), "Continue");
  await expect(review("Transaction Update")).toContainText("This visit would be its last.");
  await review("Transaction Update").getByLabel("Finalized By").fill("Tess");
  await press(review("Transaction Update"), "Finalize");
  await expect(page.getByText("was finalized")).toBeVisible();
  const done = await stored(id);
  expect({ last: day(done.lastVisitDate), done: done.visitsDone }).toEqual({ last: date, done: 1 });
  await page.goto(customerHref("T-1", "work-orders"));
  await expect(plan(page, id)).toContainText("Finished");

  // The same service starts again in its place.
  const again = await addSeries(context.request, "T-1", {});
  expect(again).toBe(id);
  await expect(plan(page, id)).toContainText(shortDate(first), PUSHED);
  expect(day((await stored(id)).lastVisitDate)).toBeNull();
});

test("open windows follow changes made elsewhere, keep what was typed, and never save over a newer change", async ({ page, context }) => {
  const made = await template(mine, "Filter Service");
  const id = await addSeries(context.request, "T-1", { templateId: made.id });
  await page.goto(templatesPage);
  await fromMenu(page, "Filter Service", "Edit");
  const dialog = page.getByRole("dialog");
  await prisma.recurringTemplate.update({ where: { id: made.id }, data: { customerRequest: "Changed elsewhere" } });
  await expect(dialog.getByLabel("Customer Request (Optional)")).toHaveValue("Changed elsewhere", PUSHED);
  await dialog.getByLabel("Template Name").fill("My Name");
  await prisma.recurringTemplate.update({ where: { id: made.id }, data: { customerRequest: "Changed again" } });
  await expect(dialog.getByText("This template was changed elsewhere while you were editing.")).toBeVisible(PUSHED);
  await expect(dialog.getByLabel("Template Name")).toHaveValue("My Name");
  await press(dialog, "Save Changes");
  await expect(dialog.getByRole("alert")).toHaveText("Load their changes before saving.");
  await press(dialog, "Load Their Changes");
  await expect(dialog.getByLabel("Customer Request (Optional)")).toHaveValue("Changed again");
  expect((await context.request.patch(`/api/recurring/templates/${made.id}`, { data: { ...DETAILS, name: "Stale", revision: "[]" } })).status()).toBe(409);

  await page.goto(customerHref("T-1", "work-orders"));
  await prisma.recurringSeries.update({ where: { id }, data: { intervalCount: 9 } });
  await expect(plan(page, id)).toContainText("Every 9 months", PUSHED);
  await press(plan(page, id), "Edit");
  await prisma.recurringSeries.update({ where: { id }, data: { active: false } });
  await expect(dialog).toContainText("This recurring work order was ended elsewhere.", PUSHED);
  expect((await context.request.patch(`/api/customers/T-1/recurring/${id}`, { data: { ...SERIES, revision: "[]" } })).status()).toBe(409);
});

test("another client's template, technician and recurring work orders are out of reach", async ({ context }) => {
  const theirs = await template(other, "Theirs");
  const series = await prisma.recurringSeries.create({ data: { clientId: other, accountId: of(other).accounts["T-1"], serviceId: of(other).codes.FILTER, intervalUnit: "MONTH", intervalCount: 3, startDate: midnight(first) } });
  const add = (changed: Partial<typeof SERIES>) => context.request.post("/api/customers/T-1/recurring", { data: { ...SERIES, ...changed } });
  expect((await add({ templateId: theirs.id })).status()).toBe(409);
  expect((await add({ preferredTechnicianId: of(other).technicianId })).status()).toBe(409);
  expect((await add({ endDate: first, endAfterVisits: 3 })).status()).toBe(400);
  expect((await add({ intervalCount: 25 })).status()).toBe(400);
  expect((await context.request.post("/api/customers/NOBODY/recurring", { data: SERIES })).status()).toBe(404);
  expect((await context.request.delete(`/api/customers/T-1/recurring/${series.id}`)).status()).toBe(404);
  expect((await context.request.patch(`/api/recurring/templates/${theirs.id}`, { data: { active: false } })).status()).toBe(404);
  expect((await context.request.delete(`/api/recurring/templates/${theirs.id}`)).status()).toBe(404);
  expect(await prisma.recurringSeries.count({ where: { clientId: mine } })).toBe(0);
});
