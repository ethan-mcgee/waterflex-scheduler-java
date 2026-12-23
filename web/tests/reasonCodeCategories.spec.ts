import { test, expect, type Locator, type Page } from "./portalTest";
import { serviceColor, type CategoryColor } from "../lib/categoryColors";
import { CLIENT_COOKIE } from "../lib/clients";
import { customerHref } from "../lib/customerSections";
import { addCalendarDays, todayInTz } from "../lib/date";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability } from "../lib/technicianAvailability";
import { zoneOffsetMs } from "../lib/zonedTime";

// Reason code categories: one color for a code on every page, and who is qualified for it. Each test's client is its
// own, so its catalog holds only what is made here.

const prisma = createPrismaClient();
const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const ZONE = "America/Chicago";
const today = todayInTz(ZONE);
const midnight = (date: string) => new Date(`${date}T00:00:00.000Z`);
/** An hour of a day on the branch's clock. */
const at = (date: string, hour: number) => { const wall = Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`); return new Date(wall - zoneOffsetMs(wall, ZONE)); };
const rgb = (hex: string) => `rgb(${[1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16)).join(", ")})`;
/** Each color has a text shade of its own, so what a card or tag is written in says which category it is drawn as. */
const drawnIn = (color: CategoryColor | null) => rgb(serviceColor(color === null ? null : { color }).text);

interface Catalog { categories: Record<string, CategoryColor>; codes: ReadonlyArray<{ code: string; name: string; category: string | null }> }
interface Made { clientId: string; metroId: string; codes: Map<string, string>; categories: Map<string, string>; technicians: string[]; customerId: string; addressId: string; accountId: string }
const clients: string[] = [];
const required = <T,>(value: T | undefined, what: string): T => { if (value === undefined) throw new Error(`No ${what}`); return value; };

/** A client with this catalog, a branch, two technicians and one customer. Nobody is qualified for anything yet. */
async function dealership(key: string, { categories, codes }: Catalog): Promise<Made> {
  const clientId = `categories-${key}-${run}`;
  clients.push(clientId);
  await prisma.client.create({ data: { id: clientId, name: clientId } });
  const metro = await prisma.metro.create({ data: { name: clientId, timezone: ZONE } });
  const branch = await prisma.dealership.create({ data: { clientId, name: clientId } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: branch.id, name: clientId, lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: midnight("1900-01-01"), departure: "HOME", returnTo: "HOME" } } } });
  const technicians: string[] = [];
  for (const name of ["Cass Category", "Quinn Qualified"]) technicians.push((await prisma.technician.create({ data: { clientId, name, color: "#2563eb", homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
    availabilityVersions: initialAvailability(480, 1020), depotAssignments: { create: { depotId: depot.id, effectiveDate: midnight("1900-01-01") } } } })).id);
  const ids = new Map<string, string>();
  for (const [index, [name, color]] of Object.entries(categories).entries()) ids.set(name, (await prisma.reasonCodeCategory.create({ data: { clientId, name, color, sortOrder: index } })).id);
  const codeIds = new Map<string, string>();
  for (const { code, name, category } of codes) codeIds.set(code, (await prisma.serviceCatalog.create({ data: { clientId, code, name, estDurationMin: 60, categoryId: category === null ? null : required(ids.get(category), category) } })).id);
  const account = await prisma.account.create({ data: { clientId, accountNumber: "C-1", name: "Cora Colors", phone: "4025550177", email: "colors@example.invalid", line1: "5 Color St", city: "Omaha", state: "NE", postalCode: "68102",
    lat: 41.25, lng: -95.94, source: "browser-test-categories", importedAt: new Date() } });
  const customer = await prisma.customer.create({ data: { clientId, accountId: account.id, firstName: "Cora", lastName: "Colors", phone: "4025550177", email: "colors@example.invalid",
    addresses: { create: { line1: "5 Color St", city: "Omaha", state: "NE", postalCode: "68102" } } }, include: { addresses: true } });
  return { clientId, metroId: metro.id, codes: codeIds, categories: ids, technicians, customerId: customer.id, addressId: required(customer.addresses[0]?.id, "address"), accountId: account.id };
}

async function visit(made: Made, code: string, date: string, hour: number, status: "SCHEDULED" | "COMPLETED" = "SCHEDULED", technician = 0) {
  return prisma.job.create({ data: { customerId: made.customerId, addressId: made.addressId, serviceId: required(made.codes.get(code), code), durationMin: 60, status, workOrderType: "Service",
    appointment: { create: { technicianId: required(made.technicians[technician], "technician"), serviceDate: midnight(date), windowStart: at(date, hour), windowEnd: at(date, hour + 2), plannedStart: at(date, hour), plannedEnd: at(date, hour + 1), sequence: hour } } },
    include: { appointment: true } });
}
const qualify = (made: Made, technician: number, codes: readonly string[]) => prisma.technicianQualification.createMany({ data: codes.map(code => ({ technicianId: required(made.technicians[technician], "technician"), serviceId: required(made.codes.get(code), code) })) });
/** The codes each technician is qualified for, in the technicians' order. */
async function held(made: Made): Promise<string[][]> {
  const rows = await prisma.technicianQualification.findMany({ where: { technicianId: { in: made.technicians } }, include: { service: { select: { code: true } } } });
  return made.technicians.map(id => rows.filter(row => row.technicianId === id).map(row => row.service.code).sort());
}
const codeIn = async (made: Made, code: string) => (await prisma.serviceCatalog.findUniqueOrThrow({ where: { clientId_code: { clientId: made.clientId, code } }, select: { category: { select: { name: true } } } })).category?.name ?? null;

async function as(page: Page, made: Made, baseURL: string | undefined) {
  await page.context().addCookies([{ name: CLIENT_COOKIE, value: made.clientId, url: required(baseURL, "base URL") }]);
}
const settings = "/settings/reason-codes";
const group = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const press = (inside: Page | Locator, name: string) => inside.getByRole("button", { name, exact: true }).click();

test.afterAll(async () => {
  const owned = { clientId: { in: clients } };
  await prisma.appointment.deleteMany({ where: { job: { customer: owned } } });
  await prisma.job.deleteMany({ where: { customer: owned } });
  await prisma.address.deleteMany({ where: { customer: owned } });
  await prisma.customer.deleteMany({ where: owned });
  await prisma.recurringSeries.deleteMany({ where: owned });
  await prisma.recurringTemplate.deleteMany({ where: owned });
  await prisma.account.deleteMany({ where: owned });
  await prisma.technicianQualification.deleteMany({ where: { technician: owned } });
  await prisma.technician.deleteMany({ where: owned });
  await prisma.serviceCatalog.deleteMany({ where: owned });
  await prisma.reasonCodeCategory.deleteMany({ where: owned });
  await prisma.depot.deleteMany({ where: { dealership: owned } });
  await prisma.dealership.deleteMany({ where: owned });
  await prisma.metro.deleteMany({ where: { name: { in: clients } } });
  await prisma.client.deleteMany({ where: { id: { in: clients } } });
  await prisma.$disconnect();
});

const CATALOGS: Record<string, Catalog & { shown: string }> = {
  "named codes": { shown: "FILTER_SWAP", categories: { Filters: "teal", Repairs: "rose" },
    codes: [{ code: "FILTER_SWAP", name: "Filter Replacement", category: "Filters" }, { code: "REPAIR", name: "Repair Visit", category: "Repairs" }] },
  // Codes that start alike and stand in different categories, which their first letter once colored alike.
  "a dealer's numbered codes": { shown: "R11", categories: { "Reverse Osmosis": "violet", "Yearly Filters": "amber" },
    codes: [{ code: "R01", name: "RO - LEAK", category: "Reverse Osmosis" }, { code: "R11", name: "RO - FILTER CHANGE", category: "Yearly Filters" }] },
};
for (const [label, catalog] of Object.entries(CATALOGS)) test(`a code has one color on every page, with ${label}, and a new color reaches the open pages`, async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const made = await dealership(label.replace(/[^a-z]+/g, "-"), catalog), entry = required(catalog.codes.find(item => item.code === catalog.shown), catalog.shown);
  const category = required(entry.category ?? undefined, "category"), color = required(catalog.categories[category], category), serviceId = required(made.codes.get(entry.code), entry.code);
  await as(page, made, baseURL);
  const now = await visit(made, entry.code, today, 9), next = await visit(made, entry.code, addCalendarDays(today, 1), 9), outstanding = await visit(made, entry.code, addCalendarDays(today, -2), 9), done = await visit(made, entry.code, addCalendarDays(today, -3), 9, "COMPLETED");
  const plan = { workOrderType: "Maintenance", intervalUnit: "MONTH" as const, intervalCount: 6 };
  await prisma.recurringTemplate.create({ data: { clientId: made.clientId, name: "Half Yearly", serviceId, ...plan, callFirst: false, showBalance: false, source: "PORTAL" } });
  await prisma.recurringSeries.create({ data: { clientId: made.clientId, accountId: made.accountId, serviceId, ...plan, startDate: midnight(addCalendarDays(today, 3)) } });

  const tagIn = async (scope: Page | Locator, where: string) => {
    const tag = scope.locator("[data-category-tag]").first();
    await expect(tag, where).toHaveText(category);
    await expect(tag, where).toHaveCSS("color", drawnIn(color));
  };
  await page.goto(`/work-orders/schedule?metroId=${made.metroId}`);
  // The calendar's own card; the day's agenda below it, for narrow screens, has another.
  const card = page.locator(`[data-appointment-id="${required(now.appointment?.id, "visit")}"]`).first();
  await expect(card).toHaveCSS("color", drawnIn(color));
  const other = await context.newPage();
  for (const [where, address, inside] of [["Outstanding", "/work-orders/outstanding", `[data-order="${outstanding.orderNumber}"]`], ["Archive", "/work-orders/archive", `[data-order="${done.orderNumber}"]`],
    ["Templates", "/work-orders/recurring/templates", "[data-template='Half Yearly']"], ["the customer's board", customerHref("C-1"), "[data-board-card='work-orders']"],
    ["the customer's recurring work orders", customerHref("C-1", "work-orders"), "[data-recurring]"], ["the customer's work orders", customerHref("C-1", "work-orders"), "main"], ["Recurring", "/work-orders/recurring", "[data-cycle]"]] as const) {
    if (new URL(other.url(), "http://none").pathname !== address) await other.goto(address);
    await tagIn(other.locator(inside).first(), where);
  }

  // The same color in the calendar beside Add Work Order, which opens on tomorrow.
  const third = await context.newPage();
  await third.goto(customerHref("C-1", "work-orders"));
  await expect(async () => { await press(third, "Add Work Order"); await expect(third.getByRole("dialog", { name: "Add Work Order" })).toBeVisible({ timeout: 1_000 }); }).toPass();
  const small = third.getByRole("dialog").locator(`[data-appointment-id="${required(next.appointment?.id, "visit")}"]`);
  await expect(small).toHaveCSS("color", drawnIn(color));

  // A new color reaches all three without loading them again.
  for (const open of [page, other, third]) await open.evaluate(() => { Reflect.set(window, "liveTestMark", true); });
  await prisma.reasonCodeCategory.update({ where: { id: required(made.categories.get(category), category) }, data: { color: "green" } });
  await Promise.all([expect(card).toHaveCSS("color", drawnIn("green"), PUSHED), expect(other.locator("[data-cycle] [data-category-tag]")).toHaveCSS("color", drawnIn("green"), PUSHED), expect(small).toHaveCSS("color", drawnIn("green"), PUSHED)]);
  for (const open of [page, other, third]) expect(await open.evaluate(() => Reflect.get(window, "liveTestMark") === true)).toBe(true);
});

test("a category is added, renamed, recolored, moved and deleted, and one with codes is kept", async ({ page, baseURL }) => {
  const made = await dealership("edit", { categories: { Filters: "teal", Repairs: "rose" }, codes: [{ code: "F1", name: "Filter", category: "Filters" }, { code: "L1", name: "Loose", category: null }] });
  await as(page, made, baseURL);
  await page.goto(settings);
  await expect(group(page, "Uncategorized").locator("[data-reason-code='L1']")).toBeVisible();
  await expect(group(page, "Filters").getByRole("button", { name: "Delete" })).toBeDisabled();

  await expect(async () => { await press(page, "Add Category"); await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1_000 }); }).toPass();
  const adding = page.getByRole("dialog", { name: "Add Category" });
  // The first color no category has is offered, and one that is taken says whose it is.
  await expect(adding.getByRole("radio", { checked: true })).toHaveAccessibleName("Blue");
  await adding.getByRole("radio", { name: "Teal" }).check({ force: true });
  await expect(adding.getByRole("status")).toHaveText("Teal. Filters has this color too.");
  await adding.getByRole("radio", { name: "Violet" }).check({ force: true });
  await expect(adding.getByRole("status")).toHaveText("Violet. No other category has this color.");
  await adding.getByLabel("Name", { exact: true }).fill("filters");
  await press(adding, "Add Category");
  await expect(adding.getByRole("alert")).toContainText("already");
  await adding.getByLabel("Name", { exact: true }).fill("Deliveries");
  await press(adding, "Add Category");
  await expect(adding).toHaveCount(0);
  const heads = page.locator("[data-category]");
  const order = () => heads.evaluateAll(items => items.map(item => item.getAttribute("data-category")));
  await expect.poll(order).toEqual(["Filters", "Repairs", "Deliveries", "Uncategorized"]);
  await page.getByRole("button", { name: "Move Deliveries up" }).click();
  await expect.poll(order).toEqual(["Filters", "Deliveries", "Repairs", "Uncategorized"]);
  await expect(page.getByRole("button", { name: "Move Filters up" })).toBeDisabled();

  await press(group(page, "Deliveries"), "Edit Category");
  const editing = page.getByRole("dialog", { name: "Edit Category" });
  await editing.getByLabel("Name", { exact: true }).fill("Salt");
  // Changed elsewhere meanwhile: what was typed is kept, and nothing is saved over the newer change.
  await prisma.reasonCodeCategory.updateMany({ where: { clientId: made.clientId, name: "Deliveries" }, data: { name: "Pickups" } });
  await expect(editing.getByText("This category was changed elsewhere.")).toBeVisible(PUSHED);
  await expect(editing.getByLabel("Name", { exact: true })).toHaveValue("Salt");
  await expect(editing.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await press(editing, "Load Their Changes");
  await expect(editing.getByLabel("Name", { exact: true })).toHaveValue("Pickups");
  await editing.getByLabel("Name", { exact: true }).fill("Salt Delivery");
  await editing.getByRole("radio", { name: "Orange" }).check({ force: true });
  await press(editing, "Save");
  await expect(editing).toHaveCount(0);
  await expect(group(page, "Salt Delivery")).toBeVisible();
  expect(await prisma.reasonCodeCategory.findFirstOrThrow({ where: { clientId: made.clientId, name: "Salt Delivery" } })).toMatchObject({ color: "orange", sortOrder: 1 });
  await press(group(page, "Salt Delivery"), "Delete");
  await press(page.getByRole("dialog", { name: "Delete Salt Delivery?" }), "Delete");
  await expect(group(page, "Salt Delivery")).toHaveCount(0);
});

test("codes moved together take the category's technicians, and a new category keeps the ones they had", async ({ page, baseURL }) => {
  const made = await dealership("move", { categories: { Filters: "teal", Repairs: "rose", Empty: "blue" },
    codes: [{ code: "F1", name: "Filter", category: "Filters" }, { code: "P1", name: "Pump", category: "Repairs" }, { code: "P2", name: "Valve", category: "Repairs" }, { code: "L1", name: "Loose", category: null }] });
  await qualify(made, 0, ["F1"]); await qualify(made, 1, ["P1", "P2", "L1"]);
  await as(page, made, baseURL);
  await page.goto(settings);
  const bar = page.getByRole("region", { name: "Move reason codes" });
  await expect(async () => { await page.getByLabel("Select P2").check(); await expect(bar).toBeVisible({ timeout: 1_000 }); }).toPass();
  await page.getByLabel("Select L1").check();
  await expect(bar).toContainText("2 codes selected");
  await expect(bar.getByRole("button", { name: "Move", exact: true })).toBeDisabled();
  await bar.getByRole("combobox").selectOption("Filters");
  await press(bar, "Move");
  await expect(group(page, "Filters").locator("[data-reason-code]")).toHaveCount(3);
  await expect(bar).toHaveCount(0);
  expect(await held(made)).toEqual([["F1", "L1", "P2"], ["P1"]]);

  // Into an empty category, from the code's own row: whoever was qualified for it stays so.
  const row = page.locator("[data-reason-code='P1']");
  await press(row, "Edit");
  await page.getByLabel("Category for P1").selectOption("Empty");
  await press(row, "Save");
  await expect(group(page, "Empty").locator("[data-reason-code='P1']")).toBeVisible();
  expect(await held(made)).toEqual([["F1", "L1", "P2"], ["P1"]]);

  // Out of every category, a code stands on its own with the technicians it had.
  await page.getByLabel("Select P2").check();
  await bar.getByRole("combobox").selectOption("Uncategorized");
  await press(bar, "Move");
  await expect(group(page, "Uncategorized").locator("[data-reason-code='P2']")).toBeVisible();
  expect(await held(made)).toEqual([["F1", "L1", "P2"], ["P1"]]);
});

test("a move that would leave a booked visit without a qualified technician asks first", async ({ page, request, baseURL }) => {
  const made = await dealership("booked", { categories: { Filters: "teal", Repairs: "rose" }, codes: [{ code: "F1", name: "Filter", category: "Filters" }, { code: "P1", name: "Pump", category: "Repairs" }] });
  await qualify(made, 0, ["F1"]); await qualify(made, 1, ["P1"]);
  const booked = await visit(made, "P1", addCalendarDays(today, 1), 10, "SCHEDULED", 1);
  // A visit already made does not count.
  await visit(made, "P1", addCalendarDays(today, -4), 10, "COMPLETED", 1);
  await as(page, made, baseURL);
  await page.goto(settings);
  const bar = page.getByRole("region", { name: "Move reason codes" });
  const move = async () => {
    await expect(async () => { await page.getByLabel("Select P1").check(); await expect(bar).toBeVisible({ timeout: 1_000 }); }).toPass();
    await bar.getByRole("combobox").selectOption("Filters");
    await press(bar, "Move");
  };
  await move();
  const asking = page.getByRole("dialog", { name: "Booked Visits Need a Qualified Technician" });
  await expect(asking.getByRole("row")).toHaveCount(2);
  await expect(asking.getByRole("row").nth(1)).toContainText(String(booked.orderNumber));
  await expect(asking.getByRole("row").nth(1)).toContainText("Quinn Qualified");
  await press(asking, "Cancel");
  expect(await codeIn(made, "P1")).toBe("Repairs");
  expect(await held(made)).toEqual([["F1"], ["P1"]]);

  await press(bar, "Move");
  await press(asking, "Qualify and Move");
  await expect(asking).toHaveCount(0);
  await expect(group(page, "Filters").locator("[data-reason-code='P1']")).toBeVisible();
  expect(await held(made)).toEqual([["F1", "P1"], ["F1", "P1"]]);

  // Another client's category is not a place to move to, and nothing is changed by asking.
  const theirs = await dealership("theirs", { categories: { Theirs: "slate" }, codes: [] });
  const refused = await request.post("/api/settings/reason-code-categories/move", { headers: { Cookie: `${CLIENT_COOKIE}=${made.clientId}` }, data: { codes: ["P1"], categoryId: theirs.categories.get("Theirs"), qualify: [] } });
  expect(refused.status()).toBe(404);
  expect(await codeIn(made, "P1")).toBe("Filters");
});
