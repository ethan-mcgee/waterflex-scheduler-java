import { test, expect, type Page } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability } from "../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../lib/clients";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

const DATE = "2026-10-07"; // a Wednesday; Chicago is UTC-5 that day
const at = (hour: number, minute = 0) => new Date(`${DATE}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`);
const ACCOUNT_NUMBER = "UI-CARD-4410";
const REQUEST = "Rust stains in the laundry again since the last rebed.";

type Fixture = { metroId: string; withAccount: string; withoutAccount: string; short: string; cleanup: () => Promise<void> };

/**
 * One technician with three visits on DATE: 9:00 to 12:00 for a customer with a WaterFlex account and a customer
 * request, 1:00 to 4:00 PM for a customer taken in from a typed address with no request, and a 15 minute visit after.
 * At the tallest hour the calendar fits (MAX_HOUR_PX, 128 px) a 15 minute visit is 32 px, short of the 35 px two lines
 * need, so it is a one line card on any screen and font, with or without its drive times.
 */
async function seed(): Promise<Fixture> {
  const metro = await prisma.metro.create({ data: { name: "Card metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Card dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Card depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "DEPOT", returnTo: "HOME" } } } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Card Tech", color: "#c2185b",
    homeLat: 41.3, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_CARD_SOFTENER", name: "Card softener", estDurationMin: 60 } });
  const account = await prisma.account.create({ data: { clientId: DEFAULT_CLIENT_ID, accountNumber: ACCOUNT_NUMBER, name: "Hannah Brooks",
    line1: "4 Card St", city: "Omaha", state: "NE", postalCode: "68102", lat: 41.27, lng: -95.9, source: "WATERFLEX_IMPORT", importedAt: new Date("2026-11-01T12:00:00Z") } });
  const customer = (firstName: string, accountId: string | null) => prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName, lastName: "Card",
    email: `${firstName.toLowerCase()}.card@example.invalid`, phone: "4025550100", accountId } });
  const hannah = await customer("Hannah", account.id);
  const luis = await customer("Luis", null);
  const address = (customerId: string, city: string, postalCode: string) => prisma.address.create({ data: { customerId, line1: "4 Card St", city, state: "NE", postalCode,
    lat: 41.27, lng: -95.9, geocodePrecision: "ROOFTOP", pinConfirmedAt: new Date("2026-09-01T00:00:00Z") } });
  const hannahHome = await address(hannah.id, "Omaha", "68102");
  const luisHome = await address(luis.id, "Bellevue", "68005");
  const job = (customerId: string, addressId: string, durationMin: number, customerRequest: string | null) => prisma.job.create({ data: { customerId, addressId,
    serviceId: service.id, durationMin, status: "SCHEDULED", customerRequest } });
  const jobs = [await job(hannah.id, hannahHome.id, 180, REQUEST), await job(luis.id, luisHome.id, 180, null), await job(luis.id, luisHome.id, 15, null)];
  const visit = (jobId: string, sequence: number, start: Date, end: Date) => prisma.appointment.create({ data: { jobId, technicianId: technician.id,
    serviceDate: new Date(`${DATE}T00:00:00Z`), windowStart: start, windowEnd: end, plannedStart: start, plannedEnd: end, sequence } });
  const [first, second, third] = jobs.map(item => item.id);
  if (first === undefined || second === undefined || third === undefined) throw new Error("The card fixture made fewer than three jobs");
  const visits = [await visit(first, 0, at(14), at(17)), await visit(second, 1, at(18), at(21)), await visit(third, 2, at(21, 15), at(21, 30))];
  const [withAccount, withoutAccount, short] = visits.map(item => item.id);
  if (withAccount === undefined || withoutAccount === undefined || short === undefined) throw new Error("The card fixture made fewer than three visits");
  return { metroId: metro.id, withAccount, withoutAccount, short, cleanup: async () => {
    await prisma.appointment.deleteMany({ where: { id: { in: visits.map(item => item.id) } } });
    await prisma.job.deleteMany({ where: { id: { in: jobs.map(item => item.id) } } });
    await prisma.address.deleteMany({ where: { id: { in: [hannahHome.id, luisHome.id] } } });
    await prisma.customer.deleteMany({ where: { id: { in: [hannah.id, luis.id] } } });
    await prisma.account.delete({ where: { id: account.id } });
    await prisma.serviceCatalog.delete({ where: { id: service.id } });
    await prisma.technician.delete({ where: { id: technician.id } });
    await prisma.depot.delete({ where: { id: depot.id } }); await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  } };
}

const card = (page: Page, id: string) => page.locator('[data-schedule-view="day"]').locator(`[data-appointment-id="${id}"]`);

test.describe("the schedule's visit card", () => {
  let fixture: Fixture;
  test.beforeEach(async ({ page }) => {
    fixture = await seed();
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
  });
  test.afterEach(async () => { await fixture.cleanup(); });

  test("a long visit shows its time and place, the customer, the account and the customer request", async ({ page }) => {
    const visit = card(page, fixture.withAccount);
    await expect(visit).toContainText("9:00 AM - 12:00 PM");
    // The place is the ZIP alone; the city is left to the work order panel.
    await expect(visit.locator("[data-card-place]")).toHaveText("68102");
    await expect(visit).not.toContainText("Omaha");
    await expect(visit).toContainText("Hannah Card");
    await expect(visit.locator("[data-card-meta]")).toHaveText(`Acct ${ACCOUNT_NUMBER} | Card softener`);
    await expect(visit.locator("[data-card-description]")).toHaveText(REQUEST);
  });

  test("a customer with no account says so, and a work order with no request draws no description", async ({ page }) => {
    const visit = card(page, fixture.withoutAccount);
    await expect(visit).toContainText("1:00 - 4:00 PM");
    await expect(visit.locator("[data-card-meta]")).toHaveText("No account | Card softener");
    await expect(visit.locator("[data-card-description]")).toHaveCount(0);
  });

  test("a short visit puts its time and customer on one line", async ({ page }) => {
    await expect(page.locator('[data-schedule-view="day"]')).toHaveAttribute("data-hour-fitted", "true");
    const visit = card(page, fixture.short);
    await expect(visit).toContainText("4:15 - 4:30 PM");
    await expect(visit).toContainText("Luis Card");
    await expect(visit.locator("[data-card-place]")).toHaveCount(0);
    await expect(visit.locator("[data-card-meta]")).toHaveCount(0);
  });
});
