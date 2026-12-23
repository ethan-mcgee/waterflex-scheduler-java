import { test, expect, type Page } from "./portalTest";
import { z } from "zod";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { required } from "../lib/contracts";
import { chooseReasonCode, field, noScheduler, openNewWorkOrder } from "./newWorkOrderPage";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

type Fixture = { metroId: string; leak: string; salt: string; located: string; unlocated: string; cleanup: () => Promise<void> };

/**
 * A metro whose depot covers Omaha, two reason codes (45 and 30 minutes, each with a 10% buffer, so 83 together), and
 * two WaterFlex accounts: one WaterFlex located inside the service area, one it has no coordinates for.
 */
async function seed(): Promise<Fixture> {
  const metro = await prisma.metro.create({ data: { name: "Account browser metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Account browser dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Account browser depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "DEPOT", returnTo: "HOME" } } } });
  const leak = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_LEAK", name: "Leaking pipe at the tank", estDurationMin: 45, bufferPct: 0.1 } });
  const salt = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_SALT", name: "Salt bridge", estDurationMin: 30, bufferPct: 0.1 } });
  const importedAt = new Date("2026-11-01T12:00:00Z");
  const located = await prisma.account.create({ data: { clientId: DEFAULT_CLIENT_ID, accountNumber: "UI-1001", name: "Ana Ruiz", phone: "4025550111",
    email: "ana@example.invalid", line1: "12 Account St", city: "Omaha", state: "NE", postalCode: "68102", lat: 41.26, lng: -95.94,
    source: "WATERFLEX_IMPORT", importedAt } });
  const unlocated = await prisma.account.create({ data: { clientId: DEFAULT_CLIENT_ID, accountNumber: "UI-1002", name: null, phone: null, email: null,
    line1: "Rural Route 4", city: "Elkhorn", state: "NE", postalCode: "68022", lat: null, lng: null, source: "WATERFLEX_IMPORT", importedAt } });
  return { metroId: metro.id, leak: leak.id, salt: salt.id, located: located.id, unlocated: unlocated.id, cleanup: async () => {
    const customers = await prisma.customer.findMany({ where: { accountId: { in: [located.id, unlocated.id] } }, select: { id: true } });
    const customerIds = customers.map(item => item.id);
    await prisma.job.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.address.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.account.deleteMany({ where: { id: { in: [located.id, unlocated.id] } } });
    await prisma.serviceCatalog.deleteMany({ where: { id: { in: [leak.id, salt.id] } } });
    await prisma.depotEndpointPolicy.deleteMany({ where: { depotId: depot.id } });
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  } };
}

async function fillContact(page: Page) {
  for (const [label, value] of Object.entries({ "First Name": "Ana", "Last Name": "Ruiz" }))
    await field(page, label).fill(value);
}


test.describe("a work order for a WaterFlex account", () => {
  let fixture: Fixture;
  test.beforeEach(async () => { fixture = await seed(); });
  test.afterEach(async () => { await fixture.cleanup(); });

  test("two reason codes suggest the time, the dispatcher allots another, and the work order is taken in as asked", async ({ page }) => {
    const sent: unknown[] = [];
    // The real intake runs; what it starts afterwards asks a scheduler, which does not answer here.
    await page.route("**/api/schedule/placement/job", async route => {
      sent.push(z.object({ requestId: z.string() }).loose().parse(route.request().postDataJSON()));
      await route.continue();
    });
    const placing = await noScheduler(page);
    const drawer = await openNewWorkOrder(page, fixture.metroId);
    await expect(page.getByRole("button", { name: "WaterFlex Account" })).toHaveAttribute("aria-pressed", "true");
    await drawer.getByLabel("Account", { exact: true }).fill("Ruiz");
    await page.getByRole("listbox", { name: "Matching accounts" }).getByRole("option", { name: /UI-1001/ }).click();
    await expect(page.locator('[data-account="UI-1001"]')).toContainText("12 Account St, Omaha, NE 68102");
    await expect(page.locator('[data-account="UI-1001"]')).toContainText("Located by WaterFlex");
    // The account's name, phone and email fill the contact: the name split into first and last, the phone written as a number.
    await expect(field(page, "First Name")).toHaveValue("Ana");
    await expect(field(page, "Last Name")).toHaveValue("Ruiz");
    await expect(field(page, "Phone")).toHaveValue("(402) 555-0111");
    await expect(field(page, "Email")).toHaveValue("ana@example.invalid");
    await expect(page.getByText("Account name: Ana Ruiz")).toBeVisible();
    await fillContact(page);

    // A reason code is found by typing part of its name, and its matches open below the field.
    const search = drawer.getByRole("combobox", { name: "Reason Code", exact: true });
    await search.click();
    await search.fill("leak");
    const matches = drawer.getByRole("listbox", { name: "Reason Code options" });
    await expect(matches.getByRole("option")).toHaveCount(1);
    const [fieldBox, listBox] = [await search.boundingBox(), await matches.boundingBox()];
    expect(fieldBox !== null && listBox !== null && listBox.y >= fieldBox.y + fieldBox.height).toBe(true);
    await page.keyboard.press("Enter");
    await expect(search).toHaveValue(/^Leaking pipe at the tank \(UI_LEAK\)/);
    await expect(drawer.getByLabel("Time Allotted (min)")).toHaveValue("45");
    await page.getByRole("button", { name: "Add Another Reason Code" }).click();
    // A code already chosen is not offered again.
    const second = drawer.getByRole("combobox", { name: "Second Reason Code" });
    await second.click();
    await second.fill("UI_LEAK");
    await expect(drawer.getByRole("listbox", { name: "Second Reason Code options" })).toHaveText("No reason code matches.");
    await chooseReasonCode(drawer, "UI_SALT", "Second Reason Code");
    await expect(drawer.getByLabel("Time Allotted (min)")).toHaveValue("75");
    await expect(page.getByText("Suggested from the reason codes: 75 min.")).toBeVisible();
    await drawer.getByLabel("Time Allotted (min)").fill("721");
    await expect(drawer.getByRole("alert")).toContainText("from 1 to 720");
    await expect(drawer.getByRole("button", { name: "Find Times" })).toBeDisabled();
    await drawer.getByLabel("Time Allotted (min)").fill("100");
    await drawer.getByLabel("Work Order Type").fill("Repair");
    await drawer.getByLabel("Purchase Order").fill("PO-77");
    await drawer.getByLabel("Call First").check();
    await drawer.getByLabel("Customer Request").fill("Mornings, please. Gate code 1234");
    // One note: the form no longer asks for a message to the technician.
    await expect(drawer.getByLabel("Message to the Technician")).toHaveCount(0);
    // The account's location stands in for the pin, on the map.
    const location = drawer.getByRole("group", { name: "Service Location" });
    await expect(location).toContainText("Located by WaterFlex: 12 Account St");
    await expect(location.getByLabel("Service location map")).toBeVisible();

    await drawer.getByRole("button", { name: "Find Times" }).click();
    // Saved, the window stays open and asks the booking service for times, which here say why there are none.
    await expect(drawer.locator("[data-location-summary]")).toContainText("Located by WaterFlex");
    await expect(drawer.locator('[data-recommended-times="failed"]')).toContainText("Online booking is not connected for this client.");
    await expect(drawer.getByRole("button", { name: "Place It Myself" })).toBeEnabled();
    await drawer.getByRole("button", { name: "Place It Myself" }).click();
    // Placed by hand, the job leads the Unassigned column; a search that failed is asked again there.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const column = page.getByRole("complementary", { name: "Place a job" });
    await expect(column.getByRole("heading", { name: "Ana Ruiz, Leaking pipe at the tank" })).toBeVisible();
    await expect(column.locator('[data-recommended-times="failed"]')).toContainText("Online booking is not connected for this client.");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ accountNumber: "UI-1001", serviceCode: "UI_LEAK", extraReasonCodes: ["UI_SALT"], durationMin: 100, callFirst: true });
    expect(sent[0]).not.toHaveProperty("line1");

    const job = required(await prisma.job.findFirst({ where: { customer: { accountId: fixture.located } },
      include: { reasonCodes: true, address: true, customer: true } }), "the account's job");
    expect(job).toMatchObject({ serviceId: fixture.leak, durationMin: 110, allottedMin: 100, suggestedDurationMin: 83, durationOverridden: true, workOrderType: "Repair",
      purchaseOrder: "PO-77", callFirst: true, customerRequest: "Mornings, please. Gate code 1234", technicianMessage: null, manualFollowUpStatus: null });
    expect(job.reasonCodes.map(item => [item.position, item.reasonCodeId])).toEqual([[2, fixture.salt]]);
    expect(job.address).toMatchObject({ line1: "12 Account St", lat: 41.26, lng: -95.94, geocodePrecision: "WATERFLEX_ACCOUNT" });
    expect(job.customer).toMatchObject({ firstName: "Ana", lastName: "Ruiz", phone: "4025550111" });
    expect(placing.searches).toEqual([{ jobId: job.id }, { jobId: job.id }]);
    expect(placing.previews).toEqual([expect.objectContaining({ metroId: fixture.metroId, jobId: job.id })]);
    // The new job waits in Unassigned too.
    await expect(column.locator(`[data-job-id="${job.id}"]`)).toBeVisible();
  });

  test("matching accounts float over the form, at most five, and the keyboard chooses one without touching what was typed", async ({ page }) => {
    const importedAt = new Date("2026-11-01T12:00:00Z");
    const many = await Promise.all(Array.from({ length: 7 }, (_, index) => prisma.account.create({ data: { clientId: DEFAULT_CLIENT_ID,
      accountNumber: `UI-200${index + 1}`, name: `Lena Q. Park${index + 1}`, phone: `402555020${index + 1}`, email: `lena${index + 1}@example.invalid`,
      line1: `${index + 1} Park Ave`, city: "Omaha", state: "NE", postalCode: "68102", lat: 41.26, lng: -95.94, source: "WATERFLEX_IMPORT", importedAt } })));
    try {
      await noScheduler(page);
      const drawer = await openNewWorkOrder(page, fixture.metroId);
      // The dispatcher has typed the caller's first name already; choosing the account keeps it.
      await field(page, "First Name").fill("Maria");
      const before = await drawer.boundingBox();
      await drawer.getByLabel("Account", { exact: true }).fill("Lena");
      const matches = page.getByRole("listbox", { name: "Matching accounts" });
      await expect(matches.getByRole("option")).toHaveCount(5);
      await expect(drawer.getByText("More accounts match. Type more of the number, name or street to narrow them.")).toBeVisible();
      expect(await drawer.boundingBox(), "The list opens over the form; the window keeps its size").toEqual(before);

      await page.keyboard.press("ArrowDown");
      await expect(matches.getByRole("option", { name: /UI-2002/ })).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Enter");
      await expect(page.locator('[data-account="UI-2002"]')).toBeVisible();
      await expect(field(page, "First Name")).toHaveValue("Maria");
      await expect(field(page, "Last Name")).toHaveValue("Park2");
      await expect(field(page, "Phone")).toHaveValue("(402) 555-0202");
      await expect(field(page, "Email")).toHaveValue("lena2@example.invalid");

      // Another account replaces what the first one filled, and still not what was typed.
      await drawer.getByRole("button", { name: "Change Account" }).click();
      await drawer.getByLabel("Account", { exact: true }).fill("UI-2005");
      await matches.getByRole("option", { name: /UI-2005/ }).click();
      await expect(field(page, "First Name")).toHaveValue("Maria");
      await expect(field(page, "Last Name")).toHaveValue("Park5");
      await expect(field(page, "Email")).toHaveValue("lena5@example.invalid");

      // Escape closes the list and leaves the window open.
      await drawer.getByRole("button", { name: "Change Account" }).click();
      await drawer.getByLabel("Account", { exact: true }).fill("Lena");
      await expect(matches).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(matches).toBeHidden();
      await expect(drawer).toBeVisible();
    } finally {
      await prisma.account.deleteMany({ where: { id: { in: many.map(item => item.id) } } });
    }
  });

  test("an account WaterFlex has no coordinates for can only be sent to follow-up, and keeps no made-up location", async ({ page }) => {
    const drawer = await openNewWorkOrder(page, fixture.metroId);
    await drawer.getByLabel("Account", { exact: true }).fill("UI-1002");
    await page.getByRole("listbox", { name: "Matching accounts" }).getByRole("option", { name: /UI-1002/ }).click();
    await expect(page.locator('[data-account="UI-1002"]').getByRole("status")).toHaveText("WaterFlex has no coordinates for this account. It can only be sent to follow-up.");
    await fillContact(page);
    await field(page, "Email").fill("rural@example.invalid");
    await field(page, "Phone").fill("4025550122");
    await chooseReasonCode(drawer, "UI_SALT");
    await expect(drawer.getByRole("button", { name: "Find Times" })).toBeDisabled();
    await drawer.getByRole("button", { name: "Request Follow-Up" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("Ana Ruiz's work order has been sent to follow-up.");

    const job = required(await prisma.job.findFirst({ where: { customer: { accountId: fixture.unlocated } }, include: { address: true } }), "the follow-up job");
    expect(job).toMatchObject({ manualFollowUpStatus: "PENDING", manualFollowUpReason: "ACCOUNT_UNLOCATED", durationMin: 33, allottedMin: 30, suggestedDurationMin: 33,
      durationOverridden: false, callFirst: false });
    expect(job.address).toMatchObject({ line1: "Rural Route 4", lat: null, lng: null, geocodePrecision: null });
  });
});
