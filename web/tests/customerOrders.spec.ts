import { test, expect, type Locator, type Page } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { customerHref } from "../lib/customerSections";
import { shortDate } from "../lib/customerWorkOrdersCore";
import { addCalendarDays, todayInTz } from "../lib/date";
import { initialAvailability } from "../lib/technicianAvailability";
import { zoneOffsetMs } from "../lib/zonedTime";

// Adding a delivery or a work order from a customer's page. Only the booking service is answered by the test: taking the
// work order in, its ticket's balance, the deliveries and the day calendar are the portal's own.

const prisma = createPrismaClient();

const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const SOURCE = "browser-test-orders";
const ZONE = "America/Chicago";
const today = todayInTz(ZONE);
const inDays = (count: number) => addCalendarDays(today, count);
const MAIN = `O${run}-1`, EXEMPT = `O${run}-2`, UNPLACED = `O${run}-3`, OTHERS = `O${run}-9`;
const other = `orders-other-${run}`;
const CODE = `CO${run}`, TECHNICIAN = `Orders Tech ${run}`, BRANCH = `Orders branch ${run}`;
const SERVICE = `S${run}`;
const WATER = `Spring Water ${run}`, FEE = `Fuel Fee ${run}`;
const midnight = (date: string) => new Date(`${date}T00:00:00.000Z`);
/** An hour of a day on the branch's clock. */
const at = (date: string, hour: number) => { const wall = Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`); return new Date(wall - zoneOffsetMs(wall, ZONE)); };

const accountId = async (accountNumber: string) => (await prisma.account.findUniqueOrThrow({ where: { clientId_accountNumber: { clientId: DEFAULT_CLIENT_ID, accountNumber } } })).id;
const jobsOf = (accountNumber: string) => prisma.job.findMany({ where: { customer: { account: { clientId: DEFAULT_CLIENT_ID, accountNumber } } }, orderBy: { orderNumber: "asc" }, include: { reasonCodes: true } });
const deliveriesOf = (accountNumber: string) => prisma.delivery.findMany({ where: { account: { clientId: DEFAULT_CLIENT_ID, accountNumber } }, orderBy: { externalId: "asc" }, include: { lines: { orderBy: { position: "asc" } } } });
const open = (page: Page, number: string, path: Parameters<typeof customerHref>[1] = "") => page.goto(customerHref(number, path));
/** Presses a button until its window is there, as a press before the page is ready does nothing. */
async function openDialog(page: Page, button: string, title: string): Promise<Locator> {
  const dialog = page.getByRole("dialog", { name: title });
  await expect(async () => { await page.getByRole("button", { name: button, exact: true }).click(); await expect(dialog).toBeVisible({ timeout: 1_000 }); }).toPass();
  return dialog;
}
async function chooseCode(dialog: Locator) {
  await dialog.getByRole("combobox").first().fill(CODE);
  await dialog.getByRole("option").filter({ hasText: CODE }).click();
}

/** Two-hour times held for five minutes, or for `heldMs`: each how many days from today, and the hour it starts. */
const held = (times: ReadonlyArray<readonly [number, number]>, heldMs = 300_000, name = "offer") => times.map(([days, hour], index) => ({ offerId: `${name}-${index + 1}`, date: inDays(days),
  windowStart: at(inDays(days), hour).toISOString(), windowEnd: at(inDays(days), hour + 2).toISOString(), expiresAt: new Date(Date.now() + heldMs).toISOString() }));
type Offers = ReturnType<typeof held>;
/** Tomorrow 9 to 11 AM, and the day after 1 to 3 PM. */
const twoDays = () => held([[1, 9], [2, 13]]);
/** Answers for the booking service: the times it finds, and why it refuses the one picked, with the times it has instead. */
async function mockBooking(page: Page, { offers = twoDays, refuse }: { offers?: () => Offers; refuse?: { error: string; offers: () => Offers } } = {}) {
  const calls: { path: string; body: unknown }[] = [];
  await page.route("**/api/book/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/book/", ""), body: unknown = route.request().postDataJSON();
    calls.push({ path, body });
    const jobId = typeof body === "object" && body !== null && "jobId" in body ? String(body.jobId) : "";
    if (path === "refresh") return route.fulfill({ json: { jobId, offers: offers(), search: { outcome: "AVAILABLE", prescribedSearchCompleted: true, elapsedMs: 50, retryable: false } } });
    if (path === "select" && refuse !== undefined) return route.fulfill({ status: 409, json: { error: refuse.error, offers: refuse.offers() } });
    if (path === "select") return route.fulfill({ json: { appointmentId: jobId, windowStart: offers()[1]?.windowStart, windowEnd: offers()[1]?.windowEnd, holdId: "hold-1", expiresAt: new Date(Date.now() + 300_000).toISOString() } });
    return route.fulfill({ json: { success: true } });
  });
  return calls;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await prisma.client.create({ data: { id: other, name: `Other orders ${run}` } });
  for (const [clientId, accountNumber, name, lat] of [[DEFAULT_CLIENT_ID, MAIN, "Olive Orders", 41.25], [DEFAULT_CLIENT_ID, EXEMPT, "Exempt Orders", 41.25], [DEFAULT_CLIENT_ID, UNPLACED, "Una Placed", null], [other, OTHERS, "Other Orders", 41.25]] as const)
    await prisma.account.create({ data: { clientId, accountNumber, name, phone: "4025550177", email: "orders@example.invalid", line1: "5 Order St", city: "Omaha", state: "NE", postalCode: "68102",
      lat, lng: lat === null ? null : -95.94, source: SOURCE, importedAt: new Date() } });
  const main = await accountId(MAIN), exempt = await accountId(EXEMPT);
  await prisma.accountBilling.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: exempt, source: SOURCE, taxExempt: true } });
  await prisma.accountService.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: main, source: SOURCE, externalId: SERVICE, type: "DELIVERY", description: "Spring route", nextDate: midnight(inDays(9)) } });
  await prisma.product.createMany({ data: [{ clientId: DEFAULT_CLIENT_ID, source: SOURCE, externalId: `W${run}`, name: WATER, unitPrice: "6.9700", taxable: true }, { clientId: DEFAULT_CLIENT_ID, source: SOURCE, externalId: `F${run}`, name: FEE, unitPrice: "1.9500", taxable: false }] });
  await prisma.delivery.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: main, source: SOURCE, externalId: `V${run}`, status: "Scheduled", deliveryDate: midnight(inDays(9)) } });
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: CODE, name: `Orders check ${run}`, estDurationMin: 60 } });
  // The client's one branch, whose time zone is its clock and whose schedule is the nearest.
  const metro = await prisma.metro.create({ data: { name: BRANCH, timezone: ZONE } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: BRANCH } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: BRANCH, lat: 41.2565, lng: -95.9345 } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: TECHNICIAN, color: "#2563eb", homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
    availabilityVersions: initialAvailability(480, 1020), depotAssignments: { create: { depotId: depot.id, effectiveDate: midnight("1900-01-01") } } } });
  // One visit in the third account's name, on the day the first held time falls.
  const person = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: await accountId(UNPLACED), firstName: "Una", lastName: "Placed", phone: "4025550177", email: "orders@example.invalid",
    addresses: { create: { line1: "5 Order St", city: "Omaha", state: "NE", postalCode: "68102" } } }, include: { addresses: true } });
  await prisma.job.create({ data: { customerId: person.id, addressId: person.addresses[0]?.id ?? "", serviceId: service.id, durationMin: 60, status: "SCHEDULED",
    appointment: { create: { technicianId: technician.id, serviceDate: midnight(inDays(1)), windowStart: at(inDays(1), 13), windowEnd: at(inDays(1), 15), plannedStart: at(inDays(1), 13), plannedEnd: at(inDays(1), 14), sequence: 0 } } } });
});

test.afterAll(async () => {
  const mine = { clientId: { in: [DEFAULT_CLIENT_ID, other] }, source: SOURCE };
  await prisma.appointment.deleteMany({ where: { job: { customer: { account: mine } } } });
  await prisma.job.deleteMany({ where: { customer: { account: mine } } });
  await prisma.address.deleteMany({ where: { customer: { account: mine } } });
  await prisma.customer.deleteMany({ where: { account: mine } });
  await prisma.account.deleteMany({ where: mine });
  await prisma.product.deleteMany({ where: mine });
  await prisma.scheduleDay.deleteMany({ where: { technician: { name: TECHNICIAN } } });
  await prisma.technician.deleteMany({ where: { name: TECHNICIAN } });
  await prisma.depot.deleteMany({ where: { name: BRANCH } });
  await prisma.dealership.deleteMany({ where: { name: BRANCH } });
  await prisma.metro.deleteMany({ where: { name: BRANCH } });
  await prisma.serviceCatalog.deleteMany({ where: { code: CODE } });
  await prisma.client.delete({ where: { id: other } });
  await prisma.$disconnect();
});

test.describe("Add Delivery", () => {
  test("a delivery is added from the board, with its sums and the tax it cannot know", async ({ page }) => {
    await open(page, MAIN);
    const dialog = await openDialog(page, "Add New Delivery", "Add Delivery");
    await expect(dialog.getByText("Olive Orders, Account")).toBeVisible();
    // An empty ticket adds up to nothing; one with an item half filled in has no sum, not even of zero.
    const total = dialog.locator("[data-ticket-total]");
    await expect(total).toHaveText("$0.00");
    await expect(dialog.getByLabel("Skip Next Regular Delivery Date")).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByLabel("Date", { exact: true }).fill(inDays(4));
    await dialog.getByLabel("Service (Optional)").selectOption(SERVICE);
    await dialog.getByLabel("Skip Next Regular Delivery Date").check();
    await expect(dialog.getByText(shortDate(inDays(9)))).toBeVisible();
    await dialog.getByLabel("Quantity of item 1").fill("5");
    await dialog.getByLabel("Product of item 1").selectOption({ label: WATER });
    // An amount shows its dollar sign, which is no part of what is typed.
    await expect(dialog.getByLabel("Unit price of item 1")).toHaveValue("$6.97");
    await dialog.getByLabel("Unit price of item 1").focus();
    await expect(dialog.getByLabel("Unit price of item 1")).toHaveValue("6.97");
    await expect(dialog.locator("[data-item='1']")).toContainText("$34.85");
    await expect(dialog.locator("[data-item='1']")).toContainText("Not Known");
    await dialog.getByRole("button", { name: "Add Another Product" }).click();
    await dialog.getByLabel("Product of item 2").selectOption({ label: FEE });
    await expect(total).toContainText("Not known until every item has a quantity and a price");
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByLabel("Quantity of item 2").fill("0");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Enter a quantity above zero for each item.");
    await dialog.getByLabel("Quantity of item 2").fill("1");
    await expect(dialog.locator("[data-item='2']")).toContainText("$0.00");
    await expect(total).toHaveText("$36.80");
    await expect(dialog.getByText("Total Before Tax")).toBeVisible();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/^Delivery P\d+ was added\.$/)).toBeVisible();
    await expect(dialog).toHaveCount(0);

    const [added] = (await deliveriesOf(MAIN)).filter(row => row.source === "PORTAL");
    expect(added).toMatchObject({ status: "Scheduled", serviceNumber: SERVICE, total: null, poNumber: null, truck: null });
    expect([added?.deliveryDate.toISOString().slice(0, 10), added?.skipsDate?.toISOString().slice(0, 10)]).toEqual([inDays(4), inDays(9)]);
    expect(added?.lines.map(line => [line.description, line.quantity?.toFixed(2), line.extendedPrice?.toFixed(2), line.tax?.toFixed(2) ?? null, line.total?.toFixed(2) ?? null]))
      .toEqual([[WATER, "5.00", "34.85", null, null], [FEE, "1.00", "1.95", "0.00", "1.95"]]);
    await expect(page.getByRole("row").filter({ hasText: shortDate(inDays(4)) })).toContainText(`${WATER}+1 more`);
    if (added === undefined) throw new Error("The delivery was not stored");
    await open(page, MAIN, "deliveries");
    await expect(page.locator(`[data-delivery="${added.externalId}"]`)).toContainText("Total Before Tax $36.80");
  });

  test("leaving asks first, and so does deleting an item with something in it", async ({ page }) => {
    await open(page, MAIN, "deliveries");
    const dialog = await openDialog(page, "Add Delivery", "Add Delivery");
    await expect(dialog.getByRole("button", { name: "Remove item 1" })).toBeDisabled();
    await dialog.getByLabel("Quantity of item 1").fill("2");
    await dialog.getByRole("button", { name: "Remove item 1" }).click();
    const deleting = page.getByRole("dialog", { name: "Are you sure you want to delete this item from the list?" });
    await deleting.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog.getByLabel("Quantity of item 1")).toHaveValue("2");
    await page.keyboard.press("Escape");
    const quitting = page.getByRole("dialog", { name: "Are you sure you want to quit adding this delivery?" });
    await quitting.getByRole("button", { name: "Continue Adding Delivery" }).click();
    await dialog.getByRole("button", { name: "Remove item 1" }).click();
    await deleting.getByRole("button", { name: "Delete" }).click();
    await expect(dialog.getByLabel("Quantity of item 1")).toHaveValue("");
    // Nothing is left in it, so it closes without asking.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("a customer who pays no tax has a whole total", async ({ page }) => {
    await open(page, EXEMPT, "deliveries");
    const dialog = await openDialog(page, "Add Delivery", "Add Delivery");
    await dialog.getByLabel("Date", { exact: true }).fill(today);
    await dialog.getByLabel("Quantity of item 1").fill("2");
    await dialog.getByLabel("Product of item 1").selectOption({ label: WATER });
    await expect(dialog.getByText("Ticket Total")).toBeVisible();
    await expect(dialog.locator("[data-ticket-total]")).toHaveText("$13.94");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-delivery]").getByText("Total $13.94")).toBeVisible();
    expect((await deliveriesOf(EXEMPT)).map(row => row.total?.toFixed(2))).toEqual(["13.94"]);
  });

  test("an open page shows a delivery added elsewhere, which a retry never doubles, and it can be removed", async ({ page }) => {
    await open(page, MAIN, "deliveries");
    await expect(page.locator(`[data-delivery="V${run}"]`)).toBeVisible();
    const body = { requestId: crypto.randomUUID(), date: inDays(6), serviceNumber: null, skipNext: false, message: "Ring twice", truck: "", poNumber: "", items: [{ productId: null, description: "Loaner cooler", quantity: "1", unitPrice: "0" }] };
    const send = () => page.request.post(`/api/customers/${MAIN}/deliveries`, { data: body });
    const first: unknown = await (await send()).json(), again: unknown = await (await send()).json();
    expect(again).toEqual(first);
    const added = page.locator("[data-delivery]").filter({ hasText: "Ring twice" });
    await expect(added).toBeVisible(PUSHED);
    await expect(added).toContainText("Added in the Portal");
    await expect(added).toHaveCount(1);
    // One from WaterFlex is only changed there.
    await expect(page.locator(`[data-delivery="V${run}"]`).getByRole("button", { name: /Remove/ })).toHaveCount(0);
    await added.getByRole("button", { name: /Remove/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
    await expect(added).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("what cannot be right is refused, and so is another dealership's customer", async ({ request }) => {
    const item = { productId: null, description: "Cooler", quantity: "1", unitPrice: "5" };
    const send = async (account: string, changed: object) => { const response = await request.post(`/api/customers/${account}/deliveries`, { data: { requestId: crypto.randomUUID(), date: inDays(1), serviceNumber: null, skipNext: false, message: "", truck: "", poNumber: "", items: [item], ...changed } }); return response.status(); };
    const before = await prisma.delivery.count();
    expect(await send(OTHERS, {})).toBe(404);
    for (const changed of [{ date: inDays(-1) }, { serviceNumber: "none-such" }, { skipNext: true }, { items: [] }, { items: [{ ...item, quantity: "0" }] }, { items: [{ ...item, unitPrice: "-1" }] }, { items: [{ ...item, productId: "none-such" }] }, { total: "1.00" }])
      expect(await send(MAIN, changed), JSON.stringify(changed)).toBe(400);
    expect((await request.delete(`/api/customers/${MAIN}/deliveries/V${run}`)).status()).toBe(404);
    expect(await prisma.delivery.count()).toBe(before);
  });
});

test.describe("Add Work Order", () => {
  test("a work order is booked at a held time, beside the day it falls on, and its ticket shows the balance", async ({ page }) => {
    const calls = await mockBooking(page);
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    for (const [label, value] of [["First Name", "Olive"], ["Last Name", "Orders"], ["Phone", "(402) 555-0177"], ["Email", "orders@example.invalid"]] as const) await expect(dialog.getByLabel(label, { exact: true })).toHaveValue(value);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Choose a reason code.");
    await chooseCode(dialog);
    await dialog.getByLabel("Customer Request").fill("Softener is loud");
    await dialog.getByLabel("Display Current Outstanding Balance on the Ticket").check();
    await dialog.getByRole("button", { name: "Find Times" }).click();
    // The calendar opens on the first day with a time, which is chosen to begin with and marked across the technicians.
    const day = dialog.locator("[data-day]"), slot = day.locator("[data-offer]"), days = dialog.getByRole("group", { name: "Days with open times" }).getByRole("button");
    const column = day.locator(`[data-day-technician="${TECHNICIAN}"]`), band = column.locator("[data-offer-band]"), chosen = dialog.locator("footer");
    await expect(day).toHaveAttribute("data-day", inDays(1));
    await expect(days).toHaveText([/1 Time$/, /1 Time$/]);
    await expect(days.first()).toHaveAttribute("aria-pressed", "true");
    await expect(slot).toHaveText(/^9:00 - 11:00 AMHeld for [45]:\d\d$/);
    await expect(slot.getByRole("radio")).toBeChecked();
    await expect(chosen).toContainText("9:00 AM to 11:00 AM");
    await expect(column.locator("[data-day-visit]")).toContainText("1:00 - 2:00 PM");
    await expect(band).toBeVisible();
    // Another day is only looked at until one of its times is chosen.
    await days.nth(1).click();
    await expect(day).toHaveAttribute("data-day", inDays(2));
    await expect(slot.getByRole("radio")).not.toBeChecked();
    await expect(chosen).toContainText("9:00 AM to 11:00 AM");
    await slot.click();
    await expect(slot.getByRole("radio")).toBeChecked();
    await expect(chosen).toContainText("1:00 PM to 3:00 PM");
    await expect(band).toBeVisible();
    // Choosing one books nothing.
    expect(calls.map(call => call.path)).toEqual(["refresh"]);
    await day.getByRole("button", { name: "Previous day" }).click();
    await expect(day).toHaveAttribute("data-day", inDays(1));
    await expect(column.locator("[data-day-visit]")).toBeVisible();
    await expect(band).toHaveCount(0);
    await day.getByRole("button", { name: "Previous day" }).click();
    await expect(day.getByText("No open time on this day")).toBeVisible();
    await dialog.getByRole("button", { name: "Book Appointment" }).click();
    await expect(page.getByText(/^The work order is booked for .*1:00 PM to 3:00 PM\.$/)).toBeVisible();
    await expect(dialog).toHaveCount(0);

    const [job, ...more] = await jobsOf(MAIN);
    expect(more).toEqual([]);
    expect(job).toMatchObject({ status: "PENDING", customerRequest: "Softener is loud", showBalance: true, callFirst: false });
    expect(calls).toEqual([{ path: "refresh", body: { jobId: job?.id } }, { path: "select", body: { jobId: job?.id, offerId: "offer-2" } }]);
    // The balance was never imported, so the ticket says so rather than showing zero.
    await open(page, MAIN, "work-orders");
    await page.getByRole("link", { name: String(job?.orderNumber) }).click();
    const balance = page.locator("dl > div, tr").filter({ hasText: "Current Outstanding Balance" });
    await expect(balance).toBeVisible();
    await expect(balance).toContainText("Not given");
    // An import gives the balance, and the open ticket follows it. Then the balance is taken off again.
    await prisma.accountBalance.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: await accountId(MAIN), source: SOURCE, period: "CURRENT_BALANCE", amount: "82.15" } });
    await expect(balance).toContainText("$82.15", PUSHED);
    await page.getByRole("button", { name: "Hide Balance on Ticket" }).click();
    await expect(page.getByText("The ticket no longer shows the balance.")).toBeVisible();
    await expect(balance).toHaveCount(0);
    await page.getByRole("button", { name: "Show Balance on Ticket" }).click();
    await expect(balance).toContainText("$82.15");
  });

  test("another time allotted gives the held times back, and leaving asks whether to keep the work order", async ({ page }) => {
    const calls = await mockBooking(page);
    const before = (await jobsOf(MAIN)).length;
    await open(page, MAIN);
    const dialog = await openDialog(page, "Add New Work Order", "Add Work Order");
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await expect(dialog.locator("[data-offer]")).toHaveCount(1);
    await dialog.getByLabel("Time Allotted (min)").fill("90");
    await expect(dialog.getByText("The work order changed since these times were found. Find times again.")).toBeVisible();
    await expect.poll(() => calls.map(call => call.path)).toEqual(["refresh", "release"]);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await expect(dialog.locator("[data-offer]")).toHaveCount(1);
    const job = (await jobsOf(MAIN)).at(-1);
    expect(job).toMatchObject({ durationMin: 90, status: "PENDING" });
    expect((await jobsOf(MAIN)).length).toBe(before + 1);

    await page.keyboard.press("Escape");
    const asking = page.getByRole("dialog", { name: "Keep this work order?" });
    await asking.getByRole("button", { name: "Go Back" }).click();
    await expect(dialog.locator("[data-offer]")).toHaveCount(1);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await asking.getByRole("button", { name: "Discard Work Order" }).click();
    await expect(page.getByText("The work order was discarded.")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await jobsOf(MAIN)).filter(row => row.id === job?.id && row.status === "PENDING")).toEqual([]);
    expect(calls.map(call => call.path)).toEqual(["refresh", "release", "refresh", "release"]);
  });

  test("kept, it waits in Unassigned; placed by hand, it opens on the schedule", async ({ page }) => {
    await mockBooking(page);
    await open(page, MAIN, "work-orders");
    let dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await expect(dialog.locator("[data-offer]")).toHaveCount(1);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("dialog", { name: "Keep this work order?" }).getByRole("button", { name: "Keep in Unassigned" }).click();
    await expect(page.getByText("The work order is waiting in Unassigned.")).toBeVisible();
    const kept = (await jobsOf(MAIN)).at(-1);
    expect(kept?.status).toBe("PENDING");
    await expect(page.locator(`[data-order="${kept?.orderNumber}"]`)).toBeVisible(PUSHED);

    dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await chooseCode(dialog);
    const opening = page.waitForRequest(request => new URL(request.url()).pathname === "/work-orders/schedule" && request.url().includes("placeJob="));
    await dialog.getByRole("button", { name: "Place on Schedule" }).click();
    const asked = new URL((await opening).url()).searchParams;
    await page.waitForURL(/\/work-orders\/schedule/);
    const placed = (await jobsOf(MAIN)).at(-1);
    expect(placed?.id).not.toBe(kept?.id);
    expect(asked.get("placeJob")).toBe(placed?.id);
    await expect(page.locator("[data-portal-frame]")).toHaveAttribute("data-section", "work-orders");
  });

  test("a customer without a location can only go to follow-up", async ({ page }) => {
    await open(page, UNPLACED, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await expect(dialog.getByText("WaterFlex has no location for this account, so it can only be sent to follow-up.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Find Times" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Place on Schedule" })).toHaveCount(0);
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Request Follow-Up" }).click();
    await expect(page.getByText("The work order was sent to follow-up.")).toBeVisible();
    expect((await jobsOf(UNPLACED)).length).toBe(2);
  });

  test("the day calendar follows a visit moved elsewhere while the window is open", async ({ page }) => {
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    const day = dialog.locator("[data-day]");
    await expect(day).toHaveAttribute("data-day-ready", "true");
    await day.getByRole("button", { name: "Next day" }).click();
    const visit = day.locator(`[data-day-technician="${TECHNICIAN}"] [data-day-visit]`);
    await expect(visit).toContainText("1:00 - 2:00 PM");
    await prisma.appointment.updateMany({ where: { technician: { name: TECHNICIAN } }, data: { plannedStart: at(inDays(1), 14), plannedEnd: at(inDays(1), 15) } });
    await expect(visit).toContainText("2:00 - 3:00 PM", PUSHED);
  });

  test("the day's arrows stay where they are from one day to the next", async ({ page }) => {
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    const day = dialog.locator("[data-day]"), title = day.locator("[data-schedule-date]");
    const buttons = ["Previous day", "Next day", "Today"].map(name => day.getByRole("button", { name, exact: true }));
    const places = async () => (await Promise.all([title, ...buttons].map(item => item.boundingBox()))).map(box => { if (box === null) throw new Error("The day's controls are not drawn"); return [box.x, box.y, box.width]; });
    await expect(title).toHaveAttribute("data-schedule-date", today);
    const first = await places();
    // Two weeks hold every weekday's name, so the longest one too.
    for (let count = 1; count <= 14; count += 1) {
      await day.getByRole("button", { name: "Next day" }).click();
      await expect(title).toHaveAttribute("data-schedule-date", inDays(count));
      // No heading runs past the width kept for it.
      expect(await title.evaluate(element => element.scrollWidth <= element.clientWidth), inDays(count)).toBe(true);
      expect(await places(), inDays(count)).toEqual(first);
    }
    await day.getByRole("button", { name: "Today", exact: true }).click();
    await expect(day).toHaveAttribute("data-day", today);
  });

  test("a time is chosen and booked from the keyboard", async ({ page }) => {
    const calls = await mockBooking(page, { offers: () => held([[1, 9], [1, 14]]) });
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    const times = dialog.getByRole("group", { name: "Open times", exact: true }).getByRole("radio");
    await expect(times).toHaveCount(2);
    await expect(dialog.getByRole("group", { name: "Days with open times" }).getByRole("button")).toHaveText([/2 Times$/]);
    await dialog.getByRole("button", { name: "Today", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(times.first()).toBeFocused();
    await expect(times.first()).toHaveAccessibleName(/9:00 AM to 11:00 AM$/);
    await page.keyboard.press("ArrowDown");
    await expect(times.last()).toBeChecked();
    const book = dialog.getByRole("button", { name: "Book Appointment" });
    for (let count = 0; count < 12 && !await book.evaluate(element => element === document.activeElement); count += 1) await page.keyboard.press("Tab");
    await expect(book).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/^The work order is booked for .*2:00 PM to 4:00 PM\.$/)).toBeVisible();
    expect(calls.map(call => call.body)).toContainEqual(expect.objectContaining({ offerId: "offer-2" }));
  });

  test("a time whose hold runs out says so and is not swapped for another", async ({ page }) => {
    const calls = await mockBooking(page, { offers: () => [...held([[1, 9]], 2_500), ...held([[1, 14]], 300_000, "later")] });
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    const first = dialog.locator("[data-offer='offer-1']"), later = dialog.locator("[data-offer='later-1']");
    await expect(first.getByRole("radio")).toBeChecked();
    await expect(first).toContainText("Expired");
    await expect(first.getByRole("radio")).toBeDisabled();
    await expect(later.getByRole("radio")).not.toBeChecked();
    await expect(dialog.getByRole("button", { name: "Choose a Time" })).toBeDisabled();
    await expect(dialog.locator("[data-offer-band]")).toHaveCount(0);
    await later.click();
    await expect(dialog.getByRole("button", { name: "Book Appointment" })).toBeEnabled();
    expect(calls.map(call => call.path)).toEqual(["refresh"]);
  });

  test("once every hold ran out, the window says to search again", async ({ page }) => {
    await mockBooking(page, { offers: () => held([[1, 9], [2, 13]], 2_000) });
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    const days = dialog.getByRole("group", { name: "Days with open times" });
    await expect(days).toBeVisible();
    await expect(dialog.getByRole("status").filter({ hasText: "ran out" })).toHaveText("The held times ran out. Search again to see what is open now.");
    await expect(days).toHaveCount(0);
    await expect(dialog.locator("[data-offer]")).toContainText("Expired");
    await expect(dialog.getByRole("button", { name: "Choose a Time" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Search Again" })).toBeEnabled();
  });

  test("a time taken meanwhile is refused with its reason and the times open now", async ({ page }) => {
    const error = "That time is no longer available. These are the times open now.";
    const calls = await mockBooking(page, { refuse: { error, offers: () => held([[1, 11], [3, 9]], 300_000, "new") } });
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await dialog.getByRole("button", { name: "Book Appointment" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(error);
    // The new times are offered, and none is chosen for the user.
    const slot = dialog.locator("[data-offer='new-1']");
    await expect(slot.getByRole("radio")).not.toBeChecked();
    await expect(dialog.getByRole("button", { name: "Choose a Time" })).toBeDisabled();
    await slot.click();
    await expect(dialog.getByRole("button", { name: "Book Appointment" })).toBeEnabled();
    expect(calls.map(call => call.path)).toEqual(["refresh", "select"]);
  });

  test("a search that finds nothing says so and points to the schedule", async ({ page }) => {
    await page.route("**/api/book/refresh", route => { const body: unknown = route.request().postDataJSON(); const jobId = typeof body === "object" && body !== null && "jobId" in body ? String(body.jobId) : "";
      return route.fulfill({ json: { jobId, offers: [], search: { outcome: "NO_CANDIDATE_FOUND", prescribedSearchCompleted: true, elapsedMs: 50, retryable: false } } }); });
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await expect(dialog.getByRole("status").filter({ hasText: "found no time" })).toHaveText("The booking service found no time within the dealer's booking horizon. Choose Place on Schedule to place it yourself.");
    await expect(dialog.locator("[data-offer]")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Find Times" })).toBeEnabled();
  });

  test("another dealership's work order keeps its own ticket", async ({ request }) => {
    const [job] = await jobsOf(MAIN);
    const patch = (account: string) => request.patch(`/api/customers/${account}/work-orders/${job?.id}`, { data: { showBalance: false } });
    expect((await patch(OTHERS)).status()).toBe(404);
    expect((await patch(UNPLACED)).status()).toBe(404);
    expect((await jobsOf(MAIN))[0]?.showBalance).toBe(true);
    expect((await request.get(`/api/customers/${OTHERS}/day?date=${today}`)).status()).toBe(404);
    expect((await request.get(`/api/customers/${MAIN}/day?date=tomorrow`)).status()).toBe(400);
  });
});
