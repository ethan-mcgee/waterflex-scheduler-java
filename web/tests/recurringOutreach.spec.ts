import { test, expect, type APIRequestContext, type Locator, type Page } from "./portalTest";
import { z } from "zod";
import { createPrismaClient } from "../lib/portalDatabase";
import { CLIENT_COOKIE } from "../lib/clients";
import { shortDate } from "../lib/customerWorkOrdersCore";
import { addCalendarDays, todayInTz } from "../lib/date";
import type { MessageSender } from "../lib/messageSender";
import { notifyCustomers } from "../lib/outreachActions";
import { STANDARD_MESSAGE } from "../lib/outreachCore";
import { finalizeReview } from "../lib/workOrderReviews";
import { nextDue } from "../lib/recurrenceCore";
import { initialAvailability } from "../lib/technicianAvailability";

// The Recurring page: telling customers that a visit is due while sending is off, calls, skipping, booking, scheduled sends
// and times reserved before. The tests have clients of their own, so the page holds only what is made here.

const prisma = createPrismaClient();
const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const ZONE = "America/Chicago";
const mine = `outreach-${run}`, other = `outreach-other-${run}`, clients = { in: [mine, other] };
const today = todayInTz(ZONE), soon = addCalendarDays(today, 10);
const midnight = (date: string) => new Date(`${date}T00:00:00.000Z`);
const outreach = (tab = "not-notified") => `/work-orders/recurring?tab=${tab}`;
const dayText = (date: string) => midnight(date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** T-1 can be written to, T-2 not at all, and T-3 has no location. DEMO-1 is a demo customer. */
const ACCOUNTS = ["T-1", "T-2", "T-3", "DEMO-1"] as const;
type AccountNumber = (typeof ACCOUNTS)[number];
interface Made { technicianId: string; depotId: string; filter: string; check: string; accounts: Map<string, string> }
const made = new Map<string, Made>();
const of = (clientId: string): Made => { const found = made.get(clientId); if (found === undefined) throw new Error(`No fixture for ${clientId}`); return found; };

/** A filter change every three months, due on `dueDate`. */
async function series(accountNumber: AccountNumber, dueDate = soon, clientId = mine, code: "filter" | "check" = "filter") {
  const { [code]: serviceId, accounts } = of(clientId), accountId = accounts.get(accountNumber);
  if (accountId === undefined) throw new Error(`No account ${accountNumber}`);
  const { id } = await prisma.recurringSeries.create({ data: { clientId, accountId, serviceId, workOrderType: "Maintenance", durationMin: 45, customerRequest: "Replace the filters", callFirst: true, showBalance: false, intervalUnit: "MONTH", intervalCount: 3, startDate: midnight(dueDate) } });
  return { seriesId: id, dueDate };
}
type Cycle = Awaited<ReturnType<typeof series>>;
const post = (request: APIRequestContext, path: string, data: unknown) => request.post(`/api/recurring/outreach/${path}`, { data });
const orderFor = (accountNumber: AccountNumber, requestId: string) => ({ requestId, accountNumber, firstName: "Tara", lastName: "Outreach", email: "outreach@example.invalid", phone: "4025550166", serviceCode: "FILTER", durationMin: 45 });
async function booked(request: APIRequestContext, cycle: Cycle, accountNumber: AccountNumber, requestId = crypto.randomUUID()): Promise<string> {
  const response = await post(request, "visit", { ...cycle, by: "Sam", order: orderFor(accountNumber, requestId) });
  expect(response.status(), await response.text()).toBe(201);
  return z.object({ jobId: z.string() }).parse(await response.json()).jobId;
}
/** Puts a waiting work order on the calendar, as the schedule would. */
const placeOn = (jobId: string, date: string) => prisma.$transaction([
  prisma.appointment.create({ data: { jobId, technicianId: of(mine).technicianId, serviceDate: midnight(date), windowStart: new Date(`${date}T14:00:00Z`), windowEnd: new Date(`${date}T18:00:00Z`), plannedStart: new Date(`${date}T15:00:00Z`), plannedEnd: new Date(`${date}T15:45:00Z`), sequence: 1 } }),
  prisma.job.update({ where: { id: jobId }, data: { status: "SCHEDULED" } })]);
/** A notice by text and email that is still to go out, as a provider's later sends would be kept. */
const scheduled = ({ seriesId, dueDate }: Cycle, at = new Date(`${soon}T15:00:00Z`)) => prisma.outreachCycle.create({ data: { seriesId, dueDate: midnight(dueDate), messages: { create: (["TEXT", "EMAIL"] as const).map(channel => ({ number: 1, channel,
  recipient: channel === "TEXT" ? "4025550166" : "outreach@example.invalid", subject: channel === "TEXT" ? null : "Due", body: "Your visit is due.", status: "SCHEDULED", scheduledFor: at, createdBy: "Sam" })) } } });
const reserve = ({ seriesId, dueDate }: Cycle, date: string) => prisma.reservation.create({ data: { seriesId, dueDate: midnight(dueDate), depotId: of(mine).depotId, technicianId: of(mine).technicianId, serviceDate: midnight(date), startMin: 540, endMin: 585 } });
const row = (page: Page, { seriesId, dueDate }: Cycle) => page.locator(`[data-cycle="${seriesId}:${dueDate}"]`);
const press = (inside: Page | Locator, name: string | RegExp) => inside.getByRole("button", { name, exact: true }).click();
async function fromMenu(page: Page, cycle: Cycle, action: string) { await row(page, cycle).getByRole("button", { name: /^More for/ }).click(); await press(page.getByRole("group", { name: /^More for/ }), action); }
const tabCount = (page: Page, tab: string) => page.getByRole("navigation", { name: "Outreach" }).getByRole("link", { name: new RegExp(`^${tab}`) });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  for (const clientId of [mine, other]) {
    await prisma.client.create({ data: { id: clientId, name: clientId } });
    const metro = await prisma.metro.create({ data: { name: clientId, timezone: ZONE } });
    const dealership = await prisma.dealership.create({ data: { clientId, name: "Clear Water" } });
    const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: clientId, lat: 41.25, lng: -95.93 } });
    const technician = await prisma.technician.create({ data: { clientId, name: `Oda Outreach ${run}`, color: "#2563eb", homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
      availabilityVersions: initialAvailability(480, 1020), depotAssignments: { create: { depotId: depot.id, effectiveDate: midnight("1900-01-01") } } } });
    const code = async (value: string, name: string) => (await prisma.serviceCatalog.create({ data: { clientId, code: value, name, estDurationMin: 45, bufferPct: 0 } })).id;
    const accounts = new Map<string, string>();
    for (const accountNumber of ACCOUNTS) accounts.set(accountNumber, (await prisma.account.create({ data: { clientId, accountNumber, name: `Tara ${accountNumber}`, phone: accountNumber === "T-2" ? null : "4025550166", email: accountNumber === "T-2" ? null : "outreach@example.invalid",
      line1: "5 Outreach St", city: "Omaha", state: "NE", postalCode: "68102", ...(accountNumber === "T-3" ? {} : { lat: 41.25, lng: -95.94 }), source: accountNumber === "DEMO-1" ? "DEMO" : "browser-test-outreach", importedAt: new Date() } })).id);
    made.set(clientId, { technicianId: technician.id, depotId: depot.id, filter: await code("FILTER", "Filter Change"), check: await code("CHECK", "System Check"), accounts });
  }
});

test.beforeEach(async ({ context, baseURL }) => {
  if (baseURL === undefined) throw new Error("The browser tests have no base URL");
  await context.addCookies([{ name: CLIENT_COOKIE, value: mine, url: baseURL }]);
});

/** Each test starts without recurring work orders. */
test.afterEach(async () => {
  const jobs = { customer: { clientId: clients } };
  await prisma.reservation.deleteMany({ where: { series: { clientId: clients } } });
  await prisma.recurringSeries.deleteMany({ where: { clientId: clients } });
  await prisma.appointment.deleteMany({ where: { job: jobs } });
  await prisma.job.deleteMany({ where: jobs });
  await prisma.address.deleteMany({ where: jobs });
  await prisma.customer.deleteMany({ where: { clientId: clients } });
  await prisma.messageTemplate.deleteMany({ where: { clientId: clients } });
});

test.afterAll(async () => {
  await prisma.account.deleteMany({ where: { clientId: clients } });
  await prisma.resultCode.deleteMany({ where: { clientId: clients } });
  await prisma.technician.deleteMany({ where: { clientId: clients } });
  await prisma.serviceCatalog.deleteMany({ where: { clientId: clients } });
  await prisma.depot.deleteMany({ where: { dealership: { clientId: clients } } });
  await prisma.dealership.deleteMany({ where: { clientId: clients } });
  await prisma.metro.deleteMany({ where: { name: clients } });
  await prisma.client.deleteMany({ where: { id: clients } });
  await prisma.$disconnect();
});

test("while sending is off a notice is recorded, nobody is contacted, and the customer stays under Not Notified", async ({ page }) => {
  await page.goto("/work-orders/recurring");
  await expect(tabCount(page, "Not Notified")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "No Recurring Work Orders Yet" })).toBeVisible();
  const reachable = await series("T-1"), unreachable = await series("T-2", addCalendarDays(today, -2));
  // Both reach the open page by themselves.
  await expect(row(page, reachable)).toBeVisible(PUSHED);
  await expect(page.getByRole("note")).toContainText("Sending is off.");
  await expect(row(page, unreachable)).toContainText("No Phone or Email");
  await expect(row(page, unreachable)).toContainText("2 days overdue");

  await page.getByRole("checkbox", { name: "Select all" }).check();
  await press(page, "Notify 2 Customers");
  const panel = page.getByRole("region", { name: "Notify customers" });
  await expect(panel).toContainText("These customers are skipped");
  await press(panel, "Record 1 Notice");
  await expect(panel.getByRole("alert")).toHaveText("Enter your name.");
  await panel.getByLabel("Your Name").fill("Sam");
  await press(panel, "Record 1 Notice");
  await expect(panel.getByRole("status")).toHaveText("1 Notice Recorded");
  for (const text of ["Text and Email1", "Sending is off, so nobody was contacted.", "1 Customer Skipped"]) await expect(panel).toContainText(text);
  await press(panel, "Done");

  await expect(row(page, reachable)).toContainText("Notice Not Sent", PUSHED);
  await expect(tabCount(page, "Not Notified")).toContainText("2");
  await expect(tabCount(page, "Waiting for Reply")).toContainText("0");
  const messages = await prisma.outreachMessage.findMany({ where: { cycle: { series: { clientId: mine } } }, orderBy: { channel: "asc" } });
  expect(messages.map(({ channel, recipient, status, sentAt, createdBy }) => ({ channel, recipient, status, sentAt, createdBy }))).toEqual([
    { channel: "EMAIL", recipient: "outreach@example.invalid", status: "NOT_SENT", sentAt: null, createdBy: "Sam" }, { channel: "TEXT", recipient: "4025550166", status: "NOT_SENT", sentAt: null, createdBy: "Sam" }]);
  expect(messages[1]?.body).toMatch(/^Clear Water: Hi Tara T-1, your Filter Change is due .+, 20\d\d\. Please call us/);
  await fromMenu(page, reachable, "View Outreach History");
  const history = page.getByRole("dialog", { name: "Tara T-1" });
  await expect(history).toContainText("Sending was off, so (402) 555-0166 got nothing. By Sam");
  for (const text of ["Account T-1", "Reach Via", "Notice Not Sent"]) await expect(history).toContainText(text);
  // What can be done next stands at its foot.
  await press(history, "Skip This Visit");
  await expect(page.getByRole("dialog", { name: "Skip This Visit?" })).toBeVisible();
});

test("a logged call has the customer waiting, and three days without a booking make it No Response on the open page", async ({ page }) => {
  const cycle = await series("T-1"), silent = await series("T-2");
  await page.goto(outreach());
  await fromMenu(page, silent, "Log a Call");
  let dialog = page.getByRole("dialog", { name: "Log a Call" });
  await dialog.getByLabel("Outcome").selectOption("No Answer");
  await dialog.getByLabel("Your Name").fill("Sam");
  await press(dialog, "Log Call");
  // A call nobody answered is not a contact.
  await expect(row(page, silent)).toContainText("Called, No Answer", PUSHED);
  await fromMenu(page, cycle, "Log a Call");
  dialog = page.getByRole("dialog", { name: "Log a Call" });
  await dialog.getByLabel("Outcome").selectOption("Left a Message");
  await dialog.getByLabel("Note").fill("Asked them to ring back");
  await expect(dialog.getByLabel("Your Name")).toHaveValue("Sam");
  await press(dialog, "Log Call");
  await expect(row(page, cycle)).toHaveCount(0, PUSHED);
  await tabCount(page, "Waiting for Reply").click();
  await expect(row(page, cycle)).toContainText(`Last contact ${shortDate(today)}`);

  await prisma.outreachEvent.updateMany({ where: { cycle: { seriesId: cycle.seriesId } }, data: { createdAt: new Date(Date.now() - 4 * 86_400_000) } });
  await expect(row(page, cycle)).toHaveCount(0, PUSHED);
  await tabCount(page, "No Response").click();
  await expect(row(page, cycle).getByRole("link", { name: "Call (402) 555-0166" })).toHaveAttribute("href", "tel:4025550166");
});

test("skipping a visit moves the next one an interval on, ending the plan stops it, and either is completed", async ({ page }) => {
  const skipped = await series("T-1"), ended = await series("T-2");
  await reserve(skipped, soon);
  await page.goto(outreach());
  await expect(row(page, skipped)).toContainText(`Reserved ${dayText(soon)}`);
  await fromMenu(page, skipped, "Skip This Visit");
  let dialog = page.getByRole("dialog", { name: "Skip This Visit" });
  await expect(dialog).toContainText("The time reserved for it is given back.");
  // Each choice says what it does before it is made.
  const after = nextDue({ intervalUnit: "MONTH", intervalCount: 3, startDate: soon, lastVisitDate: null, skippedDue: soon });
  await expect(dialog.getByLabel(/^Skip This Visit Only/)).toBeChecked();
  await expect(dialog).toContainText(`The plan goes on. The next visit is due ${shortDate(after)}.`);
  await expect(dialog).toContainText("No more visits come due.");
  await dialog.getByLabel("Your Name").fill("Sam");
  await press(dialog, "Skip Visit");
  await expect(row(page, skipped)).toHaveCount(0, PUSHED);
  const stored = await prisma.recurringSeries.findUniqueOrThrow({ where: { id: skipped.seriesId }, include: { reservations: true } });
  expect([stored.skippedDue?.toISOString().slice(0, 10), stored.active, stored.reservations[0]?.status]).toEqual([soon, true, "RELEASED"]);
  // The customer's own page has the next one.
  await page.goto("/customers/T-1/work-orders");
  await expect(page.locator(`[data-recurring="${skipped.seriesId}"]`)).toContainText(shortDate(after));

  await page.goto(outreach());
  await fromMenu(page, ended, "Skip This Visit");
  dialog = page.getByRole("dialog", { name: "Skip This Visit" });
  await dialog.getByLabel(/^End the Recurring Plan/).check();
  await dialog.getByLabel("Reason").selectOption("Customer Moved");
  await press(dialog, "End Plan");
  await expect(row(page, ended)).toHaveCount(0, PUSHED);
  await tabCount(page, "Completed").click();
  await expect(row(page, skipped)).toContainText("Customer Declined This Visit");
  await expect(row(page, ended)).toContainText("Plan Ended");
  await expect(row(page, ended)).toContainText("Customer Moved");
  // What was read before it was skipped is refused.
  const again = await post(page.request, "calls", { ...skipped, outcome: "SPOKE", note: null, by: "Sam" });
  expect([again.status(), await again.json()]).toEqual([409, { error: "Account T-1's next visit changed elsewhere. Check the list, then try again." }]);
});

test("a visit is booked for a customer from the page, filled in from their plan", async ({ page }) => {
  // Without a location it can only go to follow-up, which needs no booking service.
  const cycle = await series("T-3");
  await page.goto(outreach());
  await fromMenu(page, cycle, "Book Visit for Customer");
  const dialog = page.getByRole("dialog", { name: "Book Visit for Customer" });
  await expect(dialog).toContainText(`Filter Change, due ${shortDate(soon)}.`);
  await expect(dialog.locator('[data-step="done"]')).toContainText("Tara");
  // It opens on the day the visit is due. As from the customer's page, tomorrow is the first day it can be booked on.
  const day = dialog.locator("[data-day]");
  await expect(day).toHaveAttribute("data-day", soon);
  await dialog.getByLabel("Go to date").fill(addCalendarDays(today, 1));
  await expect(day).toHaveAttribute("data-day", addCalendarDays(today, 1));
  await expect(dialog.getByRole("button", { name: "Previous day" })).toBeDisabled();
  await dialog.getByLabel("Go to date").fill(today);
  await expect(day).toHaveAttribute("data-day", addCalendarDays(today, 1));
  await expect(dialog.getByRole("button", { name: "Today", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("combobox", { name: "Reason Code", exact: true })).toHaveValue(/Filter Change/);
  await expect(dialog.getByLabel("Customer Request")).toHaveValue("Replace the filters");
  await expect(dialog.getByRole("combobox", { name: "Work Order Type" })).toHaveValue("Maintenance");
  // The X is its way out too, and asks as Escape does.
  await dialog.getByLabel("Purchase Order").fill("PO-1");
  await press(dialog, "Close");
  await press(page.getByRole("dialog", { name: "Are you sure you want to quit booking this visit?" }), "Continue Booking Visit");
  await dialog.getByLabel("Purchase Order").fill("");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await press(dialog, "Request Follow-Up");
  await expect(row(page, cycle)).toHaveCount(0, PUSHED);
  await tabCount(page, "Booked").click();
  await expect(page.locator('[data-group="attention"]')).toContainText("In Follow-Up");
  await expect(row(page, cycle).getByRole("link", { name: "Open Follow-Up" })).toBeVisible();
  const job = await prisma.job.findFirstOrThrow({ where: { customer: { clientId: mine } }, include: { outreachCycles: true } });
  expect([job.workOrderType, job.durationMin, job.callFirst, job.outreachCycles[0]?.seriesId]).toEqual(["Maintenance", 45, true, cycle.seriesId]);
});

test("a plan's own time is kept without being shown, until the visit is for other reason codes", async ({ page }) => {
  for (const [other, minutes] of [[null, 90], ["CHECK", 45]] as const) {
    const cycle = await series("T-3");
    await prisma.recurringSeries.update({ where: { id: cycle.seriesId }, data: { durationMin: 90 } });
    await page.goto(outreach());
    await fromMenu(page, cycle, "Book Visit for Customer");
    const dialog = page.getByRole("dialog", { name: "Book Visit for Customer" }), code = dialog.getByRole("combobox", { name: "Reason Code", exact: true });
    await expect(code).toHaveValue(/Filter Change/);
    await expect(dialog.getByLabel(/Time Allotted/)).toHaveCount(0);
    if (other !== null) { await code.fill(other); await dialog.getByRole("option").filter({ hasText: other }).click(); }
    await press(dialog, "Request Follow-Up");
    await expect(dialog).toHaveCount(0);
    const job = await prisma.job.findFirstOrThrow({ where: { customer: { clientId: mine }, outreachCycles: { some: { seriesId: cycle.seriesId } } } });
    expect([job.allottedMin, job.durationMin, job.durationOverridden]).toEqual([minutes, minutes, minutes === 90]);
    await prisma.recurringSeries.delete({ where: { id: cycle.seriesId } });
  }
});

test("a due visit is booked once, shows its day once it is placed, and is due again when it is cancelled", async ({ page }) => {
  const { request } = page, cycle = await series("T-1", today);
  const requestId = crypto.randomUUID(), jobId = await booked(request, cycle, "T-1", requestId);
  expect(await booked(request, cycle, "T-1", requestId)).toBe(jobId);
  const { orderNumber } = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
  const taken = `Account T-1 already has a visit booked, work order ${orderNumber}.`;
  const second = await post(request, "visit", { ...cycle, by: null, order: orderFor("T-1", crypto.randomUUID()) });
  expect([second.status(), await second.json()]).toEqual([409, { error: taken }]);
  expect(await prisma.job.count({ where: { customer: { clientId: mine }, status: "PENDING" } })).toBe(1);
  const skip = await post(request, "skip", { items: [cycle], what: "VISIT", reason: "Other", note: null, by: "Sam" });
  expect([skip.status(), await skip.json()]).toEqual([409, { error: taken }]);
  await page.goto(outreach("booked"));
  await expect(row(page, cycle)).toContainText("Not on the Schedule");
  await placeOn(jobId, soon);
  await expect(row(page, cycle)).toContainText("Visit Booked", PUSHED);
  await expect(row(page, cycle)).toContainText(`${dayText(soon)}8:00 AM`);
  await expect(row(page, cycle)).toContainText(`Booked ${shortDate(today)} by Sam`);
  await expect(row(page, cycle).getByRole("link", { name: `#${orderNumber}` })).toHaveAttribute("href", `/customers/T-1/work-orders/${orderNumber}`);
  await prisma.$transaction([prisma.appointment.updateMany({ where: { jobId }, data: { cancelledAt: new Date() } }), prisma.job.update({ where: { id: jobId }, data: { status: "CANCELLED" } })]);
  await expect(row(page, cycle)).toHaveCount(0, PUSHED);
  await tabCount(page, "Not Notified").click();
  await expect(row(page, cycle)).toContainText("Not Contacted");
  await booked(request, cycle, "T-1");
  await expect(row(page, cycle)).toHaveCount(0, PUSHED);
});

test("a time reserved for a visit is listed whatever its due date, and is booked or given back from its row", async ({ page }) => {
  const far = await series("T-1", addCalendarDays(today, 200)), near = await series("T-2");
  await page.goto(outreach());
  await expect(row(page, near)).toBeVisible();
  await expect(row(page, far)).toHaveCount(0);
  const held = await reserve(far, soon), given = await reserve(near, soon);
  await expect(row(page, far)).toContainText(`Reserved ${dayText(soon)}9:00 - 9:45 AM with Oda Outreach ${run}`, PUSHED);

  await press(row(page, near), /^Release/);
  let dialog = page.getByRole("dialog", { name: "Release the reserved time?" });
  await press(dialog, "Keep Time");
  expect((await prisma.reservation.findUniqueOrThrow({ where: { id: given.id } })).status).toBe("RESERVED");
  await press(row(page, near), /^Release/);
  await press(dialog, "Release");
  await expect(row(page, near)).not.toContainText("Reserved", PUSHED);
  expect((await prisma.reservation.findUniqueOrThrow({ where: { id: given.id } })).status).toBe("RELEASED");

  await scheduled(far);
  await page.goto(outreach("waiting"));
  await press(row(page, far), /^Book the time/);
  dialog = page.getByRole("dialog", { name: "Book the Reserved Time" });
  await expect(dialog.getByLabel("First Name")).toHaveValue("Tara");
  await expect(dialog.getByLabel("Phone")).toHaveValue("4025550166");
  await dialog.getByLabel("Last Name").fill("");
  await expect(dialog.getByRole("button", { name: "Add Work Order" })).toBeDisabled();
  await dialog.getByLabel("Last Name").fill("Outreach");
  await press(dialog, "Add Work Order");
  await expect(row(page, far)).toHaveCount(0, PUSHED);
  const { status, jobId } = await prisma.reservation.findUniqueOrThrow({ where: { id: held.id } });
  if (jobId === null) throw new Error("The reservation has no work order");
  expect([status, await prisma.outreachMessage.count({ where: { status: "SCHEDULED", cycle: { seriesId: far.seriesId } } })]).toEqual(["BOOKED", 0]);
  await tabCount(page, "Booked").click();
  // It is placed on the day that was reserved for it.
  const { metroId } = await prisma.depot.findUniqueOrThrow({ where: { id: of(mine).depotId } });
  await expect(row(page, far).getByRole("link", { name: "Place on the Schedule" })).toHaveAttribute("href", `/work-orders/schedule?metroId=${metroId}&date=${soon}&placeJob=${jobId}`);
});

test("a scheduled send is called off as a batch, is kept in the history, and only one of two people cancels it", async ({ page }) => {
  const { request } = page, first = await series("T-1"), second = await series("T-3"), later = await series("DEMO-1");
  await scheduled(first); await scheduled(second); await scheduled(later, new Date(`${addCalendarDays(soon, 1)}T15:00:00Z`));
  await page.goto(outreach("waiting"));
  const batches = page.locator('[data-group^="scheduled"]'), batch = batches.first();
  await expect(batches).toHaveCount(2);
  await expect(batch.getByRole("rowheader")).toContainText(`Scheduled · Sends ${dayText(soon)} at 9:00 AM`);
  await press(batch, "Cancel Scheduled Send");
  const dialog = page.getByRole("dialog", { name: "Cancel the Scheduled Send?" });
  await expect(dialog).toContainText(`The notices to 2 customers set for ${dayText(soon)} at 9:00 AM won't go out.`);
  await press(dialog, "Cancel Send");
  await expect(dialog.getByRole("alert")).toHaveText("Enter your name.");
  await dialog.getByLabel("Your Name").fill("Sam");
  await press(dialog, "Cancel Send");
  await expect(page.getByText("2 scheduled notices were cancelled.")).toBeVisible();
  await expect(row(page, first)).toHaveCount(0, PUSHED);
  await expect(row(page, later)).toBeVisible();
  await tabCount(page, "Not Notified").click();
  await expect(row(page, first)).toContainText("Not Contacted");
  await fromMenu(page, first, "View Outreach History");
  await expect(page.getByRole("dialog", { name: "Tara T-1" })).toContainText("Scheduled Send Cancelled");

  const both = await Promise.all(["Ana", "Ben"].map(by => post(request, "cancel-send", { items: [later], by })));
  expect(both.map(response => response.status()).sort()).toEqual([200, 409]);
  expect(await prisma.outreachEvent.count({ where: { cycle: { seriesId: later.seriesId }, kind: "SEND_CANCELLED" } })).toBe(1);
  // One that went out is refused, and stays as it was sent.
  await prisma.outreachMessage.updateMany({ where: { cycle: { seriesId: later.seriesId } }, data: { status: "SENT", sentAt: new Date() } });
  const late = await post(request, "cancel-send", { items: [later], by: "Sam" });
  expect([late.status(), await late.json()]).toEqual([409, { error: "This notice already went out or was cancelled. Check the list." }]);
  expect((await post(request, "cancel-send", { items: [later], by: " " })).status()).toBe(400);
});

test("an address from before the page had its states still opens it, and a failed notice says so at the top", async ({ page }) => {
  await series("T-1");
  await page.goto("/work-orders/recurring/outreach?tab=waiting&days=30");
  await expect(page).toHaveURL(/\/work-orders\/recurring\?tab=waiting&days=30$/);
  await expect(page.getByLabel("Due Window")).toHaveValue("30");
  for (const tab of ["list", "demand"]) {
    await page.goto(`/work-orders/recurring?tab=${tab}`);
    await expect(tabCount(page, "Not Notified")).toHaveAttribute("aria-current", "page");
  }
  await page.getByRole("checkbox", { name: "Select all" }).check();
  await press(page, "Notify 1 Customer");
  const panel = page.getByRole("region", { name: "Notify customers" }), failed = page.getByRole("alert").filter({ hasText: "The notices were not recorded" });
  await panel.getByLabel("Your Name").fill("Sam");
  await page.route("**/api/recurring/outreach/notify", route => route.fulfill({ status: 503, json: { error: "The portal is busy." } }));
  await press(panel, "Record 1 Notice");
  await expect(failed).toContainText("The portal is busy. Your selection and settings are kept.");
  await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
  await page.unroute("**/api/recurring/outreach/notify");
  await press(failed, "Try Again");
  await expect(panel.getByRole("status")).toHaveText("1 Notice Recorded");
  await expect(failed).toHaveCount(0);
});

test("a finalized visit completes the due dates it is counted for, and one it is not counted for is due again", async ({ page }) => {
  const counted = await series("T-1"), uncounted = await series("T-1", soon, mine, "check");
  const { code } = await prisma.resultCode.create({ data: { clientId: mine, code: `DONE-${run}`, name: "Done" } });
  for (const { seriesId, dueDate } of [counted, uncounted]) {
    const jobId = await booked(page.request, { seriesId, dueDate }, "T-1");
    await placeOn(jobId, addCalendarDays(today, seriesId === counted.seriesId ? -1 : -2));
    expect(await finalizeReview(mine, jobId, { version: 0, draft: { start: "10:00", end: "10:45", resultCodes: [code], notes: "", equipment: [], charges: [] }, finalizedBy: "Sam", seriesIds: seriesId === counted.seriesId ? [seriesId] : [] }, new Date())).not.toHaveProperty("error");
  }
  await page.goto(outreach("completed"));
  await expect(row(page, counted)).toContainText("Done");
  await expect(row(page, uncounted)).toHaveCount(0);
  await tabCount(page, "Not Notified").click();
  await expect(row(page, uncounted)).toBeVisible();
});

test("with a provider, notices are really sent, a refusal shows as a delivery problem, and demo customers are never written to", async ({ page }) => {
  const cycle = await series("T-1"), demo = await series("DEMO-1");
  await notifyCustomers(mine, { items: [cycle], by: "Sam" }, null);
  const sent: string[] = [];
  const sender: MessageSender = message => { sent.push(`${message.channel} ${message.recipient}`); return Promise.resolve(message.channel === "TEXT" ? { sent: false, problem: "The number cannot get texts." } : { sent: true }); };
  expect(await notifyCustomers(mine, { items: [cycle, demo], by: "Sam" }, sender)).toEqual({ sent: 0, failed: 1, notSent: 1, skipped: 0 });
  // The notice recorded before, and the demo customer's, went nowhere.
  expect(sent.sort()).toEqual(["EMAIL outreach@example.invalid", "TEXT 4025550166"]);
  expect((await prisma.outreachMessage.findMany({ where: { cycle: { seriesId: demo.seriesId } } })).map(item => item.status)).toEqual(["NOT_SENT", "NOT_SENT"]);
  await page.goto(outreach("waiting"));
  await expect(page.locator('[data-group="problem"]')).toContainText("The number cannot get texts.");
  await row(page, cycle).getByRole("button", { name: "Edit Contact" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Contact" });
  await dialog.getByLabel("Do Not Send Text Messages").check();
  await press(dialog, "Save");
  await press(dialog, "Close");
  await fromMenu(page, cycle, "View Outreach History");
  await expect(page.getByRole("dialog", { name: "Tara T-1" })).toContainText("Email Only", PUSHED);
});

test("a service's message is reworded for every customer, and a save over a newer wording is refused", async ({ page }) => {
  await series("T-1");
  await page.goto(outreach());
  await page.getByRole("checkbox", { name: "Select all" }).check();
  await press(page, "Notify 1 Customer");
  await press(page, "Preview Filter Change");
  const dialog = page.getByRole("dialog", { name: "Message Preview" }), wording = dialog.getByLabel("Text Message");
  await wording.fill("Hi {name}");
  await press(dialog, "Save Message");
  await expect(dialog.getByRole("alert")).toHaveText("{name} is not something a message can fill in.");
  await wording.fill("Hi {customer}, time for your {service}.");
  await expect(dialog.getByRole("complementary", { name: "Preview" })).toContainText("Hi Tara T-1, time for your Filter Change.");
  await prisma.messageTemplate.create({ data: { ...STANDARD_MESSAGE, serviceId: of(mine).filter, clientId: mine, textBody: "Theirs, {customer}." } });
  await expect(dialog.getByText("This message was changed elsewhere.")).toBeVisible(PUSHED);
  await expect(wording).toHaveValue("Hi {customer}, time for your {service}.");
  await press(dialog, "Load Their Changes");
  await expect(wording).toHaveValue("Theirs, {customer}.");
  await press(dialog, "Use the Standard Message");
  await press(dialog, "Save Message");
  await expect(dialog).toHaveCount(0);
  // The standard wording is not kept as the client's own.
  expect(await prisma.messageTemplate.count({ where: { clientId: mine } })).toBe(0);
});

test("filters narrow the list, a longer window finds more, and the selection is exported to call from", async ({ page }) => {
  const near = await series("T-1"), far = await series("T-2", addCalendarDays(today, 45));
  await page.goto(outreach());
  await expect(row(page, near)).toBeVisible();
  await expect(row(page, far)).toHaveCount(0);
  await page.getByLabel("Due Window").selectOption("Next 60 Days");
  await expect(row(page, far)).toBeVisible();
  const download = page.waitForEvent("download");
  await press(page, "Export Call List");
  expect((await download).suggestedFilename()).toBe(`call-list-${today}.csv`);
  await prisma.recurringSeries.update({ where: { id: far.seriesId }, data: { workOrderType: "Service" } });
  await page.getByLabel("Work Order Type").selectOption("Service", PUSHED);
  await expect(row(page, near)).toHaveCount(0);
  await prisma.recurringSeries.update({ where: { id: far.seriesId }, data: { workOrderType: "Maintenance" } });
  await expect(page.getByRole("heading", { name: "No Visits Match These Filters" })).toBeVisible(PUSHED);
  await page.getByRole("status").getByRole("button", { name: "Clear Filters" }).click();
  await expect(row(page, near)).toBeVisible();
});

test("another client's outreach can neither be read nor changed", async ({ page }) => {
  const { request } = page, theirs = await series("T-1", soon, other);
  await scheduled(theirs);
  await page.goto(outreach());
  await expect(page.getByRole("heading", { name: "No Recurring Work Orders Yet" })).toBeVisible();
  const refused = { error: "A recurring work order is no longer there." };
  for (const [path, data] of [["notify", { items: [theirs], by: "Sam" }], ["calls", { ...theirs, outcome: "SPOKE", note: null, by: "Sam" }], ["skip", { items: [theirs], what: "PLAN", reason: "Other", note: null, by: "Sam" }], ["visit", { ...theirs, by: null, order: orderFor("T-1", crypto.randomUUID()) }]] as const) {
    const response = await post(request, path, data);
    expect([path, response.status(), await response.json()]).toEqual([path, 404, refused]);
  }
  expect((await request.get(`/api/recurring/outreach/visit?${new URLSearchParams(theirs).toString()}`)).status()).toBe(404);
  expect((await request.patch(`/api/recurring/outreach/messages/${of(other).filter}`, { data: { ...STANDARD_MESSAGE, revision: "" } })).status()).toBe(404);
  // Nor called off: it reads as one that is not there to cancel, and it still goes out.
  expect((await post(request, "cancel-send", { items: [theirs], by: "Sam" })).status()).toBe(409);
  expect(await prisma.outreachMessage.count({ where: { cycle: { series: { clientId: other } }, status: "SCHEDULED" } })).toBe(2);
  expect(await prisma.outreachEvent.count({ where: { cycle: { series: { clientId: other } } } })).toBe(0);
  expect(await prisma.job.count({ where: { customer: { clientId: clients } } })).toBe(0);
});
