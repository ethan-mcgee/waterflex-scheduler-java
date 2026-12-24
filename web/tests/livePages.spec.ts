import { test, expect, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { addCalendarDays, todayInTz } from "../lib/date";
import { initialAvailability } from "../lib/technicianAvailability";
import { nights } from "./overnightRuns";
import { keepLunch, keepSettings, openOptimizer, saveBooking, saveLunch, saveRouting } from "./optimizerPage";

// Every portal page follows changes made elsewhere while it is open (AGENTS.md, live updates). Each test changes the
// database directly, as another dispatcher, the public API or an import would, and expects the open page to show it
// within five seconds without loading the document again.

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

/** Without the live stream a page checks every twenty seconds, so a change seen within five came by the stream. */
const PUSHED = { timeout: 5_000 };
const run = `${Date.now()}`;
const markDocument = (page: Page) => page.evaluate(() => { Reflect.set(window, "liveTestMark", true); });
const documentKept = (page: Page) => page.evaluate(() => Reflect.get(window, "liveTestMark") === true);

/** A branch for the client, whose depot gives it a time zone: pages that need one show an empty state without it. */
async function branchFixture(label: string) {
  const metro = await prisma.metro.create({ data: { name: `Live ${label} metro ${run}`, timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Live ${label} dealership ${run}` } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: `Live ${label} depot ${run}`, lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "HOME", returnTo: "HOME" } } } });
  return { depotId: depot.id, cleanup: async () => {
    await prisma.depotEndpointPolicy.deleteMany({ where: { depotId: depot.id } });
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  } };
}

test.describe("Reason Codes", () => {
  const code = `UI_LIVE_${run}`;
  test.afterEach(async () => { await prisma.serviceCatalog.deleteMany({ where: { clientId: DEFAULT_CLIENT_ID, code } }); });

  test("a code renamed elsewhere shows at once, and an open edit row follows it until the user types", async ({ page }) => {
    const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code, name: "Live code", estDurationMin: 30 } });
    const rename = (name: string) => prisma.serviceCatalog.update({ where: { id: service.id }, data: { name } });
    await page.goto("/settings/reason-codes");
    const row = page.locator(`[data-reason-code="${code}"]`);
    await expect(row).toContainText("Live code");
    await markDocument(page);

    await rename("Renamed elsewhere");
    await expect(row).toContainText("Renamed elsewhere", PUSHED);

    // Untouched, the edit row takes the new label.
    await row.getByRole("button", { name: "Edit" }).click();
    const label = page.getByLabel(`Label for ${code}`);
    await rename("Renamed again");
    await expect(label).toHaveValue("Renamed again", PUSHED);

    // Edited, it keeps what was typed, says so, and waits for the user before saving.
    await label.fill("Typed here");
    await rename("Renamed a third time");
    await expect(page.getByText(`Reason code ${code} changed elsewhere.`)).toBeVisible(PUSHED);
    await expect(label).toHaveValue("Typed here");
    await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
    await page.getByRole("button", { name: "Load Their Changes" }).click();
    await expect(label).toHaveValue("Renamed a third time");
    await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(await documentKept(page)).toBe(true);
  });

  test("a change to another client's codes reaches nothing here, while this client's does", async ({ page }) => {
    const other = await prisma.client.create({ data: { id: `live-pages-other-${run}`, name: "Live pages other client" } });
    try {
      const checks: string[] = [];
      page.on("request", request => { if (request.url().includes("/api/live/version")) checks.push(request.url()); });
      await page.goto("/settings/reason-codes");
      // The stream checks once when it connects; wait for that, then for quiet.
      await expect.poll(() => checks.length, PUSHED).toBeGreaterThan(0);
      await page.waitForTimeout(1_000);
      checks.length = 0;

      await prisma.serviceCatalog.create({ data: { clientId: other.id, code, name: "Other client's code", estDurationMin: 30 } });
      await page.waitForTimeout(1_500);
      expect(checks).toEqual([]);

      // The same change for this client is heard, so the quiet above is not a stream gone silent.
      await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code, name: "This client's code", estDurationMin: 30 } });
      await expect(page.locator(`[data-reason-code="${code}"]`)).toContainText("This client's code", PUSHED);
    } finally {
      await prisma.serviceCatalog.deleteMany({ where: { clientId: other.id } });
      await prisma.client.delete({ where: { id: other.id } });
    }
  });
});

test.describe("Branches", () => {
  test("a dealership renamed elsewhere shows at once, and an edited name is kept with a notice", async ({ page }) => {
    const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Live dealership ${run}` } });
    const rename = (name: string) => prisma.dealership.update({ where: { id: dealership.id }, data: { name } });
    try {
      await page.goto("/branches");
      const groupName = (text: string) => page.locator("span").filter({ hasText: new RegExp(`^${text}$`) });
      await expect(groupName(`Live dealership ${run}`)).toBeVisible();
      await markDocument(page);

      await rename(`Renamed dealership ${run}`);
      const name = groupName(`Renamed dealership ${run}`);
      await expect(name).toBeVisible(PUSHED);

      await name.locator("xpath=..").getByRole("button", { name: "Edit Dealership" }).click();
      const field = page.getByLabel("Dealership Name");
      await rename(`Untouched follows ${run}`);
      await expect(field).toHaveValue(`Untouched follows ${run}`, PUSHED);

      await field.fill("Typed dealership");
      await rename(`Renamed while typing ${run}`);
      await expect(page.getByText("This dealership was renamed elsewhere.")).toBeVisible(PUSHED);
      await expect(field).toHaveValue("Typed dealership");
      await expect(page.getByRole("button", { name: "Save Dealership" })).toBeDisabled();
      await page.getByRole("button", { name: "Load Their Changes" }).click();
      await expect(field).toHaveValue(`Renamed while typing ${run}`);

      // A dealership removed elsewhere closes its editor and says so.
      await prisma.dealership.delete({ where: { id: dealership.id } });
      await expect(page.getByText("What you were editing was removed elsewhere.")).toBeVisible(PUSHED);
      await expect(field).toHaveCount(0);
      expect(await documentKept(page)).toBe(true);
    } finally {
      await prisma.dealership.deleteMany({ where: { id: dealership.id } });
    }
  });
});

test.describe("Technicians", () => {
  test("the roster and an open profile follow changes made elsewhere", async ({ page }) => {
    const branch = await branchFixture("roster");
    const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Live Tech ${run}`, color: "#2563eb",
      homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
      depotAssignments: { create: { depotId: branch.depotId, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
    const change = (data: { name?: string; bio?: string }) => prisma.technician.update({ where: { id: technician.id }, data });
    try {
      await page.goto("/technicians");
      await page.getByRole("button", { name: new RegExp(`Live Tech ${run}`) }).click();
      await markDocument(page);

      await change({ name: `Live Tech ${run} Renamed` });
      await expect(page.getByRole("heading", { name: `Live Tech ${run} Renamed`, level: 2 })).toBeVisible(PUSHED);

      await page.getByRole("button", { name: "Edit Profile" }).click();
      const bio = page.getByLabel("Short Bio");
      await change({ bio: "Written elsewhere" });
      await expect(bio).toHaveValue("Written elsewhere", PUSHED);

      await bio.fill("Typed bio");
      await change({ bio: "Written elsewhere again" });
      await expect(page.getByText("This technician's profile changed elsewhere.")).toBeVisible(PUSHED);
      await expect(bio).toHaveValue("Typed bio");
      await expect(page.getByRole("button", { name: "Save Changes" })).toBeDisabled();
      await page.getByRole("button", { name: "Load Their Changes" }).click();
      await expect(bio).toHaveValue("Written elsewhere again");
      await page.getByRole("button", { name: "Cancel" }).click();

      // A new exception starts from the technician's default hours, and follows them while untouched.
      await page.getByRole("button", { name: "+ Add Exception" }).click();
      await expect(page.getByLabel("Start", { exact: true })).toHaveValue("08:00");
      await prisma.technician.update({ where: { id: technician.id }, data: { shiftStartMin: 540 } });
      await expect(page.getByLabel("Start", { exact: true })).toHaveValue("09:00", PUSHED);
      expect(await documentKept(page)).toBe(true);
    } finally {
      await prisma.technicianDepotAssignment.deleteMany({ where: { technicianId: technician.id } });
      await prisma.technicianAvailabilityVersion.deleteMany({ where: { technicianId: technician.id } });
      await prisma.technician.delete({ where: { id: technician.id } });
      await branch.cleanup();
    }
  });
});

test.describe("Time Off", () => {
  test("a request filed elsewhere appears in the list", async ({ page }) => {
    const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Time Off Live ${run}`, color: "#0c59b3",
      homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020) } });
    try {
      await page.goto("/technicians/time-off");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await markDocument(page);
      await prisma.timeOffRequest.create({ data: { technicianId: technician.id, category: "Other", reason: "Filed through the API",
        intervals: { create: { serviceDate: new Date("2099-01-05T00:00:00Z"), startMin: 480, endMin: 1020 } } } });
      await expect(page.getByRole("row").filter({ hasText: `Time Off Live ${run}` })).toBeVisible(PUSHED);
      expect(await documentKept(page)).toBe(true);
    } finally {
      await prisma.timeOffInterval.deleteMany({ where: { request: { technicianId: technician.id } } });
      await prisma.timeOffRequest.deleteMany({ where: { technicianId: technician.id } });
      await prisma.technicianAvailabilityVersion.deleteMany({ where: { technicianId: technician.id } });
      await prisma.technician.delete({ where: { id: technician.id } });
    }
  });
});

test.describe("Optimizer Settings", () => {
  test("an open tab takes settings saved elsewhere; an edited one keeps its values and offers theirs; the other tab's draft is left alone", async ({ page }) => {
    const restore = await keepSettings(prisma);
    try {
      await saveBooking(prisma);
      await saveRouting(prisma);
      await openOptimizer(page);
      await markDocument(page);
      const offers = page.getByLabel("Offers per Search"), save = page.getByRole("button", { name: "Save Changes" }), theirs = page.getByRole("button", { name: "Load Their Changes" });
      await saveBooking(prisma, { offerLimit: 2, horizonMode: "DYNAMIC" });
      await expect(offers).toHaveValue("2", PUSHED);
      await expect(page.getByRole("radio", { name: "Dynamic" })).toBeChecked();

      await offers.selectOption("1");
      // A save on the other tab is no change to this one.
      await saveRouting(prisma, { regularHourly: "41" });
      await page.getByRole("tab", { name: "Routing and Costs" }).click();
      await expect(page.getByLabel("Regular Pay")).toHaveValue("$41.00", PUSHED);
      await page.getByRole("tab", { name: "Booking" }).click();
      await expect(offers).toHaveValue("1");
      await expect(theirs).toHaveCount(0);
      await expect(save).toBeEnabled();

      await saveBooking(prisma, { offerLimit: 3 });
      await expect(page.getByText("These settings changed elsewhere.")).toBeVisible(PUSHED);
      await expect(offers).toHaveValue("1");
      await expect(save).toBeDisabled();
      await theirs.click();
      await expect(offers).toHaveValue("3");
      // Loaded, they are the saved values: there is nothing to save until one is changed.
      await expect(save).toBeDisabled();
      await offers.selectOption("2");
      await expect(save).toBeEnabled();
      expect(await documentKept(page)).toBe(true);
    } finally { await restore(); }
  });

  test("a lunch change made elsewhere shows on the open Lunch Break tab", async ({ page }) => {
    const branch = await branchFixture("lunch"), restore = await keepLunch(prisma);
    try {
      await saveLunch(prisma, { enabled: false });
      await openOptimizer(page, "lunch");
      const lunch = page.getByRole("switch", { name: "Lunch Break" });
      await expect(lunch).not.toBeChecked();
      await markDocument(page);
      await saveLunch(prisma, { latestEndMinute: 840 }, "2099-01-05");
      await expect(page.getByText("Lunch starts Mon, Jan 5. Until then, lunch is off.")).toBeVisible(PUSHED);
      await expect(lunch).toBeChecked();
      await expect(page.getByLabel("Latest End")).toHaveValue("2:00 PM");
      expect(await documentKept(page)).toBe(true);
    } finally {
      await restore();
      await branch.cleanup();
    }
  });

  test("a run time saved and a run started elsewhere show on the open Overnight tab", async ({ page }) => {
    const night = await nights(prisma);
    try {
      await night.schedule(120);
      await openOptimizer(page, "overnight");
      await expect(page.getByLabel("Run Time")).toHaveValue("2:00 AM");
      await markDocument(page);
      await night.schedule(210);
      await expect(page.getByLabel("Run Time")).toHaveValue("3:30 AM", PUSHED);
      await night.worker();
      const run = await night.run({ status: "RUNNING", planned: ["2026-12-28", "2026-12-29"] });
      await expect(page.getByText("0 of 2 days optimized")).toBeVisible(PUSHED);
      await night.make(run, "2026-12-28", "IMPROVED");
      await expect(page.getByText("1 of 2 days optimized")).toBeVisible(PUSHED);
      expect(await documentKept(page)).toBe(true);
    } finally { await night.cleanup(); }
  });
});

test.describe("Accounts", () => {
  test("an import made elsewhere updates the summary", async ({ page }) => {
    try {
      await page.goto("/settings/accounts");
      const total = page.locator("dl > div").filter({ has: page.locator("dt", { hasText: /^Accounts$/ }) }).locator("dd");
      const before = Number(await total.textContent());
      await markDocument(page);
      await prisma.account.createMany({ data: [1, 2].map(index => ({ clientId: DEFAULT_CLIENT_ID, accountNumber: `LIVE-${run}-${index}`, line1: "1 Live Way",
        city: "Omaha", state: "NE", postalCode: "68102", source: "WATERFLEX_IMPORT", importedAt: new Date() })) });
      await expect(total).toHaveText(String(before + 2), PUSHED);
      expect(await documentKept(page)).toBe(true);
    } finally {
      await prisma.account.deleteMany({ where: { clientId: DEFAULT_CLIENT_ID, accountNumber: { startsWith: `LIVE-${run}-` } } });
    }
  });
});

/** A request waiting for a call, made as the booking API would make it. */
async function followUpFixture() {
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: `UI_LIVE_FU_${run}`, name: "Live follow-up service", estDurationMin: 30 } });
  const customer = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName: "Live", lastName: "Followup", email: "live-follow@example.invalid",
    phone: "4025550111" } });
  const address = await prisma.address.create({ data: { customerId: customer.id, line1: "1 Unverified Way", city: "Omaha", state: "NE", postalCode: "68102" } });
  return {
    create: () => prisma.job.create({ data: { customerId: customer.id, addressId: address.id, serviceId: service.id, durationMin: 35,
      manualFollowUpStatus: "PENDING", manualFollowUpReason: "ADDRESS_UNVERIFIED" } }),
    cleanup: async () => {
      await prisma.job.deleteMany({ where: { customerId: customer.id } });
      await prisma.address.delete({ where: { id: address.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
      await prisma.serviceCatalog.delete({ where: { id: service.id } });
    },
  };
}

test.describe("Follow-Up", () => {
  test("a request that needs a call appears while the page is open", async ({ page }) => {
    const fixture = await followUpFixture();
    try {
      await page.goto("/work-orders/follow-up");
      await expect(page.getByRole("heading", { name: "Manual Follow-Up", level: 1 })).toBeVisible();
      await markDocument(page);
      const job = await fixture.create();
      await expect(page.locator(`[data-follow-up="${job.id}"]`)).toContainText("Live Followup", PUSHED);
      expect(await documentKept(page)).toBe(true);
    } finally { await fixture.cleanup(); }
  });

  test("with the live stream refused, the page still catches up on its own check", async ({ page }) => {
    const fixture = await followUpFixture();
    try {
      await page.clock.install();
      await page.route("**/api/live", route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unavailable" }) }));
      await page.goto("/work-orders/follow-up");
      await expect(page.getByRole("heading", { name: "Manual Follow-Up", level: 1 })).toBeVisible();
      const job = await fixture.create();
      await page.clock.runFor(21_000);
      await expect(page.locator(`[data-follow-up="${job.id}"]`)).toContainText("Live Followup");
    } finally { await fixture.cleanup(); }
  });
});

test.describe("Recurring", () => {
  test("a series imported elsewhere appears among the due visits", async ({ page }) => {
    const metro = await prisma.metro.create({ data: { name: `Live recurring metro ${run}`, timezone: "America/Chicago", serviceRadiusMi: 30 } });
    const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Live recurring dealership ${run}` } });
    const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: `Live recurring branch ${run}`, lat: 35.5, lng: -106.2 } });
    const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: `UI_LIVE_RC_${run}`, name: "Live recurring service", estDurationMin: 45 } });
    const account = await prisma.account.create({ data: { clientId: DEFAULT_CLIENT_ID, accountNumber: `LIVE-RC-${run}`, name: "Live Recurring", line1: "1 Live Way",
      city: "Albuquerque", state: "NM", postalCode: "87102", lat: 35.51, lng: -106.2, source: "WATERFLEX_IMPORT", importedAt: new Date() } });
    try {
      await page.goto("/work-orders/recurring");
      await expect(page.getByRole("heading", { name: "Recurring Work Orders", level: 1 })).toBeVisible();
      await markDocument(page);
      const dueDate = addCalendarDays(todayInTz("America/Chicago"), 5);
      const series = await prisma.recurringSeries.create({ data: { clientId: DEFAULT_CLIENT_ID, accountId: account.id, serviceId: service.id,
        intervalUnit: "MONTH", intervalCount: 3, startDate: new Date(`${dueDate}T00:00:00Z`) } });
      await expect(page.locator(`[data-cycle="${series.id}:${dueDate}"]`)).toContainText(`LIVE-RC-${run}`, PUSHED);
      expect(await documentKept(page)).toBe(true);
    } finally {
      await prisma.recurringSeries.deleteMany({ where: { accountId: account.id } });
      await prisma.account.delete({ where: { id: account.id } });
      await prisma.serviceCatalog.delete({ where: { id: service.id } });
      await prisma.depot.delete({ where: { id: depot.id } });
      await prisma.dealership.delete({ where: { id: dealership.id } });
      await prisma.metro.delete({ where: { id: metro.id } });
    }
  });
});
