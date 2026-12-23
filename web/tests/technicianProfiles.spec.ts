import { test, expect } from "./portalTest";
import { z } from "zod";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability, nextTemplateEffectiveDate } from "../lib/technicianAvailability";
import { addCalendarDays, formatUsDate, localMidnightUtc } from "../lib/date";
import { DEFAULT_CLIENT_ID } from "../lib/clients";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

/** The date a weekly change takes effect for the default client: after its own booking horizon cap. */
async function templateDate(): Promise<string> {
  const settings = await prisma.clientSolverSettings.findUniqueOrThrow({ where: { clientId: DEFAULT_CLIENT_ID } });
  return nextTemplateEffectiveDate(settings.bookingHorizonWeekdays, "America/Chicago");
}

test("legacy contacts stay nullable and profile and pending week persist after refresh", async ({ page }) => {
  const metro = await prisma.metro.create({ data: { name: "Profile UI metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Profile dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Profile depot", lat: 41.2, lng: -95.9,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "HOME", returnTo: "HOME" } } } });
  const nextDepot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Profile destination", lat: 41.2, lng: -95.9,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "HOME", returnTo: "HOME" } } } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Profile Fixture", color: "#2563eb",
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } },
    homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
    availabilityVersions: initialAvailability(480, 1020) } });
  try {
    await page.goto("/technicians");
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByText("Current Weekly Availability", { exact: true })).toBeVisible();
      await expect(page.getByText("Upcoming Schedule Exceptions", { exact: true })).toBeVisible();
      await expect(page.getByText("This Week", { exact: true })).toHaveCount(0);
      const qualifications = await page.locator("[data-profile-qualifications]").boundingBox();
      const availability = await page.getByText("Current Weekly Availability", { exact: true }).boundingBox();
      expect(qualifications).not.toBeNull();
      expect(availability).not.toBeNull();
      // The sections keep a clear gap: 24 px before the portal's compact scale, 80% of it (19 px) on it.
      if (qualifications && availability) expect(availability.y - (qualifications.y + qualifications.height)).toBeGreaterThanOrEqual(19);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByText("No email on file")).toBeVisible();
    await expect(page.locator("#move-date")).toHaveCount(0);
    await page.getByRole("button", { name: "Edit Profile" }).click();
    await expect(page.locator("#move-date")).toBeVisible();
    let movePayload: unknown = null;
    await page.route(`**/api/technicians/${technician.id}/depot-assignments`, route => {
      movePayload = route.request().postDataJSON() as unknown;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
    });
    const moveDate = addCalendarDays(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()), 30);
    await page.locator("#move-date").fill("13/45/2026");
    await expect(page.getByText("Enter a real date as MM/DD/YYYY.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Schedule Depot Move" })).toBeDisabled();
    await page.locator("#move-date").fill(formatUsDate(moveDate).replaceAll("/", ""));
    await expect(page.locator("#move-date")).toHaveValue(formatUsDate(moveDate));
    await page.locator("#move-depot").selectOption(nextDepot.id);
    await page.getByRole("button", { name: "Schedule Depot Move" }).click();
    await expect(page.getByText("Depot assignment scheduled.")).toBeVisible();
    expect(movePayload).toEqual({ depotId: nextDepot.id, effectiveDate: moveDate });
    await page.locator("#profile-name").fill("Updated Fixture");
    await page.getByRole("button", { name: "Use color #dc2626" }).click();
    await page.getByRole("button", { name: "Save Changes" }).click();
    await expect(page.getByText("Profile saved.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("Updated Fixture").first()).toBeVisible();
    await expect(page.getByText("No email on file")).toBeVisible();
    const saved = await prisma.technician.findUniqueOrThrow({ where: { id: technician.id } });
    expect(saved.color).toBe("#dc2626");
    expect(saved.email).toBeNull();
    expect(saved.phone).toBeNull();

    await page.goto("/work-orders/schedule");
    await expect(page.locator("[data-technician-column]").filter({ hasText: "Updated Fixture" })).toHaveCSS("border-top-color", "rgb(220, 38, 38)");
    await page.goto("/technicians");

    await page.getByRole("button", { name: "Edit Profile" }).click();
    await page.getByRole("switch", { name: "Saturday" }).check();
    await page.getByLabel("Sat start").fill("10:00");
    await page.getByLabel("Sat end").click();
    await page.getByRole("option", { name: "2:00 PM", exact: true }).click();
    await page.getByRole("button", { name: "Save Weekly Availability" }).click();
    await expect(page.getByText("Weekly availability scheduled.")).toBeVisible();
    await page.reload();
    await expect(page.getByText(/replacement weekly schedule is pending/)).toBeVisible();
    await page.getByRole("button", { name: "Edit Profile" }).click();
    await expect(page.getByText(/Pending replacement starts/)).toBeVisible();
    await page.getByRole("switch", { name: "Sunday" }).check();
    await page.getByRole("button", { name: "Save Weekly Availability" }).click();
    await expect(page.getByText("Weekly availability scheduled.")).toBeVisible();
    const versions = await prisma.technicianAvailabilityVersion.findMany({ where: { technicianId: technician.id }, include: { days: true } });
    const effective = await templateDate();
    expect(versions).toHaveLength(2);
    const pending = versions.find(version => version.effectiveDate.toISOString().slice(0, 10) === effective);
    expect(pending?.days.find(day => day.dayOfWeek === 0)?.available).toBe(true);
    expect(pending?.days.find(day => day.dayOfWeek === 6)?.shiftStartMin).toBe(600);
  } finally {
    await prisma.technician.delete({ where: { id: technician.id } });
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.depot.delete({ where: { id: nextDepot.id } });
    await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});

test("profile phone formats as typed and an address edit sends a confirmed pin", async ({ page }) => {
  const metro = await prisma.metro.create({ data: { name: "Profile address metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Profile address dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Profile address depot", lat: 41.2, lng: -95.9,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "HOME", returnTo: "HOME" } } } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Address Fixture", color: "#2563eb", phone: "4025550100",
    homeAddressLine1: "1 Main St", homeAddressCity: "Omaha", homeAddressState: "NE", homeAddressPostalCode: "68102",
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } },
    homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
    availabilityVersions: initialAvailability(480, 1020) } });
  try {
    let patch: unknown = null;
    await page.route("http://localhost:8083/omaha.json", route => route.fulfill({ status: 503 }));
    await page.route("**/api/technicians/geocode", route => route.fulfill({ json: { candidates: [{ lat: 41.21, lng: -95.91, precision: "ROOFTOP" }] } }));
    await page.route(`**/api/technicians/${technician.id}`, route => {
      patch = route.request().postDataJSON() as unknown;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
    });
    await page.goto("/technicians");
    await page.getByRole("button", { name: "Edit Profile" }).click();
    await expect(page.getByLabel("Phone")).toHaveValue("(402) 555-0100");
    await expect(page.getByLabel("Street address")).toHaveValue("1 Main St");
    await expect(page.getByText("Saved home pin is on file")).toBeVisible();
    await page.getByLabel("Phone").fill("5125550142");
    await expect(page.getByLabel("Phone")).toHaveValue("(512) 555-0142");
    await page.getByLabel("Phone").fill("(512) 55");
    await expect(page.getByText("Enter a phone number with at least 7 digits.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save Changes" })).toBeDisabled();
    await page.getByLabel("Phone").fill("+1 512-555-0142");
    await expect(page.getByLabel("Phone")).toHaveValue("(512) 555-0142");
    await page.getByLabel("Street address").fill("2 Main St");
    await expect(page.getByRole("button", { name: "Save Changes" })).toBeDisabled();
    await expect(page.getByText("Review the located home pin")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save Changes" })).toBeEnabled();
    await page.getByRole("button", { name: "Save Changes" }).click();
    await expect(page.getByText("Profile saved.")).toBeVisible();
    expect(patch).toMatchObject({ phone: "(512) 555-0142", address: { line1: "2 Main St", city: "Omaha", state: "NE", postalCode: "68102" },
      confirmedPin: { lat: 41.21, lng: -95.91 }, manuallyConfirmed: false });
  } finally {
    await prisma.technician.delete({ where: { id: technician.id } });
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});

test("weekly edits reject malformed payloads and conflicts with an appointment", async ({ request }) => {
  const metro = await prisma.metro.create({ data: { name: "Profile conflict metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Conflict dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Conflict depot", lat: 41.2, lng: -95.9,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "HOME", returnTo: "HOME" } } } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Conflict Fixture", color: "#2563eb",
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } },
    homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020,
    availabilityVersions: initialAvailability(480, 1020) } });
  const missingWeek = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Missing week fixture", color: "#2563eb",
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } },
    homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020 } });
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: `PROFILE_${technician.id}`, name: "Profile fixture service", estDurationMin: 60 } });
  const customer = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName: "Profile", lastName: "Fixture", email: "profile@example.invalid", phone: "4025550123" } });
  const address = await prisma.address.create({ data: { customerId: customer.id, line1: "1 Main St", city: "Omaha", state: "NE", postalCode: "68102", lat: 41.2, lng: -95.9 } });
  const job = await prisma.job.create({ data: { customerId: customer.id, addressId: address.id, serviceId: service.id, durationMin: 60, status: "SCHEDULED" } });
  let date = await templateDate();
  while (new Date(`${date}T00:00:00Z`).getUTCDay() !== 1) date = addCalendarDays(date, 1);
  const start = new Date(localMidnightUtc(date, "America/Chicago").getTime() + 9 * 60 * 60 * 1000);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const appointment = await prisma.appointment.create({ data: { jobId: job.id, technicianId: technician.id,
    serviceDate: new Date(`${date}T00:00:00Z`), windowStart: start, windowEnd: end, plannedStart: start, plannedEnd: end, sequence: 0 } });
  try {
    const url = `/api/technicians/${technician.id}/standard-availability`;
    expect((await request.put(url, { data: { days: [] } })).status()).toBe(400);
    expect((await request.put(`/api/technicians/${missingWeek.id}/standard-availability`,
      { data: { days: initialAvailability(480, 1020).create.days.create } })).status()).toBe(409);
    const days = initialAvailability(480, 1020).create.days.create.map(day => day.dayOfWeek === 1
      ? { ...day, available: false, shiftStartMin: null, shiftEndMin: null } : day);
    const response = await request.put(url, { data: { days } });
    expect(response.status()).toBe(409);
    expect(await prisma.technicianAvailabilityVersion.count({ where: { technicianId: technician.id } })).toBe(1);
    // Booking holds live at the scheduler and are rechecked at confirm, so only appointments block the edit.
    await prisma.appointment.delete({ where: { id: appointment.id } });
    expect((await request.put(url, { data: { days } })).status()).toBe(200);
    expect(await prisma.technicianAvailabilityVersion.count({ where: { technicianId: technician.id } })).toBe(2);
  } finally {
    await prisma.appointment.deleteMany({ where: { id: appointment.id } });
    await prisma.job.delete({ where: { id: job.id } });
    await prisma.address.delete({ where: { id: address.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
    await prisma.serviceCatalog.delete({ where: { id: service.id } });
    await prisma.technician.delete({ where: { id: missingWeek.id } });
    await prisma.technician.delete({ where: { id: technician.id } });
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});

test("a weekly edit for a client without optimizer settings is refused, since its booking horizon is unknown", async ({ request }) => {
  const client = await prisma.client.create({ data: { id: `no-settings-${Date.now()}`, name: "No settings fixture" } });
  try {
    const response = await request.put("/api/technicians/no-such-technician/standard-availability",
      { headers: { Cookie: `wf_client=${client.id}` }, data: { days: initialAvailability(480, 1020).create.days.create } });
    expect(response.status()).toBe(409);
    expect(z.object({ error: z.string() }).parse(await response.json()).error).toMatch(/no optimizer settings/);
  } finally {
    await prisma.client.delete({ where: { id: client.id } });
  }
});

test("a technician is qualified for a whole reason code category from one chip, and for an uncategorized code on its own", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const metro = await prisma.metro.create({ data: { name: "Group UI metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Group dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Group depot", lat: 41.2, lng: -95.9,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "HOME", returnTo: "HOME" } } } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Group Fixture ${suffix}`, color: "#2563eb",
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } },
    homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020) } });
  const category = await prisma.reasonCodeCategory.create({ data: { clientId: DEFAULT_CLIENT_ID, name: `Fixture work ${suffix}`, color: "violet", sortOrder: 90 } });
  // Two codes of the category, whatever they start with, and one in none.
  const codes = await Promise.all(["Q1", "Z2"].map((code, index) => prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, categoryId: category.id,
    code: `${code}-${suffix}`, name: `Group fixture ${index === 0 ? "one" : "two"}`, estDurationMin: 30 } })));
  const loose = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: `Q3-${suffix}`, name: `Loose fixture ${suffix}`, estDurationMin: 30 } });
  const held = async () => (await prisma.technicianQualification.findMany({ where: { technicianId: technician.id }, select: { serviceId: true } }))
    .map(row => row.serviceId).sort();
  try {
    await page.goto("/technicians");
    await page.getByPlaceholder("Search technicians").fill(`Group Fixture ${suffix}`);
    await page.getByRole("button", { name: new RegExp(`Group Fixture ${suffix}`) }).click();
    const chip = page.locator(`[data-profile-qualifications] [data-group="Fixture work ${suffix}"]`), single = page.locator(`[data-profile-qualifications] [data-group="Loose fixture ${suffix}"]`);
    await expect(chip).toContainText(`Fixture work ${suffix}`);
    await expect(chip).toContainText("2 codes");
    await expect(chip).toHaveAttribute("aria-pressed", "false");
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(single).toHaveAttribute("aria-pressed", "false");
    expect(await held()).toEqual(codes.map(code => code.id).sort());
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "false");
    expect(await held()).toEqual([]);
    await single.click();
    await expect(single).toHaveAttribute("aria-pressed", "true");
    expect(await held()).toEqual([loose.id]);
  } finally {
    await prisma.technicianQualification.deleteMany({ where: { technicianId: technician.id } });
    await prisma.technician.delete({ where: { id: technician.id } });
    await prisma.serviceCatalog.deleteMany({ where: { id: { in: [...codes, loose].map(code => code.id) } } });
    await prisma.reasonCodeCategory.delete({ where: { id: category.id } });
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});

test("a new technician's hours are shown whole, with their AM and PM", async ({ page }) => {
  // The form opens only for a client with a branch.
  const metro = await prisma.metro.create({ data: { name: "Hours browser metro", timezone: "America/Chicago" } });
  const dealer = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Hours browser dealer" } });
  const depot = await prisma.depot.create({ data: { name: "Hours browser depot", metroId: metro.id, dealershipId: dealer.id, lat: 41.16, lng: -96.01 } });
  try {
    await page.goto("/technicians");
    await page.getByRole("button", { name: "+ Add Technician" }).click();
    for (const label of ["Mon start", "Mon end"]) {
      const room = await page.getByLabel(label, { exact: true }).evaluate(box => {
        const free = box.cloneNode();
        if (!(free instanceof HTMLInputElement) || box.parentElement === null) throw new Error("Not a time box");
        free.style.cssText = "position: absolute; width: auto; visibility: hidden";
        box.parentElement.append(free);
        const needed = free.getBoundingClientRect().width;
        free.remove();
        return box.getBoundingClientRect().width - needed;
      });
      expect(room, label).toBeGreaterThanOrEqual(0);
    }
  } finally {
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealer.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});
