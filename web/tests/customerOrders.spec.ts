import { test, expect, type Locator, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { customerHref } from "../lib/customerSections";
import { placementPreview, placementPreviewRequest, placementSaved, placementSaveRequest, type PlacementPreview, type PlacementPreviewRequest, type PlacementSaveRequest } from "../lib/contracts";
import { shortDate } from "../lib/customerWorkOrdersCore";
import { addCalendarDays, mondayOfWeek, todayInTz } from "../lib/date";
import { initialAvailability } from "../lib/technicianAvailability";
import { zoneOffsetMs } from "../lib/zonedTime";
import { gap, totals } from "./placementAnswers";
import { dayText } from "../app/work-orders/schedule/offerText";
import { dragOver, dragTo, settledBox } from "./scheduleGrid";

// Adding a delivery or a work order from a customer's page. Only the scheduler is answered by the test, for the places a
// work order could go, the drive times and the booking: taking the work order in, its ticket's balance, the deliveries
// and the day calendar are the portal's own.

const prisma = createPrismaClient();

const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const SOURCE = "browser-test-orders";
const ZONE = "America/Chicago";
const today = todayInTz(ZONE);
const inDays = (count: number) => addCalendarDays(today, count);
// The visits and places are in next week, so they fall in the same week of the search whatever day the tests run on.
const nextWeekDay = (index: number) => addCalendarDays(mondayOfWeek(today), 7 + index);
const NEXT_MONDAY = nextWeekDay(0), TUESDAY = nextWeekDay(1), WEDNESDAY = nextWeekDay(2), THURSDAY = nextWeekDay(3);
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

/** The branch's schedule: its metro, its one technician, and the visit they have on Tuesday at 1 PM. */
let made: { metro: string; technician: string; visit: string } | null = null;
const schedule = () => { if (made === null) throw new Error("The branch's schedule was not made"); return made; };

type Days = PlacementPreview["answer"]["technicianDays"];
const startAt = (date: string, hour: number, minute = 0) => ({ plannedStart: new Date(at(date, hour).getTime() + minute * 60_000).toISOString(),
  window: { start: at(date, hour).toISOString(), end: at(date, hour + 2).toISOString() }, timed: totals(60, 15_000) });
const NO_START = "No start here keeps every customer's arrival window, the shift and the paid limit, and arrives before the late-arrival buffer.";
const openDay = (serviceDate: string, gaps: ReturnType<typeof gap>[]): Days[number] => ({ technicianId: schedule().technician, serviceDate, holdsAsGiven: true, qualified: true, asGiven: totals(32, 9_000), gaps });
/** Before and after Tuesday's visit (the best), Wednesday morning, and a Thursday where no start holds. */
const nextWeek = (): Days => [openDay(TUESDAY, [gap(undefined, schedule().visit, 20, [startAt(TUESDAY, 9)]), gap(schedule().visit, undefined, 6, [startAt(TUESDAY, 14, 30)])]),
  openDay(WEDNESDAY, [gap(undefined, undefined, 30, [startAt(WEDNESDAY, 10)], false)]), openDay(THURSDAY, [gap(undefined, undefined, 30, [], false)])];

/**
 * Answers for the scheduler: each week's places out of `days`, the drive and lunch of each day, and the booking. What
 * was asked is checked against the portal's own contracts. `days` and the refusals can be changed as a test goes on.
 */
async function mockSchedule(page: Page, days: Days = nextWeek()) {
  const mock: { days: Days; searchError: string | null; saveError: string | null; asked: PlacementPreviewRequest[]; saves: PlacementSaveRequest[] } = { days, searchError: null, saveError: null, asked: [], saves: [] };
  await page.route(url => url.pathname === "/api/schedule/placement", route => {
    const body = placementPreviewRequest.parse(route.request().postDataJSON());
    mock.asked.push(body);
    if (mock.searchError !== null) return route.fulfill({ status: 502, json: { error: mock.searchError } });
    return route.fulfill({ json: placementPreview.parse({ original: null, job: { id: body.jobId, durationMinutes: 60 }, answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: mock.days.filter(day => mondayOfWeek(day.serviceDate) === body.monday) } }) });
  });
  await page.route(url => url.pathname === "/api/schedule/placement/save", route => {
    const body = placementSaveRequest.parse(route.request().postDataJSON());
    mock.saves.push(body);
    if (mock.saveError !== null) return route.fulfill({ status: 409, json: { error: mock.saveError } });
    return route.fulfill({ json: placementSaved.parse({ saved: true, appointmentId: body.jobId, kind: "NEW", undoId: "undo-1" }) });
  });
  const drive = (minutes: number) => ({ seconds: minutes * 50, meters: minutes * 900, minutes });
  await page.route(url => url.pathname === "/api/schedule/drive", route => {
    const date = new URL(route.request().url()).searchParams.get("date");
    if (date === null) throw new Error("Drive times were asked for no day");
    return route.fulfill({ json: { serviceDate: date, lunchOrder: "LUNCH_THEN_DRIVE", skipped: [], technicians: [{ technicianId: schedule().technician, departure: "DEPOT", returnTo: "DEPOT", unheld: null,
      segments: date === TUESDAY ? [{ appointmentIds: [schedule().visit], legs: [drive(17), drive(15)] }] : [], lunch: { start: at(date, 11).toISOString(), end: at(date, 12).toISOString(), order: "LUNCH_THEN_DRIVE" } }] } });
  });
  return mock;
}

/** The weeks searched for places. A day opened later is asked for once more, without the rest of its week, to time its visits. */
const weeksSearched = ({ asked }: { asked: PlacementPreviewRequest[] }) => asked.filter(body => body.withRestOfWeek).map(body => body.monday);

/** One of the window's three steps, by its heading. */
const stepOf = (dialog: Locator, name: string) => dialog.locator("[data-step]").filter({ has: dialog.page().getByRole("heading", { name }) });

/** What a test reads and presses in the window: the calendar, the technician's column, the visit in it, the places, the times and the buttons. */
function parts(dialog: Locator) {
  const day = dialog.locator("[data-day]"), column = day.locator("[data-drop-technician]");
  return { day, column, visit: column.locator(`[data-appointment-id="${schedule().visit}"]`), places: day.locator("[data-place-window]"),
    /** A place by the start it says. */
    place: (time: string) => day.locator("[data-place-window]").filter({ hasText: time }), picked: day.locator("[data-placement-ghost]"),
    /** The work order to drag, over the times, and what is drawn and said when it is dropped where it cannot be. */
    card: dialog.locator("[data-placing-card]"), refused: day.locator("[data-refused-drop]"), said: day.locator("[data-went-back]"),
    /** The list of times in the third step, and one of them by the start it says. */
    times: dialog.getByRole("radio"), time: (start: string) => dialog.getByRole("radio", { name: start }), days: dialog.locator("[data-times-day]"),
    choose: dialog.getByRole("button", { name: "Choose a Time" }), book: dialog.getByRole("button", { name: "Book Appointment" }) };
}
/** Opens the window, chooses the reason code and finds times, which opens the best place's day. */
async function findTimes(page: Page, on = TUESDAY) {
  await open(page, MAIN, "work-orders");
  const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
  await chooseCode(dialog);
  await dialog.getByRole("button", { name: "Find Times" }).click();
  await expect(dialog.locator("[data-day]")).toHaveAttribute("data-day", on);
  return { dialog, ...parts(dialog) };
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
  // One visit in the third account's name, on the day with the best place.
  const person = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: await accountId(UNPLACED), firstName: "Una", lastName: "Placed", phone: "4025550177", email: "orders@example.invalid",
    addresses: { create: { line1: "5 Order St", city: "Omaha", state: "NE", postalCode: "68102" } } }, include: { addresses: true } });
  const visited = await prisma.job.create({ data: { customerId: person.id, addressId: person.addresses[0]?.id ?? "", serviceId: service.id, durationMin: 60, status: "SCHEDULED",
    appointment: { create: { technicianId: technician.id, serviceDate: midnight(TUESDAY), windowStart: at(TUESDAY, 13), windowEnd: at(TUESDAY, 15), plannedStart: at(TUESDAY, 13), plannedEnd: at(TUESDAY, 14), sequence: 0 } } }, include: { appointment: true } });
  if (visited.appointment === null) throw new Error("The visit was not made");
  made = { metro: metro.id, technician: technician.id, visit: visited.appointment.id };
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
  test("a work order is booked at one of the times found for it, and its ticket shows the balance", async ({ page }) => {
    const mock = await mockSchedule(page);
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    const { day, column, visit, places, place, picked, card, times, time, days, choose, book } = parts(dialog);
    // Three steps: the customer's is done from the account, and the work order's is the one to fill in.
    const [customer, order, appointment] = [stepOf(dialog, "Customer"), stepOf(dialog, "Work Order"), stepOf(dialog, "Appointment Times")];
    const steps = async (...states: string[]) => { for (const [index, item] of [customer, order, appointment].entries()) await expect(item).toHaveAttribute("data-step", states[index] ?? ""); };
    await steps("done", "now", "later");
    await expect(appointment.getByRole("status")).toHaveText("No Times Yet");
    await expect(dialog.getByLabel(/Time Allotted/)).toHaveCount(0);
    // The account's contact is said, and only typed in when it is asked to be changed.
    for (const text of ["Olive Orders", "(402) 555-0177", "orders@example.invalid"]) await expect(customer).toContainText(text);
    await customer.getByRole("button", { name: "Edit Customer" }).click();
    await expect(dialog.getByLabel("First Name")).toBeFocused();
    for (const [label, value] of [["First Name", "Olive"], ["Last Name", "Orders"], ["Phone", "(402) 555-0177"], ["Email", "orders@example.invalid"]] as const) await expect(dialog.getByLabel(label, { exact: true })).toHaveValue(value);
    await dialog.getByLabel("First Name").fill("");
    await expect(customer.getByRole("button", { name: "Done Editing Customer" })).toHaveCount(0);
    await steps("now", "later", "later");
    await dialog.getByLabel("First Name").fill("Olivia");
    await customer.getByRole("button", { name: "Done Editing Customer" }).click();
    await expect(customer).toContainText("Olivia Orders");
    await steps("done", "now", "later");
    // No visit is booked for today, so the calendar opens on tomorrow and goes back no further.
    await expect(day).toHaveAttribute("data-day", inDays(1));
    await expect(day.getByRole("button", { name: "Previous day" })).toBeDisabled();
    await expect(day.getByRole("button", { name: "Today", exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Choose a reason code.");
    // The list of reason codes scrolls without drawing a scroll bar.
    await dialog.getByRole("combobox").first().click();
    await expect(dialog.getByRole("listbox")).toHaveCSS("scrollbar-width", "none");
    await chooseCode(dialog);
    await dialog.getByLabel("Customer Request").fill("Softener is loud");
    await dialog.getByLabel("Show Balance on the Ticket").check();
    await dialog.getByRole("button", { name: "Find Times" }).click();

    // Nothing fits this week, so next week is looked in, and the best place's day opens as the Schedule draws it.
    await expect(day).toHaveAttribute("data-day", TUESDAY);
    expect(weeksSearched(mock)).toEqual([mondayOfWeek(inDays(1)), NEXT_MONDAY].filter((week, index, all) => all.indexOf(week) === index));
    await expect(visit).toContainText("1:00 - 2:00 PM");
    await expect(column.locator("[data-lunch-technician]")).toContainText("Lunch");
    await expect(column.locator("[data-drive]")).toHaveCount(2);
    await expect(column).toContainText("17 min");
    await expect(column).toContainText("15 min");
    // Each place says what the customer is told and the drive it adds, the best like the others.
    await expect(places).toHaveCount(2);
    await expect(place("2:30 PM")).toHaveText("2:30 PM Best Arrival 2 to 4 PM +6 min drive");
    await expect(place("9:00 AM")).toHaveText("9:00 AM Arrival 9 to 11 AM +20 min drive");
    await expect(dialog).not.toContainText("vs best");
    // The same times are listed beside the date they fall on, the best first, and every date is colored alike.
    await steps("done", "done", "now");
    const tiles = days.getByRole("button");
    await expect(tiles).toHaveCount(2);
    expect(await tiles.evaluateAll(all => all.map(tile => tile.getAttribute("aria-label")))).toEqual([TUESDAY, WEDNESDAY].map(date => `Show ${dayText(date)}`));
    expect(await tiles.evaluateAll(all => new Set(all.map(tile => { const style = getComputedStyle(tile); return `${style.backgroundColor} ${style.color}`; })).size)).toBe(1);
    await expect(days.first().locator("label")).toHaveText([`Arrival 2 to 4 PM Best 2:30 PM with ${TECHNICIAN}, +6 min drive`, `Arrival 9 to 11 AM 9:00 AM with ${TECHNICIAN}, +20 min drive`]);
    await expect(days.nth(1).locator("label")).toHaveText([`Arrival 10 AM to 12 PM 10:00 AM with ${TECHNICIAN}, +30 min drive`]);

    // Nothing is picked for the user. A pick is drawn as the visit it will be, with its drive and its own start and end.
    await expect(picked).toHaveCount(0);
    await expect(dialog.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(choose).toBeDisabled();
    // The work order to drag stands right over the times.
    await expect(card).toContainText("60 min");
    const [over, first] = await Promise.all([card, days.first()].map(item => settledBox(page, item)));
    if (over === undefined || first === undefined) throw new Error("The times are not drawn");
    expect(first.y - (over.y + over.height)).toBeGreaterThan(0);
    expect(first.y - (over.y + over.height)).toBeLessThan(24);
    // A date is looked at without picking a time on it.
    await tiles.nth(1).click();
    await expect(day).toHaveAttribute("data-day", WEDNESDAY);
    await expect(choose).toBeDisabled();
    await tiles.first().click();
    await expect(day).toHaveAttribute("data-day", TUESDAY);
    await time("2:30 PM").check();
    await expect(picked).toHaveAttribute("data-placement-ghost", "NEW");
    await expect(picked).toContainText("2:30 - 3:30 PM");
    await expect(picked).toContainText("Olivia Orders");
    await expect(picked.locator("[data-drive]")).toHaveText(["6 min", "8 min"]);
    await expect(card).toContainText(`On the calendar, 2:30 PM with ${TECHNICIAN}`);
    // A place clicked on the calendar is the one chosen in the list.
    await place("9:00 AM").click();
    await expect(time("9:00 AM")).toBeChecked();
    await expect(time("2:30 PM")).not.toBeChecked();
    // Another day is only looked at until a time on it is chosen, which opens it.
    await time("10:00 AM").check();
    await expect(day).toHaveAttribute("data-day", WEDNESDAY);
    await expect(picked).toContainText("10:00 - 11:00 AM");
    await expect(times).toHaveCount(3);
    expect(mock.saves).toEqual([]);
    await book.click();
    await expect(page.getByText(new RegExp(`^The work order is booked for Wed, .*10:00 AM to 12:00 PM, with ${TECHNICIAN}\\.$`))).toBeVisible();
    await expect(dialog).toHaveCount(0);

    const [job, ...more] = await jobsOf(MAIN);
    expect(more).toEqual([]);
    expect(job).toMatchObject({ customerRequest: "Softener is loud", showBalance: true, callFirst: false });
    expect(mock.saves).toEqual([{ metroId: schedule().metro, jobId: job?.id, spot: { technicianId: schedule().technician, serviceDate: WEDNESDAY }, plannedStart: at(WEDNESDAY, 10).toISOString(), acknowledged: false, sameDayAcknowledged: false }]);
    expect(new Set(mock.asked.map(body => body.jobId))).toEqual(new Set([job?.id]));
    // The balance was never imported, so the ticket says so rather than showing zero.
    await open(page, MAIN, "work-orders");
    await page.getByRole("link", { name: String(job?.orderNumber) }).click();
    const balance = page.locator("dl > div, tr").filter({ hasText: "Current Outstanding Balance" });
    await expect(balance).toBeVisible();
    await expect(balance).toContainText("Not given");
    // An import gives the balance, and the open ticket follows it. Then the balance is taken off again.
    await prisma.accountBalance.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: await accountId(MAIN), source: SOURCE, period: "CURRENT_BALANCE", amount: "82.15" } });
    await expect(balance).toContainText("$82.15", PUSHED);
    // A save that fails says so by the button and stays there, never in the note that says something was saved.
    const saving = (url: URL) => url.pathname.endsWith(`/work-orders/${job?.id}`), failure = page.getByRole("main").getByRole("alert");
    await page.route(saving, route => route.fulfill({ status: 503, json: { error: "The ticket could not be saved." } }));
    await page.getByRole("button", { name: "Hide Balance on Ticket" }).click();
    await expect(failure).toHaveText("The ticket could not be saved.");
    await expect(page.getByRole("button", { name: "Close the note" })).toHaveCount(0);
    await expect(balance).toContainText("$82.15");
    await page.unroute(saving);
    await page.getByRole("button", { name: "Hide Balance on Ticket" }).click();
    await expect(failure).toHaveCount(0);
    await expect(page.getByText("The ticket no longer shows the balance.")).toBeVisible();
    await expect(balance).toHaveCount(0);
    await page.getByRole("button", { name: "Show Balance on Ticket" }).click();
    await expect(balance).toContainText("$82.15");
  });

  test("the work order is dragged onto the calendar, and again, until it is booked", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // After the visit a later start keeps the same arrival window, so it is not offered as a time of its own.
    const later = { ...startAt(TUESDAY, 14, 30), plannedStart: startAt(TUESDAY, 15, 15).plannedStart }, days = nextWeek();
    const mock = await mockSchedule(page, [openDay(TUESDAY, [gap(undefined, schedule().visit, 20, [startAt(TUESDAY, 9)]), gap(schedule().visit, undefined, 6, [startAt(TUESDAY, 14, 30), later])]), ...days.slice(1)]);
    const { dialog, day, column, visit, picked, card, refused, said, times, time, choose, book } = await findTimes(page);
    // Dropped where no start holds before it has a place, it goes back to where it was picked up, and says why.
    await day.getByRole("button", { name: "Next day" }).click();
    await day.getByRole("button", { name: "Next day" }).click();
    await expect(day).toHaveAttribute("data-day", THURSDAY);
    await dragTo(page, card, column, 10 * 60);
    await expect(refused).toHaveText("Can't Go Here");
    await expect(said).toHaveText(`${NO_START} The visit is back where you picked it up.`);
    await expect(picked).toHaveCount(0);
    await expect(choose).toBeDisabled();
    await expect(card).toContainText("60 min");
    await day.getByRole("button", { name: "Previous day" }).click();
    await day.getByRole("button", { name: "Previous day" }).click();
    await dragTo(page, card, column, 14 * 60 + 40);
    await expect(time("2:30 PM")).toBeChecked();
    // Picked up from where it was dropped.
    await dragTo(page, picked, column, 9 * 60 + 20);
    await expect(time("9:00 AM")).toBeChecked();
    await expect(picked).toHaveCount(1);
    // Escape lets go of it: the window stays open, and the place picked before stays picked.
    await dragOver(page, picked, column, 14 * 60 + 40);
    await expect(day.locator("[data-hover-ghost]")).toContainText("+6 min drive");
    await page.keyboard.press("Escape");
    await expect(day.locator("[data-hover-ghost]")).toHaveCount(0);
    await page.mouse.up();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(time("9:00 AM")).toBeChecked();
    // Another customer's visit is only looked at: it is no button, and a drag from it moves nothing.
    expect(await visit.evaluate(element => element.tagName)).toBe("DIV");
    await dragTo(page, visit, column, 16 * 60);
    await expect(visit).toContainText("1:00 - 2:00 PM");
    await expect(time("9:00 AM")).toBeChecked();
    // With a place, it goes back to that place, here on another day than the one on screen, and can still be booked.
    await day.getByRole("button", { name: "Next day" }).click();
    await day.getByRole("button", { name: "Next day" }).click();
    await expect(day).toHaveAttribute("data-day", THURSDAY);
    await expect(card).toContainText(`On the calendar, ${dayText(TUESDAY)} at 9:00 AM with ${TECHNICIAN}`);
    await dragTo(page, card, column, 10 * 60);
    await expect(refused).toBeVisible();
    await expect(said).toHaveText(`${NO_START} The visit is back on ${dayText(TUESDAY)} at 9:00 AM with ${TECHNICIAN}.`);
    await expect(time("9:00 AM")).toBeChecked();
    await expect(book).toBeEnabled();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    // Another pick ends what is said about the last drop.
    await time("9:00 AM").focus();
    await page.keyboard.press("ArrowUp");
    await expect(time("2:30 PM")).toBeChecked();
    await expect(said).toHaveText("");
    await expect(day).toHaveAttribute("data-day", TUESDAY);
    await expect(refused).toHaveCount(0);
    // A start of its own, found by dragging, is one more time of its day.
    await expect(times).toHaveCount(3);
    await dragTo(page, card, column, 15 * 60 + 30);
    await expect(time("3:15 PM")).toBeChecked();
    await expect(times).toHaveCount(4);
    await time("9:00 AM").check();
    await expect(times).toHaveCount(3);
    // On the day it is on, the place it goes back to is drawn again, not only listed.
    mock.days = [{ ...openDay(TUESDAY, [gap(undefined, schedule().visit, 20, [startAt(TUESDAY, 9)]), gap(schedule().visit, undefined, 6, [])]) }, ...days.slice(1)];
    await prisma.appointment.update({ where: { id: schedule().visit }, data: { plannedStart: new Date(at(TUESDAY, 13).getTime() + 5 * 60_000), plannedEnd: new Date(at(TUESDAY, 14).getTime() + 5 * 60_000) } });
    await expect(times).toHaveCount(2, PUSHED);
    await expect(time("9:00 AM")).toBeChecked();
    await dragTo(page, picked, column, 16 * 60);
    await expect(refused).toBeVisible();
    await expect(said).toHaveText(`${NO_START} The visit is back at 9:00 AM with ${TECHNICIAN}.`);
    await expect(picked).toContainText("9:00 - 10:00 AM");
    await prisma.appointment.update({ where: { id: schedule().visit }, data: { plannedStart: at(TUESDAY, 13), plannedEnd: at(TUESDAY, 14) } });
    await expect(visit).toContainText("1:00 - 2:00 PM", PUSHED);
    await expect(time("9:00 AM")).toBeChecked();
    await book.click();
    await expect(page.getByText(/^The work order is booked for Tue, .*9:00 AM to 11:00 AM/)).toBeVisible();
    expect(mock.saves).toEqual([{ metroId: schedule().metro, jobId: (await jobsOf(MAIN)).at(-1)?.id, spot: { technicianId: schedule().technician, serviceDate: TUESDAY, beforeAppointmentId: schedule().visit },
      plannedStart: at(TUESDAY, 9).toISOString(), acknowledged: false, sameDayAcknowledged: false }]);
  });

  test("a time names its technician on every day, also one the day on screen is without", async ({ page }) => {
    // In the branch from Wednesday on, so Tuesday's calendar has no column for them.
    const { depotId } = await prisma.technicianDepotAssignment.findFirstOrThrow({ where: { technicianId: schedule().technician } });
    const late = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Late Tech ${run}`, color: "#0d9488", homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
      availabilityVersions: initialAvailability(480, 1020), depotAssignments: { create: { depotId, effectiveDate: midnight(WEDNESDAY) } } } });
    try {
      const [tuesday, wednesday] = nextWeek();
      if (tuesday === undefined || wednesday === undefined) throw new Error("The week has no days");
      await mockSchedule(page, [tuesday, { ...wednesday, technicianId: late.id }]);
      const { day, time, picked } = await findTimes(page);
      await expect(day.getByText(late.name)).toHaveCount(0);
      await expect(time(`10:00 AM with ${late.name}`)).toBeVisible();
      await time("10:00 AM").check();
      await expect(day.getByText(late.name)).toBeVisible();
      await expect(picked).toContainText("10:00 - 11:00 AM");
    } finally { await prisma.technician.delete({ where: { id: late.id } }); }
  });

  test("no visit is offered or booked for today", async ({ page }) => {
    // Today has the only place this week, which is not offered: the search goes on to next week.
    const mock = await mockSchedule(page, [openDay(today, [gap(undefined, undefined, 5, [startAt(today, 16)], false)]), ...nextWeek()]);
    const { dialog, time, day } = await findTimes(page);
    await expect(time("4:00 PM")).toHaveCount(0);
    await expect(dialog.getByRole("radio")).toHaveCount(3);
    expect(weeksSearched(mock)).toContain(NEXT_MONDAY);
    // Back through the weeks, the calendar stops at tomorrow, and so does its date picker.
    const weeks = dialog.getByRole("navigation", { name: "Weeks" });
    if (mondayOfWeek(inDays(1)) !== NEXT_MONDAY) {
      await weeks.getByRole("button", { name: "Previous Week" }).click();
      await expect(dialog.getByRole("status").filter({ hasText: "Nothing fits" })).toBeVisible();
    }
    await expect(weeks.getByRole("button", { name: "Previous Week" })).toHaveCount(0);
    await day.getByLabel("Go to date").fill(inDays(1));
    await expect(day).toHaveAttribute("data-day", inDays(1));
    await expect(day.getByRole("button", { name: "Previous day" })).toBeDisabled();
    await day.getByLabel("Go to date").fill(today);
    await expect(day).toHaveAttribute("data-day", inDays(1));
    // The portal refuses it too, whatever is sent to it.
    const { id } = (await jobsOf(MAIN)).at(-1) ?? { id: "" };
    await page.unroute(url => url.pathname === "/api/schedule/placement/save");
    const refused = await page.request.post("/api/schedule/placement/save", { data: { metroId: schedule().metro, jobId: id, spot: { technicianId: schedule().technician, serviceDate: today }, plannedStart: at(today, 23).toISOString(), acknowledged: false, sameDayAcknowledged: false } });
    expect(refused.ok()).toBe(false);
  });

  test("the reason codes say how long it takes, and the buffer is planned with it and never shown", async ({ page }) => {
    const second = `CP${run}`, long = `CL${run}`;
    await prisma.serviceCatalog.updateMany({ where: { code: CODE }, data: { bufferPct: 0.15 } });
    await prisma.serviceCatalog.createMany({ data: [{ clientId: DEFAULT_CLIENT_ID, code: second, name: `Orders part ${run}`, estDurationMin: 30, bufferPct: 0 }, { clientId: DEFAULT_CLIENT_ID, code: long, name: `Orders refit ${run}`, estDurationMin: 700, bufferPct: 0 }] });
    const choose = async (dialog: Locator, code: string) => { await dialog.getByRole("combobox", { name: "Second Reason Code" }).fill(code); await dialog.getByRole("option").filter({ hasText: code }).click(); };
    try {
      const mock = await mockSchedule(page);
      const { dialog, card, places } = await findTimes(page);
      await expect(card).toContainText("60 min");
      expect((await jobsOf(MAIN)).at(-1)).toMatchObject({ durationMin: 69, allottedMin: 60, suggestedDurationMin: 69, durationOverridden: false });
      await expect(dialog).not.toContainText(/\b69 min/);
      // Another code is asked for from the step's heading, and is what is chosen next. Its minutes are added.
      await dialog.getByRole("button", { name: "Add Another Reason Code" }).click();
      await expect(dialog.getByRole("combobox", { name: "Second Reason Code" })).toBeFocused();
      await choose(dialog, second);
      await dialog.getByRole("button", { name: "Find Times" }).click();
      await expect(card).toContainText("90 min");
      const job = (await jobsOf(MAIN)).at(-1);
      expect(job).toMatchObject({ durationMin: 99, allottedMin: 90, durationOverridden: false });
      // More than a day can hold says what to do about it, as no time can be typed.
      await choose(dialog, long);
      await expect(places).toHaveCount(0);
      await dialog.getByRole("button", { name: "Find Times" }).click();
      await expect(dialog.getByRole("alert")).toHaveText("These reason codes add up to 760 minutes, more than a day can hold. Remove one.");
      await dialog.getByRole("button", { name: "Remove Second Reason Code" }).click();
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      await dialog.getByLabel("Purchase Order").fill("PO-9");
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("dialog", { name: "Keep this work order?" }).getByRole("button", { name: "Keep in Unassigned" }).click();
      await expect(page.getByText("The work order is waiting in Unassigned.")).toBeVisible();
      expect((await jobsOf(MAIN)).at(-1)).toMatchObject({ id: job?.id, purchaseOrder: "PO-9", durationMin: 69, allottedMin: 60 });
      expect(mock.saves).toEqual([]);
      // Its sheet says the codes' minutes.
      await page.goto(`${customerHref(MAIN, "work-orders")}/${job?.orderNumber}`);
      await expect(page.locator("dl > div, tr").filter({ hasText: "Time Allotted" })).toContainText("60 min");
    } finally {
      await prisma.serviceCatalog.updateMany({ where: { code: CODE }, data: { bufferPct: 0 } });
      await prisma.jobReasonCode.deleteMany({ where: { reasonCode: { code: { in: [second, long] } } } });
      await prisma.serviceCatalog.deleteMany({ where: { code: { in: [second, long] } } });
    }
  });

  test("the work order type is chosen from the ones in use, or typed", async ({ page }) => {
    const own = `Seasonal ${run}`;
    await prisma.job.updateMany({ where: { customer: { account: { accountNumber: MAIN } } }, data: { workOrderType: own } });
    await mockSchedule(page);
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    const type = dialog.getByRole("combobox", { name: "Work Order Type" }), options = dialog.getByRole("listbox", { name: "Work Order Type options" }).getByRole("option");
    await type.click();
    for (const name of [own, "Rental", "Warranty"]) await expect(options.filter({ hasText: name })).toHaveCount(1);
    await options.filter({ hasText: "Rental" }).click();
    await expect(type).toHaveValue("Rental");
    await expect(options).toHaveCount(0);
    // Every type is offered again, so one is changed for another without clearing it first.
    await type.click();
    await options.filter({ hasText: "Warranty" }).click();
    await expect(type).toHaveValue("Warranty");
    // Typing narrows the list. Escape closes only the list, and Enter chooses only what the arrows are on.
    await type.fill("season");
    await expect(options).toHaveText([own]);
    await page.keyboard.press("Escape");
    await expect(options).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(type).toHaveValue("season");
    await page.keyboard.press("Enter");
    await expect(type).toHaveValue("season");
    await type.fill("seasonal");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(type).toHaveValue(own);
    // One of its own is kept as it was typed.
    await type.fill("Goodwill");
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await expect(dialog.locator("[data-placing-card]")).toBeVisible();
    expect((await jobsOf(MAIN)).at(-1)).toMatchObject({ workOrderType: "Goodwill" });
  });

  test("another reason code asks for new places, and leaving asks whether to keep the work order", async ({ page }) => {
    const second = `CP${run}`;
    await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: second, name: `Orders part ${run}`, estDurationMin: 30, bufferPct: 0 } });
    try {
      const mock = await mockSchedule(page);
      const before = (await jobsOf(MAIN)).length;
      await open(page, MAIN);
      const dialog = await openDialog(page, "Add New Work Order", "Add Work Order");
      const { places, place, times, card } = parts(dialog);
      await chooseCode(dialog);
      await dialog.getByRole("button", { name: "Find Times" }).click();
      await place("2:30 PM").click();
      await dialog.getByRole("combobox", { name: "Reason Code", exact: true }).fill(second);
      await dialog.getByRole("option").filter({ hasText: second }).click();
      await expect(dialog.getByText("The work order changed since these times were found. Find times again.")).toBeVisible();
      await expect(stepOf(dialog, "Work Order")).toHaveAttribute("data-step", "now");
      await expect(places).toHaveCount(0);
      await expect(card).toHaveCount(0);
      await expect(times).toHaveCount(0);
      await dialog.getByRole("button", { name: "Find Times" }).click();
      await expect(places).toHaveCount(2);
      const job = (await jobsOf(MAIN)).at(-1);
      expect(job).toMatchObject({ durationMin: 30, status: "PENDING" });
      expect((await jobsOf(MAIN)).length).toBe(before + 1);

      await page.keyboard.press("Escape");
      const asking = page.getByRole("dialog", { name: "Keep this work order?" });
      await asking.getByRole("button", { name: "Go Back" }).click();
      await expect(places).toHaveCount(2);
      await dialog.getByRole("button", { name: "Close" }).click();
      await asking.getByRole("button", { name: "Discard Work Order" }).click();
      await expect(page.getByText("The work order was discarded.")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect((await jobsOf(MAIN)).filter(row => row.id === job?.id && row.status === "PENDING")).toEqual([]);
      expect(mock.saves).toEqual([]);
    } finally {
      await prisma.job.deleteMany({ where: { service: { code: second } } });
      await prisma.serviceCatalog.deleteMany({ where: { code: second } });
    }
  });

  test("the X closes the window as Escape does, asking first once something is typed", async ({ page }) => {
    await mockSchedule(page);
    const before = (await jobsOf(MAIN)).length;
    await open(page, MAIN);
    const quit = page.getByRole("dialog", { name: "Are you sure you want to quit adding this work order?" });
    const ways = (dialog: Locator) => [() => dialog.getByRole("button", { name: "Close" }).click(), () => page.keyboard.press("Escape")];
    for (const way of [0, 1]) {
      const dialog = await openDialog(page, "Add New Work Order", "Add Work Order"), x = dialog.getByRole("button", { name: "Close" });
      // It is never where the window opens, as Enter pressed twice would close it again.
      await expect(x).not.toBeFocused();
      await ways(dialog)[way]?.();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    const dialog = await openDialog(page, "Add New Work Order", "Add Work Order"), x = dialog.getByRole("button", { name: "Close" });
    await dialog.getByLabel("Purchase Order").fill("PO-7");
    for (const leave of ways(dialog)) {
      await leave();
      await quit.getByRole("button", { name: "Continue Adding Work Order" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await expect(dialog.getByLabel("Purchase Order")).toHaveValue("PO-7");
    }
    // There is no Cancel, and the one button is as wide as the steps above it.
    await expect(dialog.getByRole("button", { name: "Cancel" })).toHaveCount(0);
    const widthOf = async (item: Locator) => { const box = await item.boundingBox(); if (box === null) throw new Error("Not on screen"); return { left: Math.round(box.x), right: Math.round(box.x + box.width), top: Math.round(box.y) }; };
    const steps = await widthOf(stepOf(dialog, "Work Order")), next = await widthOf(dialog.getByRole("button", { name: "Find Times" }));
    expect([next.left, next.right]).toEqual([steps.left, steps.right]);
    // Where the window scrolls, the X stays in sight.
    await page.setViewportSize({ width: 800, height: 700 });
    const top = (await widthOf(x)).top;
    await dialog.evaluate(element => element.scrollTo(0, element.scrollHeight));
    expect(await dialog.evaluate(element => element.scrollTop)).toBeGreaterThan(100);
    expect((await widthOf(x)).top).toBe(top);
    await x.click();
    await quit.getByRole("button", { name: "Quit" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await jobsOf(MAIN)).length).toBe(before);
  });

  test("kept, it waits in Unassigned", async ({ page }) => {
    await mockSchedule(page);
    const { dialog } = await findTimes(page);
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.getByRole("dialog", { name: "Keep this work order?" }).getByRole("button", { name: "Keep in Unassigned" }).click();
    await expect(page.getByText("The work order is waiting in Unassigned.")).toBeVisible();
    const kept = (await jobsOf(MAIN)).at(-1);
    expect(kept?.status).toBe("PENDING");
    await expect(page.locator(`[data-order="${kept?.orderNumber}"]`)).toBeVisible(PUSHED);
  });

  test("a customer without a location can only go to follow-up", async ({ page }) => {
    await open(page, UNPLACED, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    await expect(dialog.getByText("WaterFlex has no location for this account, so it can only be sent to follow-up.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Find Times" })).toHaveCount(0);
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Request Follow-Up" }).click();
    await expect(page.getByText("The work order was sent to follow-up.")).toBeVisible();
    expect((await jobsOf(UNPLACED)).length).toBe(2);
  });

  test("a dealership with no branch has no schedule to show, and says so", async ({ request }) => {
    const day = await request.get(`/api/customers/${OTHERS}/day?date=${today}`, { headers: { Cookie: `wf_client=${other}` } });
    expect([day.status(), await day.json()]).toEqual([409, { error: "This dealership has no branch yet, so it has no schedule." }]);
  });

  test("the calendar and its places follow a visit moved elsewhere while the window is open", async ({ page }) => {
    const mock = await mockSchedule(page);
    const { dialog, day, visit, place, places, time, choose } = await findTimes(page);
    await expect(visit).toContainText("1:00 - 2:00 PM");
    await place("2:30 PM").click();
    await expect(time("2:30 PM")).toBeChecked();
    const asked = mock.asked.length;
    mock.days = [openDay(TUESDAY, [gap(undefined, schedule().visit, 20, [startAt(TUESDAY, 9)])])];
    const move = (hour: number) => prisma.appointment.update({ where: { id: schedule().visit }, data: { plannedStart: at(TUESDAY, hour), plannedEnd: at(TUESDAY, hour + 1) } });
    await move(14);
    await expect(visit).toContainText("2:00 - 3:00 PM", PUSHED);
    // The place it now stands on is gone, which is said, and nothing else is picked instead.
    const gone = dialog.getByRole("status").filter({ hasText: "that place is gone" });
    await expect(gone).toHaveText("The schedule changed and that place is gone. Pick again.", PUSHED);
    await expect(places).toHaveCount(1);
    await expect(time("2:30 PM")).toHaveCount(0);
    await expect(choose).toBeDisabled();
    await expect(day).toHaveAttribute("data-day", TUESDAY);
    expect(mock.asked.length).toBeGreaterThan(asked);
    // The places are asked for once more, with one to add. It is still said that the picked one is gone, until another is picked.
    mock.days = [openDay(TUESDAY, [gap(undefined, schedule().visit, 20, [startAt(TUESDAY, 9), startAt(TUESDAY, 10)])])];
    await move(13);
    await expect(visit).toContainText("1:00 - 2:00 PM", PUSHED);
    await expect(places).toHaveCount(2, PUSHED);
    await expect(gone).toBeVisible();
    await place("9:00 AM").click();
    await expect(time("9:00 AM")).toBeChecked();
    await expect(gone).toHaveCount(0);
  });

  test("the day's arrows stay where they are from one day to the next", async ({ page }) => {
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    const day = dialog.locator("[data-day]"), title = day.locator("[data-schedule-date]");
    const buttons = ["Previous day", "Next day"].map(name => day.getByRole("button", { name, exact: true }));
    const places = async () => (await Promise.all([title, ...buttons].map(item => item.boundingBox()))).map(box => { if (box === null) throw new Error("The day's controls are not drawn"); return [box.x, box.y, box.width]; });
    await expect(title).toHaveAttribute("data-schedule-date", inDays(1));
    const first = await places();
    // Two weeks hold every weekday's name, so the longest one too.
    for (let count = 2; count <= 15; count += 1) {
      await day.getByRole("button", { name: "Next day" }).click();
      await expect(title).toHaveAttribute("data-schedule-date", inDays(count));
      // No heading runs past the width kept for it.
      expect(await title.evaluate(element => element.scrollWidth <= element.clientWidth), inDays(count)).toBe(true);
      expect(await places(), inDays(count)).toEqual(first);
    }
    await day.getByLabel("Go to date").fill(inDays(1));
    await expect(day).toHaveAttribute("data-day", inDays(1));
  });

  test("a time is chosen and booked from the keyboard", async ({ page }) => {
    const mock = await mockSchedule(page);
    const { dialog, times, time, book, day } = await findTimes(page);
    await expect(times).toHaveCount(3);
    const tabTo = async (target: Locator) => {
      for (let count = 0; count < 20 && !await target.evaluate(element => element === document.activeElement); count += 1) await page.keyboard.press("Tab");
      await expect(target).toBeFocused();
    };
    await dialog.getByLabel("Customer Request").focus();
    await tabTo(time("2:30 PM"));
    await page.keyboard.press("Space");
    await expect(time("2:30 PM")).toBeChecked();
    // The arrows go from one time to the next, over the days, and the calendar follows.
    await page.keyboard.press("ArrowDown");
    await expect(time("9:00 AM")).toBeChecked();
    await page.keyboard.press("ArrowDown");
    await expect(time("10:00 AM")).toBeChecked();
    await expect(day).toHaveAttribute("data-day", WEDNESDAY);
    await tabTo(book);
    await page.keyboard.press("Enter");
    await expect(page.getByText(/^The work order is booked for Wed, .*10:00 AM to 12:00 PM/)).toBeVisible();
    expect(mock.saves).toHaveLength(1);
  });

  test("a place taken meanwhile is refused with its reason, and another can be booked", async ({ page }) => {
    const mock = await mockSchedule(page);
    const { dialog, place, book } = await findTimes(page);
    await place("2:30 PM").click();
    mock.saveError = "The schedule changed since this place was found. Pick again.";
    await book.click();
    await expect(dialog.getByRole("alert")).toHaveText(mock.saveError);
    mock.saveError = null;
    await place("9:00 AM").click();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await book.click();
    await expect(page.getByText(/^The work order is booked for .*9:00 AM to 11:00 AM/)).toBeVisible();
    expect(mock.saves.map(body => body.plannedStart)).toEqual([at(TUESDAY, 14).getTime() + 30 * 60_000, at(TUESDAY, 9).getTime()].map(time => new Date(time).toISOString()));
  });

  test("a search that finds nothing, or fails, says so", async ({ page }) => {
    const mock = await mockSchedule(page, []);
    mock.searchError = "The scheduler is not answering. Try again.";
    await open(page, MAIN, "work-orders");
    const dialog = await openDialog(page, "Add Work Order", "Add Work Order");
    const { day, places } = parts(dialog);
    await chooseCode(dialog);
    await dialog.getByRole("button", { name: "Find Times" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(mock.searchError);
    mock.searchError = null; mock.asked = [];
    await dialog.getByRole("button", { name: "Find Times" }).click();
    // This week and the next are looked in, and no further.
    await expect(day).toHaveAttribute("data-day", NEXT_MONDAY);
    await expect(dialog.getByRole("status").filter({ hasText: "Nothing fits" })).toHaveText("Nothing fits this week without breaking an arrival window, a shift or the paid limit. Try another week.");
    await expect(places).toHaveCount(0);
    expect(weeksSearched(mock).at(-1)).toBe(NEXT_MONDAY);
    expect(new Set(weeksSearched(mock)).size).toBeLessThanOrEqual(2);
    // Another week is a press away, and its best time opens.
    mock.days = [openDay(addCalendarDays(NEXT_MONDAY, 9), [gap(undefined, undefined, 12, [startAt(addCalendarDays(NEXT_MONDAY, 9), 11)], false)])];
    await dialog.getByRole("button", { name: "Next Week" }).click();
    await expect(day).toHaveAttribute("data-day", addCalendarDays(NEXT_MONDAY, 9));
    await expect(dialog.getByRole("radio", { name: "11:00 AM" })).toBeVisible();
    await dialog.getByRole("button", { name: "Previous Week" }).click();
    await expect(dialog.getByRole("status").filter({ hasText: "Nothing fits" })).toBeVisible();
  });

  test("the calendar runs to the window's foot, and the times and buttons stay in sight beside it", async ({ page }) => {
    await mockSchedule(page);
    const { dialog, day, time, choose } = await findTimes(page);
    for (const [width, height] of [[1440, 900], [1280, 720]] as const) {
      await page.setViewportSize({ width, height });
      const contact = stepOf(dialog, "Customer");
      const [outer, calendar, button] = await Promise.all([dialog, day, choose].map(item => settledBox(page, item)));
      if (outer === undefined || calendar === undefined || button === undefined) throw new Error("A box is missing");
      expect(outer.height, `${width}`).toBe(height - 32);
      expect(calendar.y - outer.y, `${width}`).toBeLessThan(50);
      expect(Math.abs(outer.y + outer.height - (calendar.y + calendar.height)), `${width}`).toBeLessThan(2);
      expect(button.x + button.width, `${width}`).toBeLessThanOrEqual(calendar.x);
      expect(outer.y + outer.height - (button.y + button.height), `${width}`).toBeLessThan(20);
      // On a short screen the form scrolls under the buttons, never the window.
      expect(await dialog.evaluate(element => element.scrollHeight <= element.clientHeight), `${width}`).toBe(true);
      await time("2:30 PM").scrollIntoViewIfNeeded();
      await expect(time("2:30 PM")).toBeInViewport();
      await contact.scrollIntoViewIfNeeded();
      await expect(choose).toBeInViewport();
    }
  });

  test("a picked visit has its column's width over the drives beside it, and shares it with a visit at the same time", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Right after the visit, inside its drive home, and then on top of the visit itself.
    const on = (hour: number, minute = 0) => openDay(TUESDAY, [gap(schedule().visit, undefined, 6, [startAt(TUESDAY, hour, minute)])]);
    await mockSchedule(page, [on(14, 10)]);
    const { time, picked, column } = await findTimes(page);
    await time("2:10 PM").check();
    const width = async () => { const [ghost, cell] = await Promise.all([picked, column].map(item => settledBox(page, item))); if (ghost === undefined || cell === undefined) throw new Error("A box is missing"); return ghost.width / cell.width; };
    expect(await width()).toBeGreaterThan(0.9);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Keep this work order?" }).getByRole("button", { name: "Discard Work Order" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.unrouteAll();
    await mockSchedule(page, [on(13, 30)]);
    const second = await findTimes(page);
    await second.time("1:30 PM").check();
    await expect(picked).toBeVisible();
    expect(await width()).toBeLessThan(0.6);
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
