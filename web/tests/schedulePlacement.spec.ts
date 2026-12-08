import { test, expect, type Page } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability } from "../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { placementPreview, placementPreviewRequest, placementSaveRequest, selectRequest, type PlacementPreview } from "../lib/contracts";
import { addCalendarDays, todayInTz } from "../lib/date";
import { mockBookingLocation } from "./bookingLocationFixture";
import { settledBox } from "./scheduleGrid";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

const DATE = "2026-10-05"; // a Monday; America/Chicago is UTC-5, so 15:00 UTC is 10 AM
const utc = (hour: number, minute = 0) => `${DATE}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;
const LOCAL_START_MINUTE = 8 * 60; // the timeline starts at the 8 AM shift start

type Fixture = { metroId: string; first: string; second: string; north: string; south: string; job: string; unlocated: string; cleanup: () => Promise<void> };

/**
 * Two technicians working 8 AM to 5 PM: the first has North (10 AM window) and South (1 PM window), the second has
 * none. Two jobs wait for the calendar: one located, one without coordinates.
 */
async function seed(): Promise<Fixture> {
  const metro = await prisma.metro.create({ data: { name: "Placement browser metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Placement browser dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Placement browser depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "DEPOT", returnTo: "HOME" } } } });
  const technician = (name: string, color: string) => prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name, color,
    homeLat: 41.3, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  const first = await technician("Place First Tech", "#dc2626");
  const second = await technician("Place Second Tech", "#059669");
  const service = await prisma.serviceCatalog.create({ data: { code: "UI_PLACE_TEST", name: "Softener install", estDurationMin: 60 } });
  const customer = async (lastName: string, located: boolean) => {
    const person = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName: "Place", lastName, email: `${lastName.toLowerCase()}@example.invalid`, phone: "4025550100" } });
    const address = await prisma.address.create({ data: { customerId: person.id, line1: `1 ${lastName} St`, city: "Omaha", state: "NE", postalCode: "68102",
      lat: located ? 41.27 : null, lng: located ? -95.9 : null, geocodePrecision: located ? "ROOFTOP" : null } });
    return { person, address };
  };
  const visit = async (lastName: string, sequence: number, hour: number) => {
    const { person, address } = await customer(lastName, true);
    const job = await prisma.job.create({ data: { customerId: person.id, addressId: address.id, serviceId: service.id, durationMin: 45, status: "SCHEDULED" } });
    const appointment = await prisma.appointment.create({ data: { jobId: job.id, technicianId: first.id, serviceDate: new Date(`${DATE}T00:00:00Z`),
      windowStart: new Date(utc(hour)), windowEnd: new Date(utc(hour + 2)), plannedStart: new Date(utc(hour, 15)), plannedEnd: new Date(utc(hour + 1)), sequence } });
    return { person, address, job, appointment };
  };
  const pending = async (lastName: string, located: boolean) => {
    const { person, address } = await customer(lastName, located);
    const job = await prisma.job.create({ data: { customerId: person.id, addressId: address.id, serviceId: service.id, durationMin: 60, status: "PENDING" } });
    return { person, address, job };
  };
  const north = await visit("North", 0, 15);
  const south = await visit("South", 1, 18);
  const waiting = await pending("Waiting", true);
  const unlocated = await pending("Unlocated", false);
  return { metroId: metro.id, first: first.id, second: second.id, north: north.appointment.id, south: south.appointment.id,
    job: waiting.job.id, unlocated: unlocated.job.id, cleanup: async () => {
      for (const item of [north, south]) await prisma.appointment.delete({ where: { id: item.appointment.id } });
      for (const item of [north, south, waiting, unlocated]) {
        await prisma.job.delete({ where: { id: item.job.id } });
        await prisma.address.delete({ where: { id: item.address.id } }); await prisma.customer.delete({ where: { id: item.person.id } });
      }
      await prisma.serviceCatalog.delete({ where: { id: service.id } });
      // A real undo locks the days it writes, which leaves their schedule_day rows behind.
      await prisma.scheduleDay.deleteMany({ where: { technicianId: { in: [first.id, second.id] } } });
      await prisma.technician.deleteMany({ where: { id: { in: [first.id, second.id] } } });
      await prisma.depot.delete({ where: { id: depot.id } }); await prisma.dealership.delete({ where: { id: dealership.id } });
      await prisma.metro.delete({ where: { id: metro.id } });
    } };
}

const totals = (driveMinutes: number, costCents: number) => ({ driveMinutes, meters: driveMinutes * 1000, paidMinutes: 480, costCents, bufferSeconds: 0 });
const leg = (minutes: number) => ({ seconds: minutes * 50, meters: minutes * 900, bufferedMinutes: minutes });
const start = (hour: number, minute: number, timed: ReturnType<typeof totals>, windowHour = hour, keepsWindow?: boolean) => ({ plannedStart: utc(hour, minute),
  window: { start: utc(windowHour), end: utc(windowHour + 2) }, timed, ...(keepsWindow === undefined ? {} : { keepsWindow }) });
const gap = (after: string | undefined, before: string | undefined, added: number, starts: ReturnType<typeof start>[], replaced = true) => ({
  ...(after === undefined ? {} : { afterAppointmentId: after }), ...(before === undefined ? {} : { beforeAppointmentId: before }), routable: true,
  toJob: leg(added), fromJob: leg(8), ...(replaced ? { replaced: leg(8) } : {}), addedSeconds: added * 50, addedMeters: added * 900, addedBufferedMinutes: added, starts });

/** The week's answer for the waiting job: nothing fits before North, two starts between North and South, one after South, one on the second route. */
function jobPreview(fixture: Fixture): PlacementPreview {
  return placementPreview.parse({ original: null, job: { id: fixture.job, durationMinutes: 60 }, answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
    { technicianId: fixture.first, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(60, 15000), gaps: [
      gap(undefined, fixture.north, 20, []),
      gap(fixture.north, fixture.south, 6, [start(16, 30, totals(66, 15900), 16), start(17, 0, totals(66, 16000), 17)]),
      gap(fixture.south, undefined, 12, [start(19, 30, totals(72, 16500), 19)])] },
    { technicianId: fixture.second, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(0, 0), gaps: [
      gap(undefined, undefined, 30, [start(14, 0, totals(30, 9000), 14)], false)] },
  ] } });
}

/** The week's answer for moving South: its own place after North keeps its 1 PM window; the second route keeps it at 1 PM or changes it at 3:30 PM. */
function movePreview(fixture: Fixture): PlacementPreview {
  return placementPreview.parse({ job: { id: fixture.south, durationMinutes: 45 },
    original: { appointmentId: fixture.south, technicianId: fixture.first, serviceDate: DATE, window: { start: utc(18), end: utc(20) },
      plannedStart: utc(18, 15), afterAppointmentId: fixture.north },
    answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
      { technicianId: fixture.first, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(40, 11000), gaps: [
        gap(undefined, fixture.north, 25, []),
        gap(fixture.north, undefined, 14, [start(18, 0, totals(54, 13500), 18, true), start(18, 30, totals(54, 13600), 18, true)])] },
      { technicianId: fixture.second, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(0, 0), gaps: [
        gap(undefined, undefined, 9, [start(18, 0, totals(9, 2200), 18, true), start(20, 30, totals(9, 2400), 20, false)], false)] },
    ] } });
}

/** A booking search that found nothing, the booking service's answer unless a test gives offers. */
const NOTHING_FOUND = { status: 200, body: { jobId: "set-by-test", offers: [],
  search: { outcome: "NO_CANDIDATE_FOUND", prescribedSearchCompleted: true, elapsedMs: 40, retryable: false } } };

/**
 * Answers the preview with `preview`, the save with `saved` and the booking search with `offers`, keeping every body
 * sent to each. Booking an offer answers as the portal does; releasing held times answers success.
 */
async function mockPlacement(page: Page, preview: PlacementPreview, saved: { status: number; body: unknown },
  offers: { status: number; body: unknown } = NOTHING_FOUND) {
  const previews: unknown[] = [], saves: unknown[] = [], searches: unknown[] = [], books: unknown[] = [], releases: unknown[] = [];
  await page.route("**/api/book/refresh", async route => {
    searches.push(route.request().postDataJSON());
    await route.fulfill({ status: offers.status, contentType: "application/json", body: JSON.stringify(offers.body) });
  });
  await page.route("**/api/book/select", async route => {
    const body = selectRequest.parse(route.request().postDataJSON());
    books.push(body);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ appointmentId: body.jobId,
      windowStart: utc(15), windowEnd: utc(17), holdId: "hold-1", expiresAt: new Date(Date.now() + 300_000).toISOString() }) });
  });
  await page.route("**/api/book/release", async route => {
    releases.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
  });
  await page.route("**/api/schedule/placement", async route => {
    previews.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(preview) });
  });
  await page.route("**/api/schedule/placement/save", async route => {
    saves.push(route.request().postDataJSON());
    await route.fulfill({ status: saved.status, contentType: "application/json", body: JSON.stringify(saved.body) });
  });
  return { previews, saves, searches, books, releases };
}

const grid = (page: Page) => page.locator('[data-schedule-view="day"]');
const panel = (page: Page) => page.getByRole("complementary", { name: "Place a job" });
const cell = (page: Page, technicianId: string) => grid(page).locator(`[data-drop-technician="${technicianId}"][data-drop-date="${DATE}"]`);
const marker = (page: Page, technicianId: string, after: string | undefined, before: string | undefined) =>
  grid(page).locator(`[data-gap-key="${technicianId}|${DATE}|${after ?? "start"}|${before ?? "end"}"]`);

/** The hour height the day grid chose to fit its space. */
async function hourPx(page: Page): Promise<number> {
  const value = Number(await grid(page).getAttribute("data-hour-px"));
  if (!Number.isFinite(value) || value <= 0) throw new Error("The day grid gives no hour height");
  return value;
}

/** Moves the pressed pointer over a technician's timeline at a local minute of the day. */
async function pointAt(page: Page, technicianId: string, localMinute: number, steps = 6) {
  const target = await settledBox(page, cell(page, technicianId));
  await page.mouse.move(target.x + target.width / 2, target.y + ((localMinute - LOCAL_START_MINUTE) / 60) * await hourPx(page), { steps });
}

/** A real mouse drag from a card to a technician's timeline at a local minute of the day. */
async function dragTo(page: Page, from: ReturnType<Page["locator"]>, technicianId: string, localMinute: number) {
  const source = await settledBox(page, from);
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await pointAt(page, technicianId, localMinute, 12);
  await page.mouse.up();
}

test.describe("placing and moving on the schedule", () => {
  let fixture: Fixture;
  test.beforeEach(async ({ page }) => {
    fixture = await seed();
    await page.setViewportSize({ width: 1600, height: 1400 });
  });
  test.afterEach(async () => { await fixture.cleanup(); });

  test("a waiting job is placed from one preview: every gap shows its drive, and the chosen start is saved", async ({ page }) => {
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(panel(page).locator(`[data-job-id="${fixture.unlocated}"]`)).toBeDisabled();
    await expect(panel(page).locator(`[data-job-id="${fixture.unlocated}"]`)).toContainText("Needs its pin confirmed");
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();

    // The cheapest gap is recommended; every other gap is said against it.
    await expect(marker(page, fixture.first, fixture.north, fixture.south)).toHaveText("Best, +6 min drive");
    await expect(marker(page, fixture.first, fixture.north, fixture.south)).toHaveAttribute("data-gap-best", "true");
    // A place where no start fits is not marked at all; dropping there still says why.
    await expect(marker(page, fixture.first, undefined, fixture.north)).toHaveCount(0);
    await expect(marker(page, fixture.second, undefined, undefined)).toHaveText("+24 min vs best");
    await expect(marker(page, fixture.first, fixture.south, undefined)).toHaveText("+6 min vs best");
    // The four best arrival windows to offer, the recommendation first, each with its added driving.
    const options = panel(page).getByRole("list", { name: "Places to choose" }).getByRole("button");
    await expect(options).toHaveCount(4);
    await expect(options.nth(0)).toContainText("11:00 AM to 1:00 PM");
    await expect(options.nth(0)).toContainText("Mon, Oct 5, Place First Tech, from 11:30 AM");
    await expect(options.nth(0)).toHaveAttribute("data-option-best", "true");
    await expect(options.nth(0)).toContainText("+6 min");
    await expect(options.nth(1)).toContainText("12:00 PM to 2:00 PM");
    await expect(options.nth(2)).toContainText("2:00 PM to 4:00 PM");
    await expect(options.nth(2)).toContainText("+12 min");
    await expect(options.nth(3)).toContainText("9:00 AM to 11:00 AM");
    await expect(options.nth(3)).toContainText("Place Second Tech");
    await expect(options.nth(3)).toContainText("+30 min");
    expect(sent.previews).toHaveLength(1);
    expect(placementPreviewRequest.parse(sent.previews[0])).toEqual({ metroId: fixture.metroId, monday: DATE, jobId: fixture.job,
      timedDates: [DATE], withRestOfWeek: true });

    // Hovering and choosing are worked out on the page: no further preview is asked for.
    // The selected job opens on the recommended place, ready to save.
    await expect(options.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(panel(page).getByRole("radio", { name: "11:30 AM" })).toBeChecked();
    await expect(panel(page).locator("[data-placement-state]")).toHaveAttribute("data-placement-state", "NEW");
    // Another option, a start chip and a place on the calendar all choose the same way, and the list follows.
    await options.nth(1).click();
    await expect(options.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(panel(page).getByRole("radio", { name: "12:00 PM" })).toBeChecked();
    await expect(grid(page).locator('[data-placement-ghost="NEW"]')).toBeVisible();
    await expect(grid(page).locator('[data-placement-ghost="NEW"]')).toContainText("6 min there");
    await marker(page, fixture.first, fixture.south, undefined).click();
    await expect(options.nth(2)).toHaveAttribute("aria-pressed", "true");
    await expect(panel(page).getByRole("radio", { name: "11:30 AM" })).toHaveCount(0);
    await options.nth(0).click();
    await panel(page).getByRole("radio", { name: "12:00 PM" }).check();
    await expect(options.nth(1)).toHaveAttribute("aria-pressed", "true");
    expect(sent.previews).toHaveLength(1);

    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("is on the calendar");
    expect(placementSaveRequest.parse(sent.saves[0])).toEqual({ metroId: fixture.metroId, jobId: fixture.job, acknowledged: false, sameDayAcknowledged: false,
      spot: { technicianId: fixture.first, serviceDate: DATE, afterAppointmentId: fixture.north, beforeAppointmentId: fixture.south }, plannedStart: utc(17) });
  });

  test("a place on today ranks after later days, warns that the route is out, and Save waits for the dispatcher's word", async ({ page }) => {
    const today = todayInTz("America/Chicago"), tomorrow = addCalendarDays(today, 1);
    const on = (date: string, hour: number) => `${date}T${String(hour).padStart(2, "0")}:00:00.000Z`;
    const startOn = (date: string, hour: number) => ({ plannedStart: on(date, hour), window: { start: on(date, hour), end: on(date, hour + 2) }, timed: totals(30, 9000) });
    const free = (date: string, added: number, hour: number) => ({ technicianId: fixture.second, serviceDate: date, holdsAsGiven: true, qualified: true,
      asGiven: totals(0, 0), gaps: [gap(undefined, undefined, added, [startOn(date, hour)], false)] });
    // Today's place is the cheaper one; it still comes after tomorrow's, which is what a click opens on.
    const preview = placementPreview.parse({ original: null, job: { id: fixture.job, durationMinutes: 60 }, answer: { routingIdentity: "omaha",
      skippedTechnicianDays: [], technicianDays: [free(today, 5, 21), free(tomorrow, 20, 15)] } });
    const sent = await mockPlacement(page, preview, { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-today" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${today}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();

    const options = panel(page).getByRole("list", { name: "Places to choose" }).getByRole("button");
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toHaveAttribute("data-option-best", "true");
    await expect(options.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(options.nth(0)).toContainText("+20 min");
    await expect(panel(page).locator("[data-same-day-warning]")).toHaveCount(0);

    await options.nth(1).click();
    const warning = panel(page).locator("[data-same-day-warning]");
    await expect(warning).toContainText("This is today. The route is already out: contact the technician before saving.");
    const save = panel(page).getByRole("button", { name: "Save" });
    await expect(save).toBeDisabled();
    await warning.getByRole("checkbox").check();
    await expect(save).toBeEnabled();
    // Choosing another place takes the word back: it was given for today's place only.
    await options.nth(0).click();
    await options.nth(1).click();
    await expect(warning.getByRole("checkbox")).not.toBeChecked();
    await warning.getByRole("checkbox").check();
    await save.click();
    await expect(page.locator("[data-placement-saved]")).toContainText("is on the calendar");
    expect(placementSaveRequest.parse(sent.saves[0])).toMatchObject({ jobId: fixture.job, sameDayAcknowledged: true, spot: { serviceDate: today } });
  });

  test("a waiting job opens with the booking service's recommended times beside the places by hand; booking one opens its day", async ({ page }) => {
    const next = addCalendarDays(DATE, 1), held = new Date(Date.now() + 300_000).toISOString();
    const at = (hour: number) => `${next}T${String(hour).padStart(2, "0")}:00:00.000Z`;
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: {} }, { status: 200, body: { jobId: fixture.job,
      offers: [{ offerId: "offer-1", date: next, windowStart: at(15), windowEnd: at(17), expiresAt: held },
        { offerId: "offer-2", date: next, windowStart: at(19), windowEnd: at(21), expiresAt: held }],
      search: { outcome: "AVAILABLE", prescribedSearchCompleted: true, elapsedMs: 120, retryable: false } } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();

    // Both answers are asked for at once: the booking search under the dealer's settings, and every place by hand.
    const recommended = panel(page).getByRole("list", { name: "Recommended times" }).getByRole("listitem");
    await expect(recommended).toHaveCount(2);
    await expect(recommended.nth(0)).toContainText("10:00 AM to 12:00 PM");
    await expect(recommended.nth(0)).toContainText("Tue, Oct 6, held for 4:");
    await expect(panel(page).getByRole("list", { name: "Places to choose" }).getByRole("button")).toHaveCount(4);
    expect(sent.searches).toEqual([{ jobId: fixture.job }]);
    expect(sent.previews).toHaveLength(1);

    await recommended.nth(1).getByRole("button", { name: "Book" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("Booked: Place Waiting, Softener install, Tue, Oct 6, 2:00 PM to 4:00 PM.");
    await expect(page.locator(`[data-schedule-date="${next}"]`)).toBeVisible();
    await expect(panel(page).getByRole("heading", { name: "Place Waiting, Softener install" })).toHaveCount(0);
    expect(sent.books).toEqual([{ jobId: fixture.job, offerId: "offer-2" }]);
    // Booking used its hold; nothing is released and nothing was saved by hand.
    expect(sent.releases).toHaveLength(0);
    expect(sent.saves).toHaveLength(0);
  });

  test("the held times are given back when the card is cancelled, and when the job is placed by hand", async ({ page }) => {
    const next = addCalendarDays(DATE, 1), held = new Date(Date.now() + 300_000).toISOString();
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-2" } },
      { status: 200, body: { jobId: fixture.job, offers: [{ offerId: "offer-1", date: next, windowStart: `${next}T15:00:00.000Z`, windowEnd: `${next}T17:00:00.000Z`,
        expiresAt: held }], search: { outcome: "AVAILABLE", prescribedSearchCompleted: true, elapsedMs: 120, retryable: false } } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const recommended = panel(page).getByRole("list", { name: "Recommended times" }).getByRole("listitem");

    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(recommended).toHaveCount(1);
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => sent.releases).toEqual([{ jobId: fixture.job, offerId: "offer-1" }]);

    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(recommended).toHaveCount(1);
    expect(sent.searches).toHaveLength(2);
    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("is on the calendar");
    await expect.poll(() => sent.releases).toHaveLength(2);
    expect(sent.books).toHaveLength(0);
  });

  test("a booking search that finds nothing says so, and the job is still placed by hand", async ({ page }) => {
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-3" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(panel(page).locator('[data-recommended-times="ready"]'))
      .toContainText("The booking service found no time within the dealer's booking horizon. Place it yourself below.");
    await expect(panel(page).getByRole("list", { name: "Recommended times" })).toHaveCount(0);
    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("is on the calendar");
    // Nothing was held, so nothing is given back.
    expect(sent.releases).toHaveLength(0);
  });

  test("a booking search that fails says why and can be run again", async ({ page }) => {
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: {} },
      { status: 503, body: { error: "Online booking is not connected for this client." } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    const section = panel(page).locator('[data-recommended-times="failed"]');
    await expect(section).toContainText("Online booking is not connected for this client.");
    await expect(panel(page).getByRole("list", { name: "Places to choose" }).getByRole("button")).toHaveCount(4);
    await section.getByRole("button", { name: "Search again" }).click();
    await expect.poll(() => sent.searches).toHaveLength(2);
  });

  test("a Place on calendar link opens on its answer: the request it starts as the page mounts is not cancelled", async ({ page }) => {
    // The dev server runs React's Strict Mode, which rehearses an unmount straight after mounting. The placement this
    // link starts is asked in a mount effect, so a cleanup that cancelled requests on that rehearsal left it loading.
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: {} });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}&placeJob=${fixture.job}`);
    await expect(panel(page).getByRole("radio", { name: "11:30 AM" })).toBeChecked();
    await expect(panel(page).getByRole("list", { name: "Places to choose" }).getByRole("button")).toHaveCount(4);
    expect(sent.previews).toHaveLength(1);
  });

  test("clicking a visit asks once for every place it could go and lists the best ones, moving nothing until one is picked", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    // A click straight after the page loads can land while the grid is still hydrating, and the visit it opens is lost;
    // the grid fits its hours only once hydrated, so waiting for it to settle means its handlers are attached.
    const south = grid(page).locator(`[data-appointment-id="${fixture.south}"]`);
    await settledBox(page, south);
    await south.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(panel(page)).toContainText("Promised Mon, Oct 5, 1:00 PM to 3:00 PM");
    // Places that keep the promised window, one start each: the second route first, then where it is now.
    const options = panel(page).getByRole("list", { name: "Places to choose" }).getByRole("button");
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toContainText("Place Second Tech, 1:00 PM");
    await expect(options.nth(0)).toContainText("+9 min");
    await expect(options.nth(1)).toContainText("Place First Tech, 1:00 PM");
    await expect(options.nth(1)).toContainText("where it is now");
    expect(placementPreviewRequest.parse(sent.previews[0])).toEqual({ metroId: fixture.metroId, monday: DATE, appointmentId: fixture.south,
      timedDates: [DATE], withRestOfWeek: true });
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);

    await options.nth(0).click();
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    // A start that is not among the options is listed above them as the pick.
    await options.nth(1).click();
    await panel(page).getByRole("radio", { name: "1:30 PM" }).check();
    await expect(options).toHaveCount(3);
    await expect(options.nth(0)).toContainText("Your pick");
    await expect(options.nth(0)).toHaveAttribute("aria-pressed", "true");
    // The visit's details are a click away.
    await panel(page).getByRole("button", { name: "Details" }).click();
    await expect(page.getByRole("dialog")).toContainText("Appointment details");
    expect(sent.previews).toHaveLength(1);
  });

  test("the preview is asked as a visit is pressed, and the click it becomes takes that answer over", async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const previews: unknown[] = [];
    await page.route("**/api/schedule/placement", async route => {
      previews.push(route.request().postDataJSON());
      await held;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(movePreview(fixture)) });
    });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const box = await settledBox(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`));
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // Asked before the button comes up, and nothing is shown for a press alone.
    await expect.poll(() => previews.length).toBe(1);
    await expect(panel(page)).not.toContainText("Moving");
    await page.mouse.up();
    await expect(panel(page)).toContainText("Moving");
    await expect(panel(page)).toContainText("Finding the best times this week");
    release();
    await expect(panel(page).getByRole("list", { name: "Places to choose" }).getByRole("button")).toHaveCount(2);
    expect(previews).toHaveLength(1);
  });

  test("paging to another day while placing asks for that day's timed stops alone, once, and joins them in", async ({ page }) => {
    const NEXT = "2026-10-06";
    const previews: Array<Record<string, unknown>> = [];
    const week = jobPreview(fixture);
    // The day paged to: the second route is empty and takes the job at 9 AM.
    const nextDay = placementPreview.parse({ ...week, answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
      { technicianId: fixture.second, serviceDate: NEXT, holdsAsGiven: true, qualified: true, asGiven: totals(0, 0), stops: [], gaps: [
        gap(undefined, undefined, 30, [{ ...start(14, 0, totals(30, 9000), 14), plannedStart: `${NEXT}T14:00:00.000Z`,
          window: { start: `${NEXT}T14:00:00.000Z`, end: `${NEXT}T16:00:00.000Z` } }], false)] }] } });
    await page.route("**/api/schedule/placement", async route => {
      const body = placementPreviewRequest.parse(route.request().postDataJSON());
      previews.push(body);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body.withRestOfWeek ? week : nextDay) });
    });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(marker(page, fixture.first, fixture.north, fixture.south)).toBeVisible();
    expect(previews).toEqual([expect.objectContaining({ timedDates: [DATE], withRestOfWeek: true })]);

    await page.getByRole("button", { name: "Next day" }).click();
    const nextMarker = grid(page).locator(`[data-gap-key="${fixture.second}|${NEXT}|start|end"]`);
    await expect(nextMarker).toBeVisible();
    expect(previews).toHaveLength(2);
    expect(previews[1]).toMatchObject({ monday: DATE, jobId: fixture.job, timedDates: [NEXT], withRestOfWeek: false });
    // The rest of the week is kept: back on the first day, its places are still there and nothing is asked.
    await page.getByRole("button", { name: "Previous day" }).click();
    await expect(marker(page, fixture.first, fixture.north, fixture.south)).toBeVisible();
    await page.getByRole("button", { name: "Next day" }).click();
    await expect(nextMarker).toBeVisible();
    expect(previews).toHaveLength(2);
  });

  test("dragging a visit to another technician inside its window compares it with where it was, and saves without acknowledgement", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 13 * 60 + 5);
    await expect(panel(page).locator("[data-placement-state]")).toHaveAttribute("data-placement-state", "KEEPS_PROMISE");
    await expect(panel(page).locator("[data-placement-comparison]")).toHaveAttribute("data-placement-comparison", "NEW");
    await expect(panel(page)).toContainText("The new assignment is better: with the move, the routes drive 5 minutes less");
    await expect(panel(page).getByRole("alert")).toHaveCount(0);
    expect(placementPreviewRequest.parse(sent.previews[0])).toEqual({ metroId: fixture.metroId, monday: DATE, appointmentId: fixture.south,
      timedDates: [DATE], withRestOfWeek: true });
    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("moved");
    expect(placementSaveRequest.parse(sent.saves[0])).toMatchObject({ appointmentId: fixture.south, acknowledged: false, plannedStart: utc(18) });
  });

  test("while dragging, the place a drop would land is drawn under the pointer, worked out without asking again", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const source = await settledBox(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`));
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();

    // Inside the promised window on the second route: the nearest start, and the drive against the recommendation.
    await pointAt(page, fixture.second, 13 * 60 + 5);
    const hover = cell(page, fixture.second).locator("[data-hover-ghost]");
    await expect(hover).toHaveAttribute("data-hover-ghost", "KEEPS_PROMISE");
    await expect(hover).toContainText("1:00 PM: Best, +9 min drive");
    // Later the same route only offers a start outside the window, which is said on the preview.
    await pointAt(page, fixture.second, 15 * 60 + 30);
    await expect(hover).toHaveAttribute("data-hover-ghost", "CHANGES_PROMISE");
    await expect(hover).toContainText("3:30 PM: Best, +9 min drive, changes the promised window");
    // Before North on the first route nothing fits: the preview turns into the problem it would be.
    await pointAt(page, fixture.first, 9 * 60);
    await expect(cell(page, fixture.first).locator("[data-hover-ghost]")).toHaveAttribute("data-hover-ghost", "CANNOT_HOLD");
    await expect(cell(page, fixture.first).locator("[data-hover-ghost]")).toContainText("No start fits here");
    await expect(hover).toHaveCount(0);
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    expect(sent.previews).toHaveLength(1);

    // Dropping where the preview was keeps it as the chosen place.
    await pointAt(page, fixture.second, 13 * 60 + 5);
    await page.mouse.up();
    await expect(grid(page).locator("[data-hover-ghost]")).toHaveCount(0);
    await expect(cell(page, fixture.second).locator('[data-placement-ghost="KEEPS_PROMISE"]')).toBeVisible();
    await expect(panel(page).getByRole("radio", { name: "1:00 PM" })).toBeChecked();
    expect(sent.previews).toHaveLength(1);
  });

  test("a moved visit can be picked up again and again until Cancel, its legs and its neighbors' taken from the one answer", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    const leg = (minutes: number) => ({ seconds: minutes * 50, meters: minutes * 900, minutes });
    // Drive, then lunch: each visit is drawn with the drive out of it.
    await page.route(url => url.pathname === "/api/schedule/drive", route => route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ serviceDate: DATE, lunchOrder: "DRIVE_THEN_LUNCH", skipped: [], technicians: [
        { technicianId: fixture.first, departure: "DEPOT", returnTo: "HOME", segments: [{ appointmentIds: [fixture.north, fixture.south], legs: [leg(17), leg(12), leg(15)] }], lunch: null, unheld: null },
        { technicianId: fixture.second, departure: "DEPOT", returnTo: "DEPOT", segments: [], lunch: null, unheld: null }] }) }));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const northAfter = cell(page, fixture.first).locator(`[data-appointment-id="${fixture.north}"] [data-drive="after"]`);
    await expect(northAfter).toHaveAttribute("title", "12 min to next stop");

    // First move, to the second route's empty day: it drives from that route's depot and back to it.
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 13 * 60 + 5);
    const onSecond = cell(page, fixture.second).locator("[data-placement-ghost]");
    await expect(onSecond).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    await expect(onSecond.locator('[data-drive="before"]')).toHaveText("9 min from depot");
    await expect(onSecond.locator('[data-drive="after"]')).toHaveText("8 min to depot");
    // South has left the first route: North now drives home, and South's old place is drawn without its legs.
    await expect(northAfter).toHaveAttribute("title", "8 min to home");
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"] [data-drive]`)).toHaveCount(0);
    // The first route's header says what the move does to its driving: 17 + 12 + 15 becomes 17 + 8.
    await expect(grid(page).locator(`[data-technician-column="${fixture.first}"] [data-technician-drive-change]`)).toHaveText("-19 min with this place");

    // Second move: the preview itself is picked up and dropped back after North at 1:30 PM.
    await dragTo(page, onSecond, fixture.first, 13 * 60 + 30);
    const onFirst = cell(page, fixture.first).locator("[data-placement-ghost]");
    await expect(onFirst).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    await expect(panel(page).getByRole("radio", { name: "1:30 PM" })).toBeChecked();
    await expect(northAfter).toHaveAttribute("title", "14 min to next stop");
    await expect(onFirst.locator('[data-drive="before"]')).toHaveCount(0);
    await expect(onFirst.locator('[data-drive="after"]')).toHaveText("8 min to home");
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toHaveCount(0);

    // Third move, outside the promised window: the violation comes back, and still nothing is asked again.
    await dragTo(page, onFirst, fixture.second, 15 * 60 + 30);
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toHaveAttribute("data-placement-ghost", "CHANGES_PROMISE");
    await expect(panel(page).getByRole("alert").filter({ hasText: "Dealership policy violation" })).toBeVisible();
    expect(sent.previews).toHaveLength(1);

    // Cancel puts every leg back as it is booked and saves nothing.
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    await expect(northAfter).toHaveAttribute("title", "12 min to next stop");
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"] [data-drive="after"]`)).toHaveAttribute("title", "15 min to home");
    expect(sent.saves).toHaveLength(0);
  });

  test("the preview moves every later visit to the time the scheduler gave it, from the one answer, and Cancel puts them back", async ({ page }) => {
    // The job's answer with timed stops: at 11:30 AM South keeps 1:15 PM; at 12:00 PM it is pushed to 1:30 PM.
    const stop = (appointmentId: string, sequence: number, from: [number, number], to: [number, number]) =>
      ({ appointmentId, sequence, plannedStart: utc(...from), plannedEnd: utc(...to) });
    const timed = placementPreview.parse({ original: null, job: { id: fixture.job, durationMinutes: 60 }, answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
      { technicianId: fixture.first, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(60, 15000), gaps: [
        { ...gap(fixture.north, fixture.south, 6, []), starts: [
          { ...start(16, 30, totals(66, 15900), 16), stops: [stop(fixture.north, 0, [15, 15], [16, 0]), stop(fixture.job, 1, [16, 30], [17, 30]), stop(fixture.south, 2, [18, 15], [19, 0])] },
          { ...start(17, 0, totals(66, 16000), 17), stops: [stop(fixture.north, 0, [15, 15], [16, 0]), stop(fixture.job, 1, [17, 0], [18, 0]), stop(fixture.south, 2, [18, 30], [19, 15])] }] }] },
    ] } });
    const sent = await mockPlacement(page, timed, { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`);
    await expect(south).toContainText("1:15 PM - 2:00 PM");

    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await marker(page, fixture.first, fixture.north, fixture.south).click();
    await expect(panel(page).getByRole("radio", { name: "11:30 AM" })).toBeChecked();
    await expect(south).not.toHaveAttribute("data-retimed");
    await expect(south).toContainText("1:15 PM - 2:00 PM");

    await panel(page).getByRole("radio", { name: "12:00 PM" }).check();
    await expect(south).toHaveAttribute("data-retimed", "true");
    await expect(south).toContainText("1:30 PM - 2:15 PM");
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.north}"]`)).not.toHaveAttribute("data-retimed");
    expect(sent.previews).toHaveLength(1);

    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(south).not.toHaveAttribute("data-retimed");
    await expect(south).toContainText("1:15 PM - 2:00 PM");
    expect(sent.saves).toHaveLength(0);
  });

  test("while dragging, the card is in hand, the other visits dim and stay put, and they move only once it is dropped", async ({ page }) => {
    // The same timed answer: a drop at 12:00 PM pushes South from 1:15 PM to 1:30 PM.
    const stop = (appointmentId: string, sequence: number, from: [number, number], to: [number, number]) =>
      ({ appointmentId, sequence, plannedStart: utc(...from), plannedEnd: utc(...to) });
    const timed = placementPreview.parse({ original: null, job: { id: fixture.job, durationMinutes: 60 }, answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
      { technicianId: fixture.first, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(60, 15000), gaps: [
        { ...gap(fixture.north, fixture.south, 6, []), starts: [
          { ...start(16, 30, totals(66, 15900), 16), stops: [stop(fixture.north, 0, [15, 15], [16, 0]), stop(fixture.job, 1, [16, 30], [17, 30]), stop(fixture.south, 2, [18, 15], [19, 0])] },
          { ...start(17, 0, totals(66, 16000), 17), stops: [stop(fixture.north, 0, [15, 15], [16, 0]), stop(fixture.job, 1, [17, 0], [18, 0]), stop(fixture.south, 2, [18, 30], [19, 15])] }] }] },
    ] } });
    await mockPlacement(page, timed, { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`);
    const hand = page.locator("[data-hand-card]");
    await expect(south).toContainText("1:15 PM - 2:00 PM");
    await expect(south).toHaveCSS("opacity", "1");

    const source = await settledBox(page, panel(page).locator(`[data-job-id="${fixture.job}"]`));
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await pointAt(page, fixture.first, 12 * 60);
    await expect(cell(page, fixture.first).locator("[data-hover-ghost]")).toContainText("12:00 PM");
    await expect(hand).toBeVisible();
    await expect(hand).toContainText("To ");
    // The place under the pointer would push South later, but it stays where it is booked, a little faded, until the drop.
    await expect(south).toHaveCSS("opacity", "0.6");
    await expect(south).not.toHaveAttribute("data-retimed");
    await expect(south).toContainText("1:15 PM - 2:00 PM");

    await page.mouse.up();
    await expect(hand).toHaveCount(0);
    await expect(south).toHaveCSS("opacity", "1");
    await expect(south).toHaveAttribute("data-retimed", "true");
    await expect(south).toContainText("1:30 PM - 2:15 PM");
  });

  test("a move to another arrival window is a policy violation that saves only once acknowledged", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "CHANGES_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 15 * 60 + 30);
    const violation = panel(page).getByRole("alert").filter({ hasText: "Dealership policy violation" });
    await expect(violation).toContainText("from Mon, Oct 5, 1:00 PM to 3:00 PM to Mon, Oct 5, 3:00 PM to 5:00 PM");
    await expect(grid(page).locator('[data-placement-ghost="CHANGES_PROMISE"]')).toBeVisible();
    const save = panel(page).getByRole("button", { name: "Save" });
    await expect(save).toBeDisabled();
    await violation.getByRole("checkbox").check();
    await save.click();
    await expect(page.locator("[data-placement-saved]")).toContainText("changed promise was recorded");
    expect(placementSaveRequest.parse(sent.saves[0])).toMatchObject({ appointmentId: fixture.south, acknowledged: true, plannedStart: utc(20, 30) });
  });

  test("a save the schedule overtook is explained, and the visit stays where it was", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 409, body: { error: "That place no longer fits. The schedule changed since the preview; preview it again." } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 13 * 60 + 5);
    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(panel(page).getByRole("alert")).toContainText("That place no longer fits.");
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
  });

  test("a new work order from the form is placed like a waiting one, with its recommended times asked for", async ({ page }) => {
    const created: unknown[] = [];
    await mockBookingLocation(page);
    await page.route("**/api/schedule/placement/job", async route => {
      created.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobId: fixture.job, followUp: false }) });
    });
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).getByRole("button", { name: "New work order" }).click();
    const form = page.getByRole("dialog");
    for (const [label, value] of [["First name", "Fresh"], ["Last name", "Customer"], ["Email", "fresh@example.invalid"], ["Phone", "4025550111"],
      ["City", "Omaha"], ["State", "NE"], ["ZIP", "68102"]] as const) await form.getByLabel(label, { exact: true }).fill(value);
    await form.getByPlaceholder("Street address").fill("2 Elm St");
    await form.getByLabel("Reason code", { exact: true }).selectOption("UI_PLACE_TEST");
    await form.getByRole("button", { name: "Review service location" }).click();
    await form.getByRole("button", { name: "Confirm pin, create and place" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(panel(page).getByRole("heading", { name: "Fresh Customer, Softener install" })).toBeVisible();
    await expect(marker(page, fixture.first, fixture.north, fixture.south)).toHaveText("Best, +6 min drive");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ firstName: "Fresh", serviceCode: "UI_PLACE_TEST", line1: "2 Elm St", confirmedPin: { manuallyConfirmed: true } });
    expect(sent.previews).toEqual([{ metroId: fixture.metroId, monday: DATE, jobId: fixture.job, timedDates: [DATE], withRestOfWeek: true }]);
    expect(sent.searches).toEqual([{ jobId: fixture.job }]);
  });
  test("each visit is one block with its drive, drawn with the visit the client's lunch order ties it to", async ({ page }) => {
    const leg = (minutes: number) => ({ seconds: minutes * 50, meters: minutes * 900, minutes });
    const asked: string[] = [];
    const show = async (lunchOrder: "LUNCH_THEN_DRIVE" | "DRIVE_THEN_LUNCH") => {
      await page.unrouteAll();
      await page.route(url => url.pathname === "/api/schedule/drive", async route => {
        asked.push(route.request().url());
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ serviceDate: DATE, lunchOrder, skipped: [], technicians: [
          { technicianId: fixture.first, departure: "DEPOT", returnTo: "HOME", segments: [{ appointmentIds: [fixture.north, fixture.south], legs: [leg(17), leg(12), leg(15)] }], lunch: null, unheld: null }] }) });
      });
      await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    };
    const north = cell(page, fixture.first).locator(`[data-appointment-id="${fixture.north}"]`);
    const south = cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`);
    const placed = async (locator: typeof north, minute: number, minutes: number) => {
      const box = await settledBox(page, locator), timeline = await settledBox(page, cell(page, fixture.first));
      const hour = await hourPx(page);
      expect(Math.abs(box.y - timeline.y - (minute / 60) * hour)).toBeLessThan(2);
      expect(Math.abs(box.height - (minutes / 60) * hour)).toBeLessThan(2);
    };

    // Drive, then lunch: each visit carries the drive out of it, and the first also the drive from the depot.
    await show("DRIVE_THEN_LUNCH");
    await expect(north.locator('[data-drive="before"]')).toHaveAttribute("title", "17 min from depot");
    await expect(north.locator('[data-drive="after"]')).toHaveAttribute("title", "12 min to next stop");
    await expect(south.locator('[data-drive="before"]')).toHaveCount(0);
    await expect(south.locator('[data-drive="after"]')).toHaveAttribute("title", "15 min to home");
    await expect(grid(page).locator(`[data-technician-drive="44"]`)).toHaveText("44 min driving");
    expect(new URL(asked[0] ?? "http://invalid").searchParams.get("date")).toBe(DATE);
    // North starts at 10:15 AM; its block starts 17 minutes earlier, at 9:58 AM, on the timeline that starts at 8 AM.
    await placed(north, 118, 17 + 45 + 12);
    await placed(south, 315, 45 + 15);

    // Lunch, then drive: each visit carries the drive to it, and the last also the drive home.
    await show("LUNCH_THEN_DRIVE");
    await expect(north.locator('[data-drive="before"]')).toHaveAttribute("title", "17 min from depot");
    await expect(north.locator('[data-drive="after"]')).toHaveCount(0);
    await expect(south.locator('[data-drive="before"]')).toHaveAttribute("title", "12 min from previous stop");
    await expect(south.locator('[data-drive="after"]')).toHaveAttribute("title", "15 min to home");
    await expect(grid(page).locator(`[data-technician-drive="44"]`)).toHaveText("44 min driving");
    // South starts at 1:15 PM; its block starts 12 minutes earlier, at 1:03 PM.
    await placed(north, 118, 17 + 45);
    await placed(south, 303, 12 + 45 + 15);
  });

  test("each technician's lunch is drawn at the time the scheduler gives it, and a day without one draws none", async ({ page }) => {
    const leg = (minutes: number) => ({ seconds: minutes * 50, meters: minutes * 900, minutes });
    // 11:40 AM to 12:40 PM Chicago (UTC-5) for the first technician; the second has no lunch that day.
    await page.route(url => url.pathname === "/api/schedule/drive", route => route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ serviceDate: DATE, lunchOrder: "DRIVE_THEN_LUNCH", skipped: [], technicians: [
        { technicianId: fixture.first, departure: "DEPOT", returnTo: "HOME", segments: [{ appointmentIds: [fixture.north, fixture.south], legs: [leg(17), leg(12), leg(15)] }],
          lunch: { start: `${DATE}T16:40:00.000Z`, end: `${DATE}T17:40:00.000Z`, order: "DRIVE_THEN_LUNCH" }, unheld: null },
        { technicianId: fixture.second, departure: "DEPOT", returnTo: "DEPOT", segments: [], lunch: null, unheld: null }] }) }));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const band = cell(page, fixture.first).locator(`[data-lunch-technician="${fixture.first}"]`);
    await expect(band.locator("[data-lunch-time]")).toHaveText("11:40 AM - 12:40 PM");
    await expect(band).toContainText("Lunch");
    await expect(band).not.toContainText("Unpaid");
    await expect(page.locator("[data-schedule-legend]")).toContainText("Lunch");
    await expect(page.locator("[data-schedule-legend]")).not.toContainText("Unpaid");
    await expect(cell(page, fixture.second).locator("[data-lunch-technician]")).toHaveCount(0);
    // The band sits at 11:40 AM on the timeline that starts at 8 AM, an hour tall.
    const box = await settledBox(page, band), timeline = await settledBox(page, cell(page, fixture.first));
    const hour = await hourPx(page);
    expect(Math.abs(box.y - timeline.y - (220 / 60) * hour)).toBeLessThan(2);
    expect(Math.abs(box.height - hour)).toBeLessThan(2);
  });

  test("a technician whose lunch has no room is marked across the lunch window, and the others keep their lunch", async ({ page }) => {
    const leg = (minutes: number) => ({ seconds: minutes * 50, meters: minutes * 900, minutes });
    // The first technician's 10:30 AM to 1:30 PM Chicago window has no room under the rule; the second still has lunch.
    await page.route(url => url.pathname === "/api/schedule/drive", route => route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ serviceDate: DATE, lunchOrder: "LUNCH_THEN_DRIVE", skipped: [], technicians: [
        { technicianId: fixture.first, departure: "DEPOT", returnTo: "HOME", segments: [{ appointmentIds: [fixture.north, fixture.south], legs: [leg(17), leg(12), leg(15)] }],
          lunch: null, unheld: { reason: "NO_ROOM_FOR_LUNCH", window: { start: `${DATE}T15:30:00.000Z`, end: `${DATE}T18:30:00.000Z` } } },
        { technicianId: fixture.second, departure: "DEPOT", returnTo: "DEPOT", segments: [],
          lunch: { start: `${DATE}T17:00:00.000Z`, end: `${DATE}T18:00:00.000Z`, order: "LUNCH_THEN_DRIVE" }, unheld: null }] }) }));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const warning = cell(page, fixture.first).locator(`[data-unheld-technician="${fixture.first}"]`);
    await expect(warning).toBeVisible();
    await expect(warning).toHaveAttribute("data-unheld-reason", "NO_ROOM_FOR_LUNCH");
    await expect(warning).toContainText("No room for lunch");
    await expect(warning).toHaveAttribute("aria-label", /No room for lunch between 10:30 AM and 1:30 PM/);
    // The band spans the whole window, three hours from 10:30 AM on the timeline that starts at 8 AM.
    const box = await settledBox(page, warning), timeline = await settledBox(page, cell(page, fixture.first));
    const hour = await hourPx(page);
    expect(Math.abs(box.y - timeline.y - 2.5 * hour)).toBeLessThan(2);
    expect(Math.abs(box.height - 3 * hour)).toBeLessThan(2);
    await expect(cell(page, fixture.first).locator("[data-lunch-technician]")).toHaveCount(0);
    // The header names it too, where no visit can cover it; the other technician's header does not.
    await expect(page.locator(`[data-technician-column="${fixture.first}"] [data-technician-unheld="NO_ROOM_FOR_LUNCH"]`)).toHaveAccessibleName("No room for lunch");
    await expect(page.locator(`[data-technician-column="${fixture.second}"] [data-technician-unheld]`)).toHaveCount(0);
    // One day without room does not hide another technician's lunch.
    await expect(cell(page, fixture.second).locator(`[data-lunch-technician="${fixture.second}"]`)).toBeVisible();
    await expect(cell(page, fixture.second).locator("[data-unheld-technician]")).toHaveCount(0);
    // The visits stay above the band and can still be opened.
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.north}"]`)).toBeVisible();
    await expect(page.locator("[data-schedule-legend]").getByText("No room for lunch")).toBeVisible();
  });

  test("the drive beside a lunch is drawn on the side the client's lunch order puts it", async ({ page }) => {
    const leg = (minutes: number) => ({ seconds: minutes * 50, meters: minutes * 900, minutes });
    // North is 10:15 to 11:00 AM and South 1:15 to 2:00 PM, on the timeline that starts at 8 AM.
    const answer = (lunch: { start: string; end: string; order: string }) => ({ serviceDate: DATE, lunchOrder: lunch.order, skipped: [], technicians: [
      { technicianId: fixture.first, departure: "DEPOT", returnTo: "HOME", segments: [{ appointmentIds: [fixture.north, fixture.south],
        legs: [leg(17), leg(12), leg(15)] }], lunch, unheld: null }] });
    const midday = { start: `${DATE}T16:40:00.000Z`, end: `${DATE}T17:40:00.000Z` }, early = { start: `${DATE}T14:00:00.000Z`, end: `${DATE}T15:00:00.000Z` };
    const late = { start: `${DATE}T19:00:00.000Z`, end: `${DATE}T20:00:00.000Z` };
    const show = async (lunch: { start: string; end: string; order: string }) => {
      await page.unrouteAll();
      await page.route(url => url.pathname === "/api/schedule/drive", route =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer(lunch)) }));
      await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
      await expect(cell(page, fixture.first).locator("[data-lunch-technician]")).toBeVisible();
    };
    const north = () => cell(page, fixture.first).locator(`[data-appointment-id="${fixture.north}"]`);
    const south = () => cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`);
    const detached = () => cell(page, fixture.first).locator("[data-drive-detached]");
    const top = async (minute: number, locator: ReturnType<typeof detached>, height: number) => {
      const box = await settledBox(page, locator), timeline = await settledBox(page, cell(page, fixture.first));
      const hour = await hourPx(page);
      expect(Math.abs(box.y - timeline.y - (minute / 60) * hour)).toBeLessThan(2);
      expect(Math.abs(box.height - (height / 60) * hour)).toBeLessThan(2);
    };

    // Lunch, then drive: the technician eats at North when it is done and drives on to South, whose block carries that
    // drive, so nothing is drawn apart from its visit.
    await show({ ...midday, order: "LUNCH_THEN_DRIVE" });
    await expect(detached()).toHaveCount(0);
    await expect(north().locator('[data-drive="after"]')).toHaveCount(0);
    await expect(south().locator('[data-drive="before"]')).toHaveAttribute("title", "12 min from previous stop");
    await top(118, north(), 17 + 45);
    await top(303, south(), 12 + 45 + 15);
    // Drive, then lunch: North's drive on is drawn as it leaves, and the lunch is taken on arrival at South.
    await show({ ...midday, order: "DRIVE_THEN_LUNCH" });
    await expect(detached()).toHaveCount(0);
    await expect(north().locator('[data-drive="after"]')).toHaveAttribute("title", "12 min to next stop");
    await expect(south().locator('[data-drive="before"]')).toHaveCount(0);

    // After the last visit, lunch then drive: the technician eats at South, and the drive home starts as the 3 PM lunch ends.
    await show({ ...late, order: "LUNCH_THEN_DRIVE" });
    await expect(south().locator('[data-drive="after"]')).toHaveCount(0);
    await expect(detached()).toHaveAttribute("data-drive-detached", fixture.south);
    await expect(detached()).toHaveAttribute("data-drive", "after");
    await expect(detached()).toHaveAttribute("title", "15 min to home");
    await top(420, detached(), 15);
    await top(303, south(), 12 + 45);
    // Drive, then lunch: that lunch is taken at the end point, after the drive home drawn with South.
    await show({ ...late, order: "DRIVE_THEN_LUNCH" });
    await expect(detached()).toHaveCount(0);
    await expect(south().locator('[data-drive="after"]')).toHaveAttribute("title", "15 min to home");

    // Before the first visit, drive then lunch: the drive from the depot ends as the 9 AM lunch starts at North.
    await show({ ...early, order: "DRIVE_THEN_LUNCH" });
    await expect(north().locator('[data-drive="before"]')).toHaveCount(0);
    await expect(detached()).toHaveAttribute("data-drive", "before");
    await expect(detached()).toHaveAttribute("title", "17 min from depot");
    await top(60 - 17, detached(), 17);
    await top(135, north(), 45 + 12);
    // Lunch, then drive: that lunch is taken at the start point, and the drive out still ends as North starts.
    await show({ ...early, order: "LUNCH_THEN_DRIVE" });
    await expect(detached()).toHaveCount(0);
    await expect(north().locator('[data-drive="before"]')).toHaveAttribute("title", "17 min from depot");
  });

  test("a drive answer without the lunch key is refused, never read as no lunch", async ({ page }) => {
    await page.route(url => url.pathname === "/api/schedule/drive", route => route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ serviceDate: DATE, lunchOrder: "LUNCH_THEN_DRIVE", skipped: [], technicians: [
        { technicianId: fixture.first, departure: "DEPOT", returnTo: "HOME", segments: [], unheld: null }] }) }));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(page.locator("[data-drive-unavailable]")).toBeVisible();
    await expect(page.locator("[data-lunch-technician]")).toHaveCount(0);
  });

  test("drive times that cannot be loaded are said, and visits are drawn without them", async ({ page }) => {
    await page.route(url => url.pathname === "/api/schedule/drive", route =>
      route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Scheduling is not connected for this client." }) }));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(page.locator("[data-drive-unavailable]")).toContainText("Drive times are unavailable: Scheduling is not connected for this client.");
    await expect(grid(page).locator(`[data-appointment-id="${fixture.north}"]`)).toBeVisible();
    await expect(grid(page).locator("[data-drive]")).toHaveCount(0);
    await expect(grid(page).locator("[data-technician-drive]")).toHaveCount(0);
  });
});

/** The technician-days' lastModified as the public API reads it, so a test can make the undo record a save would. */
async function stamps(days: Array<{ technicianId: string; serviceDate: string }>) {
  const rows = await prisma.$queryRaw<Array<{ technicianId: string; lastModified: string }>>`
    SELECT t.id AS "technicianId",
      to_char(GREATEST(t."factsChangedAt", c."changedAt") AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastModified"
    FROM technician t LEFT JOIN technician_day_change c ON c."technicianId" = t.id AND c."serviceDate" = ${new Date(`${DATE}T00:00:00Z`)}
    WHERE t.id IN (${days[0]?.technicianId}, ${days[1]?.technicianId})`;
  return days.map(day => {
    const row = rows.find(item => item.technicianId === day.technicianId);
    if (row === undefined) throw new Error(`No stamp for ${day.technicianId}`);
    return { ...day, lastModified: row.lastModified };
  });
}

/** Tells the page its tab was returned to, which checks the schedule's version at once rather than in 20 seconds. */
const returnToTab = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));

/**
 * Returns to the tab until `seen` passes. The server-rendered page is on screen before its scripts listen for focus,
 * so a single event can come too early and be lost; the page itself would find the change at its next 20-second check.
 */
async function returnUntil(page: Page, seen: () => Promise<void>) {
  await expect(async () => { await returnToTab(page); await seen(); }).toPass({ timeout: 15_000, intervals: [250, 500, 1000] });
}

test.describe("following the schedule and undoing a save", () => {
  let fixture: Fixture;
  const undoIds: string[] = [];
  test.beforeEach(async ({ page }) => {
    fixture = await seed();
    await page.setViewportSize({ width: 1600, height: 1400 });
  });
  test.afterEach(async () => {
    await prisma.placementUndo.deleteMany({ where: { id: { in: undoIds.splice(0) } } });
    await fixture.cleanup();
  });

  /**
   * Answers the preview with the move answer and the save by doing what the portal's save does to the database: South
   * moves to the second technician and the undo record is written, with the days' stamps as the move left them.
   */
  async function saveMovesSouth(page: Page) {
    await page.route("**/api/schedule/placement", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(movePreview(fixture)) }));
    await page.route("**/api/schedule/placement/save", async route => {
      const before = await prisma.appointment.findMany({ where: { id: { in: [fixture.north, fixture.south] } } });
      await prisma.appointment.update({ where: { id: fixture.south }, data: { technicianId: fixture.second, sequence: 0 } });
      const days = await stamps([{ technicianId: fixture.first, serviceDate: DATE }, { technicianId: fixture.second, serviceDate: DATE }]);
      const record = await prisma.placementUndo.create({ data: { clientId: DEFAULT_CLIENT_ID, payload: { kind: "KEEPS_PROMISE", technicianDays: days,
        assignments: before.map(item => ({ appointmentId: item.id, technicianId: item.technicianId, serviceDate: DATE, sequence: item.sequence,
          plannedStart: item.plannedStart.toISOString(), plannedEnd: item.plannedEnd.toISOString() })) } } });
      undoIds.push(record.id);
      await route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: record.id }) });
    });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 13 * 60 + 5);
    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("moved");
    await expect(cell(page, fixture.second).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
  }

  test("Undo puts a saved move back where it was, once", async ({ page }) => {
    await saveMovesSouth(page);
    const banner = page.locator("[data-placement-saved]");
    await banner.getByRole("button", { name: "Undo" }).click();
    await expect(banner).toContainText("is back where it was");
    await expect(banner.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
    const south = await prisma.appointment.findUniqueOrThrow({ where: { id: fixture.south } });
    expect({ technicianId: south.technicianId, sequence: south.sequence }).toEqual({ technicianId: fixture.first, sequence: 1 });
    expect((await prisma.placementUndo.findUniqueOrThrow({ where: { id: undoIds[0] } })).usedAt).not.toBeNull();
    // Our own save and undo are not announced as someone else's change.
    await returnToTab(page);
    await expect(page.locator("[data-schedule-updated]")).toHaveCount(0);
  });

  test("Undo is refused once anything on those days changed since the save, and nothing is overwritten", async ({ page }) => {
    await saveMovesSouth(page);
    // Another dispatcher shifts North on the first route after the save.
    await prisma.appointment.update({ where: { id: fixture.north }, data: { plannedStart: new Date(utc(15, 30)) } });
    await page.locator("[data-placement-saved]").getByRole("button", { name: "Undo" }).click();
    await expect(page.locator("[data-placement-saved]").getByRole("alert")).toHaveText("The schedule changed since this was saved. Move it back by hand.");
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: fixture.south } })).technicianId).toBe(fixture.second);
    expect((await prisma.placementUndo.findUniqueOrThrow({ where: { id: undoIds[0] } })).usedAt).toBeNull();
  });

  test("a change made elsewhere appears without a reload, and says so", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
    await prisma.appointment.update({ where: { id: fixture.south }, data: { technicianId: fixture.second, sequence: 0 } });
    await returnUntil(page, () => expect(cell(page, fixture.second).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible({ timeout: 1000 }));
    await expect(page.locator("[data-schedule-updated]")).toHaveText("The schedule was updated.");
  });

  test("an open placement asks for its places again after a change elsewhere, and a chosen place that is gone is cleared", async ({ page }) => {
    const previews: unknown[] = [];
    const week = jobPreview(fixture);
    // After the change, nothing fits between North and South any more.
    const changed = placementPreview.parse({ ...week, answer: { ...week.answer, technicianDays: week.answer.technicianDays.map(day =>
      ({ ...day, gaps: day.gaps.map(item => item.afterAppointmentId === fixture.north && item.beforeAppointmentId === fixture.south ? { ...item, starts: [] } : item) })) } });
    await page.route("**/api/schedule/placement", async route => {
      previews.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(previews.length === 1 ? week : changed) });
    });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(panel(page).getByRole("radio", { name: "11:30 AM" })).toBeChecked();

    await prisma.appointment.update({ where: { id: fixture.north }, data: { plannedEnd: new Date(utc(16, 30)) } });
    await returnUntil(page, () => expect(panel(page).locator("[data-placement-notice]"))
      .toHaveText("The schedule changed and that place is gone. Pick again.", { timeout: 1000 }));
    // Asked again once per change seen; a repeated focus before the reload lands may ask once more, never less.
    expect(previews.length).toBeGreaterThanOrEqual(2);
    expect(previews.at(-1)).toMatchObject({ jobId: fixture.job, timedDates: [DATE], withRestOfWeek: true });
    await expect(panel(page).getByRole("radio", { name: "11:30 AM" })).toHaveCount(0);
    await expect(panel(page).getByRole("button", { name: "Save" })).toHaveCount(0);
  });
});
