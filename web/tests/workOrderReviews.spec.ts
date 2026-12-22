import { test, expect, type Locator, type Page } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { CLIENT_COOKIE } from "../lib/clients";
import { customerHref } from "../lib/customerSections";
import { shortDate } from "../lib/customerWorkOrdersCore";
import { addCalendarDays, todayInTz } from "../lib/date";
import { initialAvailability } from "../lib/technicianAvailability";
import { zoneOffsetMs } from "../lib/zonedTime";

// Outstanding work orders, their review, the archive and the result codes. The tests have a client of their own, so
// its lists hold only what is made here.

const prisma = createPrismaClient();
const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const ZONE = "America/Chicago";
const mine = `reviews-${run}`, other = `reviews-other-${run}`;
const today = todayInTz(ZONE), visited = addCalendarDays(today, -2);
const midnight = (date: string) => new Date(`${date}T00:00:00.000Z`);
/** An hour of a day on the branch's clock. */
const at = (date: string, hour: number) => { const wall = Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`); return new Date(wall - zoneOffsetMs(wall, ZONE)); };

interface Made { serviceId: string; technicianId: string; customerId: string; addressId: string; accountId: string }
const made = new Map<string, Made>();
const of = (clientId: string): Made => { const found = made.get(clientId); if (found === undefined) throw new Error(`No fixture for ${clientId}`); return found; };

/** A visit of the client's one customer; its own times when given, otherwise 9 to 10 AM of the day. */
async function visit(clientId: string, date: string, { type = "Service", status = "SCHEDULED" as "SCHEDULED" | "COMPLETED", hour = 9, end = at(date, hour + 1) }: { type?: string; status?: "SCHEDULED" | "COMPLETED"; hour?: number; end?: Date } = {}) {
  const { serviceId, technicianId, customerId, addressId } = of(clientId);
  return prisma.job.create({ data: { customerId, addressId, serviceId, durationMin: 60, status, workOrderType: type,
    appointment: { create: { technicianId, serviceDate: midnight(date), windowStart: at(date, hour), windowEnd: at(date, hour + 2), plannedStart: new Date(end.getTime() - 3_600_000), plannedEnd: end, sequence: hour } } } });
}
const row = (page: Page, order: number) => page.locator(`[data-order="${order}"]`);
const address = (order: number) => `/work-orders/outstanding?review=${order}`;
const review = (page: Page, title = "Repair Update") => page.getByRole("dialog", { name: title });
const press = (dialog: Locator, name: string) => dialog.getByRole("button", { name, exact: true }).click();
const code = (dialog: Locator, label = "Result Code") => dialog.getByLabel(label, { exact: true });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  for (const clientId of [mine, other]) {
    await prisma.client.create({ data: { id: clientId, name: clientId } });
    const metro = await prisma.metro.create({ data: { name: clientId, timezone: ZONE } });
    const dealership = await prisma.dealership.create({ data: { clientId, name: clientId } });
    const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: clientId, lat: 41.25, lng: -95.93 } });
    const technician = await prisma.technician.create({ data: { clientId, name: `Rita Review ${run}`, color: "#2563eb", homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
      availabilityVersions: initialAvailability(480, 1020), depotAssignments: { create: { depotId: depot.id, effectiveDate: midnight("1900-01-01") } } } });
    const service = await prisma.serviceCatalog.create({ data: { clientId, code: "FILTER", name: "Filter Change", estDurationMin: 60 } });
    const account = await prisma.account.create({ data: { clientId, accountNumber: "R-1", name: "Olive Outstanding", phone: "4025550177", email: "reviews@example.invalid", line1: "5 Review St", city: "Omaha", state: "NE", postalCode: "68102",
      lat: 41.25, lng: -95.94, source: "browser-test-reviews", importedAt: new Date() } });
    const customer = await prisma.customer.create({ data: { clientId, accountId: account.id, firstName: "Olive", lastName: "Outstanding", phone: "4025550177", email: "reviews@example.invalid",
      addresses: { create: { line1: "5 Review St", city: "Omaha", state: "NE", postalCode: "68102" } } }, include: { addresses: true } });
    made.set(clientId, { serviceId: service.id, technicianId: technician.id, customerId: customer.id, addressId: customer.addresses[0]?.id ?? "", accountId: account.id });
  }
  const { accountId, serviceId } = of(mine), owned = { clientId: mine, source: "browser-test-reviews" };
  await prisma.equipment.create({ data: { ...owned, accountId, externalId: "E1", description: "Softener 32K", serialNumber: "SN-1", condition: "Used" } });
  await prisma.product.create({ data: { ...owned, externalId: "P1", name: "Carbon Filter", unitPrice: "12.5000", taxable: true } });
  await prisma.recurringSeries.create({ data: { clientId: mine, accountId, serviceId, intervalUnit: "MONTH", intervalCount: 3, startDate: midnight(visited) } });
  await prisma.resultCode.create({ data: { clientId: other, code: "THEIRS", name: "Theirs" } });
});

test.beforeEach(async ({ context, baseURL }) => {
  if (baseURL === undefined) throw new Error("The browser tests have no base URL");
  await context.addCookies([{ name: CLIENT_COOKIE, value: mine, url: baseURL }]);
});

test.afterAll(async () => {
  const clients = { in: [mine, other] };
  await prisma.appointment.deleteMany({ where: { job: { customer: { clientId: clients } } } });
  await prisma.job.deleteMany({ where: { customer: { clientId: clients } } });
  await prisma.address.deleteMany({ where: { customer: { clientId: clients } } });
  await prisma.customer.deleteMany({ where: { clientId: clients } });
  await prisma.recurringSeries.deleteMany({ where: { clientId: clients } });
  await prisma.account.deleteMany({ where: { clientId: clients } });
  await prisma.product.deleteMany({ where: { clientId: clients } });
  await prisma.resultCode.deleteMany({ where: { clientId: clients } });
  await prisma.technician.deleteMany({ where: { clientId: clients } });
  await prisma.serviceCatalog.deleteMany({ where: { clientId: clients } });
  await prisma.depot.deleteMany({ where: { dealership: { clientId: clients } } });
  await prisma.dealership.deleteMany({ where: { clientId: clients } });
  await prisma.metro.deleteMany({ where: { name: clients } });
  await prisma.client.deleteMany({ where: { id: clients } });
  await prisma.$disconnect();
});

test("a client with no result codes is sent to add them, and a code is added, renamed, retired and restored", async ({ page }) => {
  const { orderNumber, id } = await visit(mine, visited);
  await page.goto(address(orderNumber));
  await expect(review(page).getByRole("alert")).toContainText("no result codes yet");
  await review(page).getByRole("link", { name: "Add Result Codes" }).click();
  await expect(page.getByRole("heading", { name: "Result Codes", level: 1 })).toBeVisible();
  await expect(page.getByText("No result codes yet.")).toBeVisible();
  const add = page.getByRole("form", { name: "Add a result code" });
  for (const [value, label] of [["FIXED", "Repaired"], ["PART", "Part Replaced"], ["OLD", "Old Code"]] as const) {
    await add.getByLabel("Code").fill(value);
    await add.getByLabel("Label").fill(label);
    await add.getByRole("button", { name: "Add Result Code" }).click();
    await expect(page.locator(`[data-result-code="${value}"]`)).toContainText(label);
  }
  await add.getByLabel("Code").fill("FIXED"); await add.getByLabel("Label").fill("Again");
  await add.getByRole("button", { name: "Add Result Code" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "already exists" })).toBeVisible();

  // A change made elsewhere reaches the open page, and an edited row keeps what was typed until its reader decides.
  const old = page.locator('[data-result-code="OLD"]');
  await prisma.resultCode.updateMany({ where: { clientId: mine, code: "OLD" }, data: { name: "Renamed Elsewhere" } });
  await expect(old).toContainText("Renamed Elsewhere", PUSHED);
  await old.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Label for OLD").fill("Typed Here");
  await prisma.resultCode.updateMany({ where: { clientId: mine, code: "OLD" }, data: { name: "Renamed Again" } });
  await expect(page.getByText("Result code OLD changed elsewhere.")).toBeVisible(PUSHED);
  await expect(old.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByRole("button", { name: "Load Their Changes" }).click();
  await old.getByRole("button", { name: "Save" }).click();
  await old.getByRole("button", { name: "Retire" }).click();
  await expect(old).toContainText("Retired");

  await page.goto(address(orderNumber));
  await expect(code(review(page)).getByRole("option")).toHaveText(["PART Part Replaced", "FIXED Repaired"]);
  await prisma.job.update({ where: { id }, data: { status: "CANCELLED" } });
  await expect(page.getByRole("dialog", { name: "Nothing to Review" })).toContainText(`Work order ${orderNumber} was cancelled.`, PUSHED);
});

test("a finished visit is reviewed in three steps, finalized, and found in the archive and on its customer's page", async ({ page }) => {
  const done = await visit(mine, visited), later = await visit(mine, addCalendarDays(today, 3)), { technicianId, accountId } = of(mine);
  const dayBefore = await prisma.technicianDayChange.findMany({ where: { technicianId } });
  await page.goto("/work-orders/outstanding");
  await expect(row(page, done.orderNumber)).toContainText("To Review");
  await expect(row(page, done.orderNumber)).toContainText(`Scheduled for ${shortDate(visited)}`);
  await expect(row(page, later.orderNumber)).toHaveCount(0);
  await row(page, done.orderNumber).getByRole("link", { name: /Review & Finalize/ }).click();
  await expect(page).toHaveURL(new RegExp(`review=${done.orderNumber}$`));

  let step = review(page);
  await expect(step).toContainText("Planned for 9:00 - 10:00 AM.");
  await expect(step.getByLabel("Actual Start (Optional)")).toHaveValue("");
  // Continue waits for a result code, and Finalize for a name.
  await expect(step.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
  await code(step).selectOption("FIXED");
  await step.getByLabel("Actual Start (Optional)").fill("09:10");
  await press(step, "Continue");
  await expect(step.getByRole("alert")).toHaveText("Give both the start and the end time, or leave both empty.");
  await step.getByLabel("Actual End (Optional)").fill("10:20");
  await press(step, "Add Another Result Code");
  await code(step, "Result Code 2").selectOption("PART");
  await step.getByLabel("Technician Notes (Optional)").fill("Changed the filter.");
  await press(step, "Continue");

  step = review(page, "Equipment Update");
  await expect(step).toBeVisible();
  expect(await prisma.workOrderReview.findUnique({ where: { jobId: done.id } })).toMatchObject({ version: 1, startMin: 550, endMin: 620, notes: "Changed the filter.", finalizedAt: null });
  await step.getByLabel("Customer Equipment").selectOption({ label: "Softener 32K, SN-1" });
  await expect(step).toContainText("WaterFlex has its condition as Used.");
  await step.getByLabel("Condition (Optional)").selectOption("Good");
  await step.getByLabel("Price (Optional)").fill("$1,249");
  await press(step, "Continue");

  step = review(page, "Transaction Update");
  await step.getByLabel("Product of charge 1").selectOption({ label: "Carbon Filter" });
  await expect(step.getByLabel("Unit price of charge 1")).toHaveValue("$12.50");
  // Without a quantity there is no sum, not even of zero.
  await expect(step.locator("[data-charges-total]")).toHaveCount(0);
  await step.getByLabel("Quantity of charge 1").fill("2");
  await expect(step.locator("[data-charges-total]")).toHaveText("$25.00");
  await expect(step).toContainText("Not Known");
  await press(step, "Save Draft");
  await expect(page.getByText(`The review of work order ${done.orderNumber} was saved.`)).toBeVisible();
  await expect(row(page, done.orderNumber)).toContainText("Draft Saved");

  // Reopened, it is as it was left, and unchanged steps are passed without another save.
  await page.goto(address(done.orderNumber));
  await expect(review(page).getByLabel("Actual End (Optional)")).toHaveValue("10:20");
  await press(review(page), "Continue"); await expect(review(page, "Equipment Update").getByLabel("Price (Optional)")).toHaveValue("1249.00");
  await press(review(page, "Equipment Update"), "Continue");
  expect((await prisma.workOrderReview.findUniqueOrThrow({ where: { jobId: done.id } })).version).toBe(3);
  await expect(step.getByLabel("Count This as the FILTER Filter Change Visit")).toBeChecked();
  await expect(step.getByRole("button", { name: "Finalize", exact: true })).toBeDisabled();
  await step.getByLabel("Finalized By").fill("Tess Tester");
  await press(step, "Finalize");
  await expect(page.getByText(`Work order ${done.orderNumber} was finalized.`)).toBeVisible();
  await expect(row(page, done.orderNumber)).toHaveCount(0);

  expect((await prisma.job.findUniqueOrThrow({ where: { id: done.id } })).status).toBe("COMPLETED");
  expect((await prisma.recurringSeries.findFirstOrThrow({ where: { accountId } })).lastVisitDate).toEqual(midnight(visited));
  // A plan made for the technician's day stays valid: finalizing does not mark the day as changed.
  expect(await prisma.technicianDayChange.findMany({ where: { technicianId } })).toEqual(dayBefore);

  await page.goto("/work-orders/archive");
  await expect(row(page, done.orderNumber)).toContainText(`Completed on ${shortDate(visited)}`);
  await expect(row(page, done.orderNumber)).toContainText("FIXED Repaired");
  await row(page, done.orderNumber).getByRole("link", { name: String(done.orderNumber) }).click();
  await expect(page).toHaveURL(new RegExp(`${customerHref("R-1", "work-orders", done.orderNumber)}$`));
  const sheet = page.getByRole("region", { name: "What Was Done" });
  for (const text of ["9:10 - 10:20 AM", "PART Part Replaced", "by Tess Tester", "Changed the filter."]) await expect(sheet).toContainText(text);
  for (const text of ["Softener 32K", "$1,249.00"]) await expect(page.getByRole("region", { name: "Equipment Serviced" })).toContainText(text);
  for (const text of ["Carbon Filter", "Total Before Tax $25.00"]) await expect(page.getByRole("region", { name: "Parts and Charges" })).toContainText(text);
});

test("an open review follows changes made elsewhere, keeps what was typed, and closes when it was finalized elsewhere", async ({ page }) => {
  const job = await visit(mine, visited);
  await page.goto(address(job.orderNumber));
  const step = review(page), notes = step.getByLabel("Technician Notes (Optional)");
  await expect(step).toBeVisible();
  await prisma.workOrderReview.create({ data: { jobId: job.id, notes: "From elsewhere" } });
  await expect(notes).toHaveValue("From elsewhere", PUSHED);
  await notes.fill("Typed here");
  await prisma.workOrderReview.update({ where: { jobId: job.id }, data: { notes: "Elsewhere again", version: 2 } });
  await expect(step.getByText("This review changed elsewhere.")).toBeVisible(PUSHED);
  await expect(notes).toHaveValue("Typed here");
  await expect(step.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
  await press(step, "Load Their Changes");
  await expect(notes).toHaveValue("Elsewhere again");

  // Leaving with something typed asks first; leaving without does not.
  await notes.fill("Not kept");
  await press(step, "Cancel");
  await press(page.getByRole("dialog", { name: "Are you sure you want to quit this review?" }), "Continue Reviewing");
  await expect(notes).toHaveValue("Not kept");
  await prisma.$transaction([prisma.workOrderReview.update({ where: { jobId: job.id }, data: { finalizedAt: new Date(), finalizedBy: "Ann Other" } }), prisma.job.update({ where: { id: job.id }, data: { status: "COMPLETED" } })]);
  const gone = page.getByRole("dialog", { name: "Nothing to Review" });
  await expect(gone).toContainText(`Work order ${job.orderNumber} was finalized by Ann Other.`, PUSHED);
  await press(gone, "Close");
  await expect(page).toHaveURL(/\/work-orders\/outstanding$/);
});

test("a save over a newer one, another client's work order or code, and a visit still to come are refused", async ({ page }) => {
  const job = await visit(mine, visited), coming = await visit(mine, addCalendarDays(today, 3), { hour: 13 }), theirs = await visit(other, visited);
  const draft = { start: "", end: "", resultCodes: ["FIXED"], notes: "", equipment: [], charges: [] };
  const save = async (jobId: string, version: number, changed: object = {}) => {
    const answer = await page.request.post(`/api/work-orders/${jobId}/review`, { data: { version, draft: { ...draft, ...changed } } });
    return { status: answer.status(), body: JSON.stringify(await answer.json()) };
  };
  await page.goto("/work-orders/outstanding");
  expect(await save(job.id, 0)).toMatchObject({ status: 200, body: '{"version":1}' });
  expect((await save(job.id, 0)).status).toBe(409);
  expect((await save(job.id, 1, { resultCodes: ["THEIRS"] })).body).toContain("Result code THEIRS is no longer offered");
  expect((await save(job.id, 1, { resultCodes: [""] })).status).toBe(400);
  expect((await save(job.id, 1, { charges: [{ productId: "nobody", description: "Water", quantity: "1", unitPrice: "1" }] })).status).toBe(409);
  expect((await save(coming.id, 0)).body).toContain("planned time has not passed yet");
  expect((await save(theirs.id, 0)).status).toBe(404);
  const finalize = (seriesIds: string[]) => page.request.post(`/api/work-orders/${job.id}/finalize`, { data: { version: 1, draft, finalizedBy: "Tess Tester", seriesIds } });
  expect((await finalize(["not-a-series"])).status()).toBe(409);
  // The refused one kept nothing of itself; and the series already had a visit that day, so it is not moved again.
  expect(await prisma.workOrderReview.findUnique({ where: { jobId: job.id } })).toMatchObject({ version: 1, finalizedAt: null });
  expect((await finalize([])).status()).toBe(200);
  expect((await finalize([])).status()).toBe(409);
});

test("a visit becomes outstanding by the clock, without any change to it", async ({ page }) => {
  const job = await visit(mine, today, { end: new Date(Date.now() + 12_000) });
  await page.goto("/work-orders/outstanding");
  await expect(row(page, job.orderNumber)).toHaveCount(0);
  await expect(row(page, job.orderNumber)).toContainText("To Review", { timeout: 20_000 });
});

test("the archive is narrowed by technician, type and date, exports what it shows, and follows new ones", async ({ page }) => {
  const older = addCalendarDays(today, -40), repair = await visit(mine, older, { type: "Repair, Rental", status: "COMPLETED", hour: 11 });
  await page.goto("/work-orders/archive");
  await expect(row(page, repair.orderNumber)).toContainText("None yet");
  await page.getByLabel("Work Order Type").selectOption("Repair, Rental");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(row(page, repair.orderNumber)).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export" }).click()]);
  expect(download.suggestedFilename()).toBe("work-orders-archive.csv");
  const csv = await (await page.request.get(await page.getByRole("link", { name: "Export" }).getAttribute("href") ?? "")).text();
  expect(csv.trim().split("\r\n")).toEqual(["Order,Customer,Account,Type,Requested,Completed,Technician,Reason Codes,Result Codes",
    `${repair.orderNumber},Olive Outstanding,R-1,"Repair, Rental",${today},${older},Rita Review ${run},FILTER Filter Change,`]);

  await page.getByRole("button", { name: "Clear Filters" }).click();
  await page.getByLabel("Date To").fill(addCalendarDays(today, -30));
  await expect(page).toHaveURL(new RegExp(`to=${addCalendarDays(today, -30)}`));
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByLabel("Date To").fill(addCalendarDays(today, -41));
  await expect(page.getByText("No completed work order matches these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear Filters" }).click();
  await page.getByLabel("Technician").selectOption({ label: `Rita Review ${run}` });
  // Chosen straight after another, each still counts: the dates stay cleared and the technician stays chosen.
  await page.getByLabel("Work Order Type").selectOption("Repair, Rental");
  await expect(page).toHaveURL(/\/archive\?technician=[^&]+&type=Repair%2C\+Rental$/);
  await page.getByLabel("Date From").fill(today); await page.getByLabel("Date To").fill(older);
  await expect(page.getByRole("alert").filter({ hasText: "must not be after the last" })).toBeVisible();
  await page.getByRole("button", { name: "Clear Filters" }).click();
  await expect(page).toHaveURL(/\/archive$/);
  const added = await visit(mine, older, { status: "COMPLETED", hour: 14 });
  await expect(row(page, added.orderNumber)).toBeVisible(PUSHED);
  await expect(page.getByRole("button", { name: "Email PDF" })).toBeDisabled();
});
