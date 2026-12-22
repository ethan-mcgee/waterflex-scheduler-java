import { test, expect, type Locator, type Page } from "./portalTest";
import { CATEGORY_COLORS, serviceColor, type ServiceColor } from "../lib/categoryColors";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability } from "../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { placementPreview, placementPreviewRequest, placementSaveRequest, selectRequest, type PlacementPreview } from "../lib/contracts";
import { addCalendarDays, todayInTz } from "../lib/date";
import { mockBookingLocation } from "./bookingLocationFixture";
import { chooseReasonCode } from "./newWorkOrderPage";
import { settledBox } from "./scheduleGrid";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

const DATE = "2026-10-05"; // a Monday; America/Chicago is UTC-5, so 15:00 UTC is 10 AM
const utc = (hour: number, minute = 0) => `${DATE}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;
const LOCAL_START_MINUTE = 8 * 60; // the timeline starts at the 8 AM shift start

const rgb = (hex: string) => `rgb(${[1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16)).join(", ")})`;
/** The shades of the category a visit is drawn in, which has no edge to read its color from. */
async function shadesOf(visit: Locator): Promise<ServiceColor> {
  const color = await visit.evaluate(element => element instanceof HTMLElement ? element.style.getPropertyValue("--svc") : "");
  const shades = [null, ...CATEGORY_COLORS].map(name => serviceColor(name === null ? null : { color: name })).find(item => item.color === color);
  if (shades === undefined) throw new Error(`No category has the color ${color}`);
  return shades;
}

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
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_PLACE_TEST", name: "Softener install", estDurationMin: 60 } });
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

/** A held time on the day after DATE, from `from` to `to` UTC; America/Chicago is UTC-5, so 15:00 is 10 AM. */
const offer = (offerId: string, from: number, to: number) => {
  const at = (hour: number) => `2026-10-06T${String(hour).padStart(2, "0")}:00:00.000Z`;
  return { offerId, date: "2026-10-06", windowStart: at(from), windowEnd: at(to), expiresAt: new Date(Date.now() + 300_000).toISOString() };
};

/** The booking service's answer with two held times the next day, 10 AM and 2 PM. */
const offersFound = (jobId: string) => ({ status: 200, body: { jobId, offers: [offer("offer-1", 15, 17), offer("offer-2", 19, 21)],
  search: { outcome: "AVAILABLE", prescribedSearchCompleted: true, elapsedMs: 120, retryable: false } } });

/** Answers the new work order form's create with `jobId`, as the portal does once it has taken the work order in. */
async function newJobCreated(page: Page, jobId: string) {
  const created: unknown[] = [];
  await mockBookingLocation(page);
  await page.route("**/api/schedule/placement/job", async route => {
    created.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobId, followUp: false }) });
  });
  return created;
}

/** Opens the form from the title row, fills a typed address, waits for its pin on the map and asks for times. */
async function startNewWorkOrder(page: Page, metroId: string, load = true, then: "Find Times" | "Place It Myself" = "Find Times") {
  if (load) await page.goto(`/work-orders/schedule?metroId=${metroId}&date=${DATE}`);
  await titleNew(page).click();
  const form = page.getByRole("dialog");
  await form.getByRole("button", { name: "Typed Address" }).click();
  for (const [label, value] of [["First Name", "Fresh"], ["Last Name", "Customer"], ["Email", "fresh@example.invalid"], ["Phone", "4025550111"],
    ["City", "Omaha"], ["State", "NE"], ["ZIP", "68102"]] as const) await form.getByLabel(label, { exact: true }).fill(value);
  await form.getByLabel("Street Address").fill("2 Elm St");
  await chooseReasonCode(form, "UI_PLACE_TEST");
  await form.getByLabel("Customer Request").fill("Gate code 1234, dog in the yard");
  await expect(form.getByRole("button", { name: then })).toBeEnabled();
  await form.getByRole("button", { name: then }).click();
  return form;
}

const grid = (page: Page) => page.locator('[data-schedule-view="day"]');
const panel = (page: Page) => page.getByRole("complementary", { name: "Place a job" });
const cell = (page: Page, technicianId: string) => grid(page).locator(`[data-drop-technician="${technicianId}"][data-drop-date="${DATE}"]`);
/** A place drawn on the grid: the gap it is in and the start it would take, on `date`. */
const place = (page: Page, technicianId: string, after: string | undefined, before: string | undefined, plannedStart: string, date = DATE) =>
  grid(page).locator(`[data-place-window="${technicianId}|${date}|${after ?? "start"}|${before ?? "end"}|${plannedStart}"]`);
const card = (page: Page, technicianId: string, appointmentId: string) => cell(page, technicianId).locator(`[data-appointment-id="${appointmentId}"]`);
/**
 * A moved visit's picked place, as its Save and any foot say it: a clean pick's Save inside the visit's own time, a
 * warning with its tick and Save in the foot below it.
 */
const foot = (page: Page) => grid(page).locator("[data-ghost-foot], [data-ghost-save]");
/** New work order in the page's title row, once the calendar has hydrated and made it a button. */
const titleNew = (page: Page) => page.getByRole("button", { name: "New Work Order", exact: true });
const footSave = (page: Page) => foot(page).getByRole("button", { name: "Save" });
/** The promise a move to the second route at 3:30 PM breaks, as its foot says it. */
const breaksPromise = (page: Page) => foot(page).getByRole("alert").filter({ hasText: "Breaks the 1:00 PM to 3:00 PM promise" });
/** The Details button on the card of the visit being moved. */
const details = (page: Page) => grid(page).getByRole("button", { name: /^Details for / });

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
/** Takes the keyboard focus off whatever was clicked last, so a key goes to the page itself. */
async function blur(page: Page) {
  await page.evaluate(() => { const active = document.activeElement; if (active instanceof HTMLElement) active.blur(); });
}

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

  test("a waiting job is placed from one preview: every gap shows its drive on the grid, and the chosen start is saved", async ({ page }) => {
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(panel(page).locator(`[data-job-id="${fixture.unlocated}"]`)).toBeDisabled();
    await expect(panel(page).locator(`[data-job-id="${fixture.unlocated}"]`)).toContainText("Needs its pin confirmed");
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();

    // Nothing is chosen for it: the booking service's recommended times lead, and the places a drag can land are
    // windows on the grid, each said against the best of them. The panel lists no places of its own.
    const best = place(page, fixture.first, fixture.north, fixture.south, utc(16, 30));
    await expect(best).toHaveText("11:30 AM Best, +6 min drive");
    await expect(best).toHaveAttribute("data-place-best", "true");
    await expect(place(page, fixture.first, fixture.north, fixture.south, utc(17))).toHaveText("12:00 PM Same as best");
    await expect(place(page, fixture.first, fixture.south, undefined, utc(19, 30))).toHaveText("2:30 PM +6 min vs best");
    await expect(place(page, fixture.second, undefined, undefined, utc(14))).toHaveText("9:00 AM +24 min vs best");
    // A place where no start fits gets no window; dropping there still says why.
    await expect(grid(page).locator(`[data-place-window^="${fixture.first}|${DATE}|start|${fixture.north}|"]`)).toHaveCount(0);
    await expect(grid(page).locator("[data-place-window]")).toHaveCount(4);
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    await expect(panel(page).getByRole("list", { name: "Places to choose" })).toHaveCount(0);
    await expect(panel(page)).not.toContainText("Or place it yourself");
    await expect(panel(page)).not.toContainText("Or drag the job");
    await expect(panel(page).getByRole("button", { name: "Save" })).toHaveCount(0);
    expect(sent.previews).toHaveLength(1);
    expect(placementPreviewRequest.parse(sent.previews[0])).toEqual({ metroId: fixture.metroId, monday: DATE, jobId: fixture.job,
      timedDates: [DATE], withRestOfWeek: true });

    // Hovering and choosing are worked out on the page: no further preview is asked for.
    // A place on the calendar chooses it. The calendar draws it; the column says nothing more about it than its start and Save.
    await place(page, fixture.first, fixture.north, fixture.south, utc(17)).click();
    await expect(panel(page).locator("[data-placement-state]")).toHaveAttribute("data-placement-state", "NEW");
    // The start is the place's own: the column offers no starts to choose among.
    await expect(panel(page).getByRole("group", { name: "Start" })).toHaveCount(0);
    await expect(panel(page).getByRole("radio")).toHaveCount(0);
    await expect(panel(page).locator("[data-placement-choice]")).toHaveCount(0);
    await expect(panel(page).locator("[data-placement-hint]")).toHaveCount(0);
    await expect(panel(page)).not.toContainText("min drive");
    await expect(panel(page)).not.toContainText("miles added");
    await expect(grid(page).locator('[data-placement-ghost="NEW"]')).toBeVisible();
    await expect(grid(page).locator('[data-placement-ghost="NEW"]')).toContainText("6 min there");
    await place(page, fixture.first, fixture.south, undefined, utc(19, 30)).click();
    await expect(grid(page).locator('[data-placement-ghost="NEW"]')).toBeVisible();
    // The best place again, then the 12:00 PM place in the same gap, picked on the calendar.
    await best.click();
    await expect(grid(page).locator('[data-placement-ghost="NEW"]')).toBeVisible();
    await place(page, fixture.first, fixture.north, fixture.south, utc(17)).click();
    await expect(grid(page).locator('[data-placement-ghost="NEW"]')).toBeVisible();
    expect(sent.previews).toHaveLength(1);

    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("has been scheduled.");
    expect(placementSaveRequest.parse(sent.saves[0])).toEqual({ metroId: fixture.metroId, jobId: fixture.job, acknowledged: false, sameDayAcknowledged: false,
      spot: { technicianId: fixture.first, serviceDate: DATE, afterAppointmentId: fixture.north, beforeAppointmentId: fixture.south }, plannedStart: utc(17) });
  });

  test("the job being placed has the column to itself, its card above its recommended times, and is dragged from there", async ({ page }) => {
    await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-top" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const list = panel(page).getByRole("list", { name: "Unscheduled jobs" });
    await expect(list.locator(`[data-job-id="${fixture.job}"]`)).toBeVisible();
    await expect(list.locator(`[data-job-id="${fixture.unlocated}"]`)).toBeVisible();
    await expect(panel(page).locator("[data-placing-job]")).toHaveCount(0);
    // New work orders start from the title row; the column has no button of its own.
    await expect(panel(page).getByRole("button", { name: "New Work Order" })).toHaveCount(0);
    await list.locator(`[data-job-id="${fixture.job}"]`).click();

    // Its card moves to the top, ahead of everything the placement shows, and the column shows that job alone:
    // no other waiting job and no message where the list was.
    const top = panel(page).locator(`[data-placing-job="${fixture.job}"]`);
    await expect(top.locator(`[data-job-id="${fixture.job}"]`)).toBeVisible();
    await expect(panel(page).locator("[data-job-id]")).toHaveCount(1);
    await expect(panel(page).locator("[data-unassigned-column]")).toHaveCount(0);
    await expect(panel(page)).not.toContainText("No other jobs");
    // Nothing follows the recommended times or the card, so neither ends in a rule.
    await expect(panel(page).locator("[data-recommended-times]")).toHaveCSS("border-bottom-width", "0px");
    await expect(panel(page).locator("[data-placement-state]")).toHaveCSS("border-bottom-width", "0px");
    const card = await settledBox(page, top);
    const below = [panel(page).getByRole("button", { name: "Edit Work Order" }), panel(page).locator("[data-recommended-times]")];
    for (const item of below) expect((await settledBox(page, item)).y).toBeGreaterThan(card.y + card.height - 1);
    // The card names the job, so the placement shows no title of its own and no work order summary, only the button that edits it.
    await expect(panel(page).getByText("Placing", { exact: true })).toHaveCount(0);
    await expect(panel(page).locator("[data-work-order]")).toHaveCount(0);
    await expect(panel(page).getByRole("heading", { name: "Placing Place Waiting, Softener install" })).toHaveCount(1);

    // A drag from the top card places it.
    await dragTo(page, top.locator(`[data-job-id="${fixture.job}"]`), fixture.second, 9 * 60);
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toBeVisible();
    await expect(panel(page).getByRole("button", { name: "Save" })).toBeEnabled();
    // The place dropped on now follows the recommended times, so they are ruled off from it.
    await expect(panel(page).locator("[data-recommended-times]")).toHaveCSS("border-bottom-width", "1px");

    // Cancel brings back the list and the job in it.
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(panel(page).locator("[data-placing-job]")).toHaveCount(0);
    await expect(list.locator(`[data-job-id="${fixture.job}"]`)).toBeVisible();
    await expect(list.locator(`[data-job-id="${fixture.unlocated}"]`)).toBeVisible();
  });

  test("a place on today ranks after later days, warns that the route is out, and Save waits for the dispatcher's word", async ({ page }) => {
    const today = todayInTz("America/Chicago"), tomorrow = addCalendarDays(today, 1);
    const on = (date: string, hour: number) => `${date}T${String(hour).padStart(2, "0")}:00:00.000Z`;
    const startOn = (date: string, hour: number) => ({ plannedStart: on(date, hour), window: { start: on(date, hour), end: on(date, hour + 2) }, timed: totals(30, 9000) });
    const free = (date: string, added: number, hours: number[]) => ({ technicianId: fixture.second, serviceDate: date, holdsAsGiven: true, qualified: true,
      asGiven: totals(0, 0), gaps: [gap(undefined, undefined, added, hours.map(hour => startOn(date, hour)), false)] });
    // Today's place is the cheaper one; it still ranks after tomorrow's, the best of the week.
    const preview = placementPreview.parse({ original: null, job: { id: fixture.job, durationMinutes: 60 }, answer: { routingIdentity: "omaha",
      skippedTechnicianDays: [], technicianDays: [free(today, 5, [20, 21]), free(tomorrow, 20, [15])] } });
    const sent = await mockPlacement(page, preview, { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-today" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${today}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();

    const earlier = place(page, fixture.second, undefined, undefined, on(today, 20), today);
    const later = place(page, fixture.second, undefined, undefined, on(today, 21), today);
    await expect(earlier).toContainText("15 min less than best");
    await expect(earlier).not.toHaveAttribute("data-place-best");
    await expect(panel(page).locator("[data-same-day-warning]")).toHaveCount(0);

    await earlier.click();
    const warning = panel(page).locator("[data-same-day-warning]");
    await expect(warning).toContainText("This is today. The route is already out: contact the technician before saving.");
    const save = panel(page).getByRole("button", { name: "Save" });
    await expect(save).toBeDisabled();
    await warning.getByRole("checkbox").check();
    await expect(save).toBeEnabled();
    // Choosing another place takes the word back: it was given for that place only.
    await later.click();
    await expect(warning.getByRole("checkbox")).not.toBeChecked();
    await warning.getByRole("checkbox").check();
    // A place on today is saved by a click only, even with the word given.
    await blur(page);
    await page.keyboard.press("Enter");
    await expect(save).toBeEnabled();
    expect(sent.saves).toHaveLength(0);
    await save.click();
    await expect(page.locator("[data-placement-saved]")).toContainText("has been scheduled.");
    expect(sent.saves).toHaveLength(1);
    expect(placementSaveRequest.parse(sent.saves[0])).toMatchObject({ jobId: fixture.job, sameDayAcknowledged: true, spot: { serviceDate: today } });
  });

  test("a waiting job opens on the booking service's recommended times, with no place listed or chosen by hand; booking one opens its day", async ({ page }) => {
    const next = addCalendarDays(DATE, 1), held = new Date(Date.now() + 300_000).toISOString();
    const at = (hour: number) => `${next}T${String(hour).padStart(2, "0")}:00:00.000Z`;
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: {} }, { status: 200, body: { jobId: fixture.job,
      offers: [{ offerId: "offer-1", date: next, windowStart: at(15), windowEnd: at(17), expiresAt: held },
        { offerId: "offer-2", date: next, windowStart: at(19), windowEnd: at(21), expiresAt: held }],
      search: { outcome: "AVAILABLE", prescribedSearchCompleted: true, elapsedMs: 120, retryable: false } } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();

    // Both answers are asked for at once: the booking search under the dealer's settings, and the places a drag can land.
    const recommended = panel(page).getByRole("list", { name: "Recommended times" }).getByRole("listitem");
    await expect(recommended).toHaveCount(2);
    await expect(recommended.nth(0)).toContainText("10:00 AM to 12:00 PM");
    await expect(recommended.nth(0)).toContainText("Tue, Oct 6, held for 4:");
    await expect(grid(page).locator("[data-place-window]")).toHaveCount(4);
    await expect(panel(page).getByRole("list", { name: "Places to choose" })).toHaveCount(0);
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    expect(sent.searches).toEqual([{ jobId: fixture.job }]);
    expect(sent.previews).toHaveLength(1);

    await recommended.nth(1).getByRole("button", { name: "Book" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("Place Waiting's appointment has been booked for Tue, Oct 6.");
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
    await place(page, fixture.first, fixture.north, fixture.south, utc(16, 30)).click();
    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("has been scheduled.");
    await expect.poll(() => sent.releases).toHaveLength(2);
    expect(sent.books).toHaveLength(0);
  });

  test("a booking search that finds nothing says so, and the job is still placed by dragging it onto a technician", async ({ page }) => {
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-3" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(panel(page).locator('[data-recommended-times="ready"]'))
      .toContainText("The booking service found no time within the dealer's booking horizon. Drag the job onto a technician.");
    await expect(panel(page).getByRole("list", { name: "Recommended times" })).toHaveCount(0);
    await dragTo(page, panel(page).locator(`[data-job-id="${fixture.job}"]`), fixture.second, 9 * 60);
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toBeVisible();
    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("has been scheduled.");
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
    // The job can still be dragged: its places are on the grid.
    await expect(grid(page).locator("[data-place-window]")).toHaveCount(4);
    await section.getByRole("button", { name: "Search Again" }).click();
    await expect.poll(() => sent.searches).toHaveLength(2);
  });

  test("a Place on calendar link opens on its answer: the request it starts as the page mounts is not cancelled", async ({ page }) => {
    // The dev server runs React's Strict Mode, which rehearses an unmount straight after mounting. The placement this
    // link starts is asked in a mount effect, so a cleanup that cancelled requests on that rehearsal left it loading.
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: {} });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}&placeJob=${fixture.job}`);
    await expect(panel(page).getByRole("heading", { name: "Place Waiting, Softener install" })).toBeVisible();
    await expect(grid(page).locator("[data-place-window]")).toHaveCount(4);
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    expect(sent.previews).toHaveLength(1);
    expect(sent.searches).toEqual([{ jobId: fixture.job }]);
  });

  test("clicking a visit asks once for every place it could go and draws them on the calendar, the sidebar left as it is", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = grid(page).locator(`[data-appointment-id="${fixture.south}"]`);
    await south.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The Unassigned column says nothing of the move: no places, no promise, no Save, and the waiting jobs as they were.
    await expect(panel(page)).not.toContainText("Promised");
    await expect(panel(page).getByRole("list", { name: "Places to choose" })).toHaveCount(0);
    await expect(panel(page).getByRole("button", { name: "Save" })).toHaveCount(0);
    await expect(titleNew(page)).toBeEnabled();
    await expect(panel(page).locator(`[data-job-id="${fixture.job}"]`)).toBeVisible();
    expect(placementPreviewRequest.parse(sent.previews[0])).toEqual({ metroId: fixture.metroId, monday: DATE, appointmentId: fixture.south,
      timedDates: [DATE], withRestOfWeek: true });
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    // South stays where it is at full strength, ringed, and the rest dim. Its place is a window on the second route
    // that says its time, Best and the drive it adds, and nothing of the window it keeps. None is drawn on its own
    // route: its own place (after North, booked at 1:15 PM) moves nothing and could not be saved.
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await expect(south).toHaveCSS("opacity", "1");
    await expect(card(page, fixture.first, fixture.north)).toHaveCSS("opacity", "0.5");
    const best = place(page, fixture.second, undefined, undefined, utc(18));
    await expect(best).toHaveText("1:00 PM Best +9 min drive");
    await expect(best).toHaveAttribute("data-place-best", "true");
    await expect(best).not.toContainText("window");
    await expect(grid(page).locator("[data-place-window]")).toHaveCount(1);
    await expect(cell(page, fixture.first).locator("[data-place-window]")).toHaveCount(0);
    await expect(south).not.toHaveAttribute("data-lanes");
    await expect(foot(page)).toHaveCount(0);

    await best.click();
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    // The slot it leaves stays at full strength, with no caption, and Save sits on the picked place alone.
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await expect(south).toHaveCSS("opacity", "1");
    await expect(south.locator("[data-subject-caption]")).toHaveCount(0);
    await expect(footSave(page)).toBeEnabled();
    await expect(foot(page).getByRole("alert")).toHaveCount(0);
    await expect(foot(page)).not.toContainText("Compare");
    await expect(grid(page).getByRole("button", { name: "Put back" })).toHaveCount(0);
    // No other place to pick a start from: the window and the drop pick it.
    await expect(page.getByRole("radio")).toHaveCount(0);
    // The visit's details are a click away, on its own card.
    await details(page).click();
    await expect(page.getByRole("dialog")).toContainText("Appointment Details");
    expect(sent.previews).toHaveLength(1);
  });

  test("a visit being moved leaves the Unassigned column as it is, and New work order waits while its pick is held", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = grid(page).locator(`[data-appointment-id="${fixture.south}"]`);
    await settledBox(page, south);
    await page.getByLabel("Status", { exact: true }).selectOption({ label: "Scheduled" });
    await expect(panel(page)).toContainText("No waiting jobs match these filters.");

    await south.click();
    await expect(place(page, fixture.second, undefined, undefined, utc(18))).toBeVisible();
    await expect(panel(page)).toContainText("No waiting jobs match these filters.");
    await expect(titleNew(page)).toBeEnabled();

    // With a place picked, the title row's New work order waits until the move is saved, put back or cancelled.
    await place(page, fixture.second, undefined, undefined, utc(18)).click();
    await expect(titleNew(page)).toBeDisabled();
    await expect(titleNew(page)).toHaveAttribute("title", "Save, put back or cancel the visit being moved first.");
    await page.keyboard.press("Escape");
    await expect(titleNew(page)).toBeEnabled();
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
    const south = grid(page).locator(`[data-appointment-id="${fixture.south}"]`);
    await expect.poll(() => previews.length).toBe(1);
    await expect(south).not.toHaveAttribute("data-emphasis");
    await page.mouse.up();
    // The visit's own card says its places are on the way; the sidebar says nothing.
    await expect(south.locator("[data-subject-caption]")).toHaveText("Finding places...");
    await expect(panel(page)).not.toContainText("Finding");
    release();
    await expect(place(page, fixture.second, undefined, undefined, utc(18))).toBeVisible();
    await expect(south.locator("[data-subject-caption]")).toHaveCount(0);
    expect(previews).toHaveLength(1);
  });

  test("a visit pressed while the page is still loading is picked up once the calendar has taken its size", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true } });
    // The server's calendar shows before the page's scripts run, at an hour height the browser is about to change.
    const scripts = Promise.withResolvers<void>();
    await page.route("**/_next/static/**/*.js*", async route => { await scripts.promise; await route.continue(); });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`, { waitUntil: "commit" });
    const south = card(page, fixture.first, fixture.south);
    await expect(south).toBeVisible();
    await expect(grid(page)).toHaveAttribute("data-hour-fitted", "false");
    const pressed = south.click();
    // Long enough for a press to land on the calendar the server drew, were it let through.
    await page.waitForTimeout(500);
    scripts.resolve();
    await pressed;
    await expect(grid(page).getByRole("button", { name: /^Details for / })).toBeVisible();
  });

  test("selecting a visit moves nothing: its day stays as booked until a place is picked, which says the times it would give", async ({ page }) => {
    // Moving North: its day without it has South closing up to 11:00 AM, which is said only once a place is picked.
    const moveNorth = placementPreview.parse({ job: { id: fixture.north, durationMinutes: 45 },
      original: { appointmentId: fixture.north, technicianId: fixture.first, serviceDate: DATE, window: { start: utc(15), end: utc(17) },
        plannedStart: utc(15, 15), beforeAppointmentId: fixture.south },
      answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
        { technicianId: fixture.first, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(30, 9000),
          stops: [{ appointmentId: fixture.south, sequence: 0, plannedStart: utc(16), plannedEnd: utc(16, 45) }], gaps: [
            gap(undefined, fixture.south, 14, [start(15, 0, totals(44, 11000), 15, true)]),
            gap(fixture.south, undefined, 20, [start(16, 45, totals(50, 12000), 15, true)])] },
        { technicianId: fixture.second, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(0, 0), gaps: [
          gap(undefined, undefined, 9, [start(15, 30, totals(9, 2200), 15, true)], false)] },
      ] } });
    const sent = await mockPlacement(page, moveNorth, { status: 200, body: { saved: true, appointmentId: fixture.north, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const north = card(page, fixture.first, fixture.north), south = card(page, fixture.first, fixture.south);
    await settledBox(page, north);
    await north.click();
    const best = place(page, fixture.second, undefined, undefined, utc(15, 30));
    await expect(best).toHaveText("10:30 AM Best +9 min drive");
    // North's places are shaded in its reason code color: the edge in the service color, the text in its ink.
    const shades = await shadesOf(north), edge = rgb(shades.color);
    await expect(best).toHaveCSS("border-top-color", edge);
    await expect(best).toHaveCSS("color", await north.evaluate(element => getComputedStyle(element).color));
    await expect(north).toHaveAttribute("data-emphasis", "selected");
    await expect(north).toHaveCSS("opacity", "1");
    await expect(south).toHaveAttribute("data-emphasis", "dimmed");
    await expect(south).toHaveCSS("opacity", "0.5");
    await expect(south).not.toHaveAttribute("data-retimed");
    await expect(south).toContainText("1:15 - 2:00 PM");

    // A window picks its place: North's old slot stays at full strength as the visit being moved, the rest stay dimmed,
    // and South stays booked, saying its new start.
    await best.click();
    const ghost = cell(page, fixture.second).locator("[data-placement-ghost]");
    await expect(ghost).toBeVisible();
    await expect(north).toHaveAttribute("data-emphasis", "selected");
    await expect(north).toHaveCSS("opacity", "1");
    await expect(south).toHaveCSS("opacity", "0.5");
    // The preview is drawn in North's reason code color: its tint, and its edge in the service color.
    await expect(ghost).toHaveCSS("background-color", rgb(shades.tint));
    await expect(ghost).toHaveCSS("border-top-color", edge);
    await expect(south).toHaveAttribute("data-retimed", "true");
    await expect(south).toContainText("1:15 - 2:00 PM");
    await expect(south).toContainText("11:00 AM if saved");
    // North's own place (before South, booked at 10:15 AM) is never a window, though 10:00 AM there keeps the window.
    await expect(place(page, fixture.first, undefined, fixture.south, utc(15))).toHaveCount(0);
    // Another window moves the preview there, the place left is a window again, and nothing more is asked.
    await place(page, fixture.first, fixture.south, undefined, utc(16, 45)).click();
    await expect(cell(page, fixture.first).locator("[data-placement-ghost]")).toBeVisible();
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toHaveCount(0);
    await expect(best).toBeVisible();
    expect(sent.previews).toHaveLength(1);
  });

  test("a click on empty schedule space lets go of a visit, but not of a place picked and not yet saved", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = card(page, fixture.first, fixture.south);
    await settledBox(page, south);
    // Empty space on the second route at 4 PM, well clear of its 1 PM window.
    const clickEmpty = async () => {
      const box = await settledBox(page, cell(page, fixture.second));
      await page.mouse.click(box.x + box.width / 2, box.y + ((16 * 60 - LOCAL_START_MINUTE) / 60) * await hourPx(page));
    };
    await south.click();
    const best = place(page, fixture.second, undefined, undefined, utc(18));
    await expect(best).toBeVisible();
    await clickEmpty();
    await expect(grid(page).locator("[data-place-window]")).toHaveCount(0);
    await expect(south).not.toHaveAttribute("data-emphasis");

    await south.click();
    await best.click();
    const ghost = cell(page, fixture.second).locator("[data-placement-ghost]");
    await expect(ghost).toBeVisible();
    await clickEmpty();
    await expect(ghost).toBeVisible();
    await expect(south).toHaveAttribute("data-emphasis", "selected");
  });

  test("clicking another visit moves the selection to it", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const north = card(page, fixture.first, fixture.north), south = card(page, fixture.first, fixture.south);
    await settledBox(page, south);
    await south.click();
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await north.click();
    await expect(north).toHaveAttribute("data-emphasis", "selected");
    await expect(south).toHaveAttribute("data-emphasis", "dimmed");
  });

  test("a picked place holds the selection until the visit is put back; then a click anywhere lets go or picks another", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const north = card(page, fixture.first, fixture.north), south = card(page, fixture.first, fixture.south);
    await settledBox(page, south);
    const ghost = cell(page, fixture.second).locator("[data-placement-ghost]");
    await south.click();
    const best = place(page, fixture.second, undefined, undefined, utc(18));
    await best.click();
    await expect(ghost).toBeVisible();

    // Held: another visit cannot be picked, nor a waiting job, and empty space lets go of nothing.
    await expect(north).toHaveAttribute("data-stand", "held");
    await north.click();
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await expect(ghost).toBeVisible();
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await expect(panel(page).locator("[data-placing-job]")).toHaveCount(0);
    await grid(page).locator("[data-day-corner]").click();
    await expect(ghost).toBeVisible();

    // The old slot puts it back: selected where it is, the window offered again, nothing held.
    await expect(south).toHaveAttribute("data-stand", "returns");
    await south.click();
    await expect(ghost).toHaveCount(0);
    await expect(best).toBeVisible();
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await expect(north).not.toHaveAttribute("data-stand");
    await expect(south.locator("[data-subject-caption]")).toHaveCount(0);

    // Now another visit is picked up at a click, and a click anywhere on the calendar, the time column too, lets go.
    await north.click();
    await expect(north).toHaveAttribute("data-emphasis", "selected");
    await grid(page).locator("[data-day-corner]").click();
    await expect(grid(page).locator("[data-emphasis]")).toHaveCount(0);
    await expect(grid(page).locator("[data-place-window]")).toHaveCount(0);
  });

  test("Escape lets go of the selection at any time, picked place and all, but first closes the details over it", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = card(page, fixture.first, fixture.south);
    await settledBox(page, south);
    const best = place(page, fixture.second, undefined, undefined, utc(18));

    // Selected, nothing picked.
    await south.click();
    await expect(best).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(best).toHaveCount(0);
    await expect(south).not.toHaveAttribute("data-emphasis");

    // A place picked: Escape cancels it too, and every visit is drawn as booked.
    await south.click();
    await best.click();
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(grid(page).locator("[data-placement-ghost], [data-place-window], [data-ghost-foot]")).toHaveCount(0);
    await expect(grid(page).locator("[data-emphasis]")).toHaveCount(0);

    // The details open over the move take the first Escape; the second lets go of the move.
    await south.click();
    await details(page).click();
    const close = page.getByRole("button", { name: "Close details" });
    await expect(close).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(close).toHaveCount(0);
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await page.keyboard.press("Escape");
    await expect(south).not.toHaveAttribute("data-emphasis");
  });

  test("back-to-back places share the column in two lanes, calendar style", async ({ page }) => {
    // The job's best place is on the second route; after South the first route offers 2:30, 3:00 and 3:30 PM, an hour each.
    const backToBack = placementPreview.parse({ original: null, job: { id: fixture.job, durationMinutes: 60 }, answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
      { technicianId: fixture.first, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(60, 15000), gaps: [
        gap(undefined, fixture.north, 20, []), gap(fixture.north, fixture.south, 20, []),
        gap(fixture.south, undefined, 10, [start(19, 30, totals(70, 16000), 19), start(20, 0, totals(70, 16100), 20),
          { ...start(20, 30, totals(70, 16200), 20), window: { start: utc(20, 30), end: utc(22, 30) } }])] },
      { technicianId: fixture.second, serviceDate: DATE, holdsAsGiven: true, qualified: true, asGiven: totals(0, 0), gaps: [
        gap(undefined, undefined, 5, [start(14, 0, totals(5, 2000), 14)], false)] },
    ] } });
    await mockPlacement(page, backToBack, { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(place(page, fixture.second, undefined, undefined, utc(14))).toHaveAttribute("data-place-best", "true");
    const windows = [utc(19, 30), utc(20), utc(20, 30)].map(at => place(page, fixture.first, fixture.south, undefined, at));
    for (const window of windows) await expect(window).toBeVisible();
    const lanes = await Promise.all(windows.map(async window => `${await window.getAttribute("data-lane")}/${await window.getAttribute("data-lanes")}`));
    expect(lanes).toEqual(["0/2", "1/2", "0/2"]);
    // Side by side: the second sits right of the first, and the third under the first.
    const [first, second, third] = await Promise.all(windows.map(window => settledBox(page, window)));
    if (first === undefined || second === undefined || third === undefined) throw new Error("A window has no box");
    expect(second.x).toBeGreaterThan(first.x + first.width / 2);
    expect(Math.abs(third.x - first.x)).toBeLessThan(2);
    // South ends before them, so it keeps the column to itself.
    await expect(card(page, fixture.first, fixture.south)).not.toHaveAttribute("data-lanes");
  });

  test("paging to another day while placing asks for that day's timed stops alone, once, and joins them in", async ({ page }) => {
    const NEXT = "2026-10-06";
    const previews: Array<Record<string, unknown>> = [];
    const week = jobPreview(fixture);
    // The day paged to: the second route is empty and takes the job at 9 AM.
    const nextDay = placementPreview.parse({ ...week, answer: { routingIdentity: "omaha", skippedTechnicianDays: [], technicianDays: [
      { technicianId: fixture.second, serviceDate: NEXT, holdsAsGiven: true, qualified: true, asGiven: totals(0, 0), stops: [], gaps: [
        gap(undefined, undefined, 3, [{ ...start(14, 0, totals(3, 9000), 14), plannedStart: `${NEXT}T14:00:00.000Z`,
          window: { start: `${NEXT}T14:00:00.000Z`, end: `${NEXT}T16:00:00.000Z` } }], false)] }] } });
    await page.route("**/api/schedule/placement", async route => {
      const body = placementPreviewRequest.parse(route.request().postDataJSON());
      previews.push(body);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body.withRestOfWeek ? week : nextDay) });
    });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(place(page, fixture.first, fixture.north, fixture.south, utc(17))).toBeVisible();
    expect(previews).toEqual([expect.objectContaining({ timedDates: [DATE], withRestOfWeek: true })]);

    await page.getByRole("button", { name: "Next day" }).click();
    // The day paged to has the cheapest place of the week, so it is among the best places and drawn there.
    const nextMarker = place(page, fixture.second, undefined, undefined, `${NEXT}T14:00:00.000Z`, NEXT);
    await expect(nextMarker).toBeVisible();
    expect(previews).toHaveLength(2);
    expect(previews[1]).toMatchObject({ monday: DATE, jobId: fixture.job, timedDates: [NEXT], withRestOfWeek: false });
    // The rest of the week is kept: back on the first day, its places are still there and nothing is asked.
    await page.getByRole("button", { name: "Previous day" }).click();
    await expect(place(page, fixture.first, fixture.north, fixture.south, utc(17))).toBeVisible();
    await page.getByRole("button", { name: "Next day" }).click();
    await expect(nextMarker).toBeVisible();
    expect(previews).toHaveLength(2);
  });

  test("dragging a visit to another technician inside its window saves from the picked place, without acknowledgement", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 13 * 60 + 5);
    await expect(foot(page)).toHaveAttribute("data-placement-state", "KEEPS_PROMISE");
    await expect(foot(page).getByRole("alert")).toHaveCount(0);
    await expect(foot(page).getByRole("checkbox")).toHaveCount(0);
    expect(placementPreviewRequest.parse(sent.previews[0])).toEqual({ metroId: fixture.metroId, monday: DATE, appointmentId: fixture.south,
      timedDates: [DATE], withRestOfWeek: true });
    await footSave(page).click();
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
    // Drawn in South's reason code color, as the visit is, not the brand blue: its edge and its tint.
    const south = grid(page).locator(`[data-appointment-id="${fixture.south}"]`);
    const shades = await shadesOf(south), edge = rgb(shades.color);
    await expect(hover).toHaveCSS("border-top-color", edge);
    await expect(hover).toHaveCSS("background-color", rgb(shades.tint));
    // So is the outline of the column under the pointer.
    expect(await cell(page, fixture.second).evaluate(element => getComputedStyle(element).boxShadow)).toContain(edge);
    // Later the same route only offers a start outside the window, which is said on the preview.
    await pointAt(page, fixture.second, 15 * 60 + 30);
    await expect(hover).toHaveAttribute("data-hover-ghost", "CHANGES_PROMISE");
    await expect(hover).toContainText("3:30 PM: Best, +9 min drive, changes the promised window");
    // Before North on the first route nothing fits: the preview turns into the problem it would be.
    await pointAt(page, fixture.first, 9 * 60);
    await expect(cell(page, fixture.first).locator("[data-hover-ghost]")).toHaveAttribute("data-hover-ghost", "CANNOT_HOLD");
    // A place that cannot hold stays red, whatever the reason code.
    await expect(cell(page, fixture.first).locator("[data-hover-ghost]")).toHaveCSS("border-top-color", "rgb(198, 40, 40)");
    await expect(cell(page, fixture.first).locator("[data-hover-ghost]")).toContainText("No start fits here");
    await expect(hover).toHaveCount(0);
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    expect(sent.previews).toHaveLength(1);

    // Dropping where the preview was keeps it as the chosen place.
    await pointAt(page, fixture.second, 13 * 60 + 5);
    await page.mouse.up();
    await expect(grid(page).locator("[data-hover-ghost]")).toHaveCount(0);
    await expect(cell(page, fixture.second).locator('[data-placement-ghost="KEEPS_PROMISE"]')).toBeVisible();
    await expect(foot(page)).toHaveAttribute("data-placement-state", "KEEPS_PROMISE");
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

    // A selected visit's Details button sits over its own time, between the drive drawn above it and below it, and is
    // the same size on a short visit as on a long one.
    const north = card(page, fixture.first, fixture.north);
    const northBefore = north.locator('[data-drive="before"]');
    await north.click();
    const [button, above, below] = await Promise.all([details(page), northBefore, northAfter].map(item => settledBox(page, item)));
    if (button === undefined || above === undefined || below === undefined) throw new Error("A box is missing");
    expect(button.y).toBeGreaterThanOrEqual(above.y + above.height);
    expect(button.y + button.height).toBeLessThanOrEqual(below.y);
    expect(Math.round(button.height)).toBe(18);
    await page.keyboard.press("Escape");
    await expect(details(page)).toHaveCount(0);
    // North's own places were asked for; from here on, South's one answer serves every move.
    const asked = sent.previews.length;

    // First move, to the second route's empty day: it drives from that route's depot and back to it.
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 13 * 60 + 5);
    const onSecond = cell(page, fixture.second).locator("[data-placement-ghost]");
    await expect(onSecond).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    await expect(onSecond.locator('[data-drive="before"]')).toHaveText("9 min from depot");
    await expect(onSecond.locator('[data-drive="after"]')).toHaveText("8 min to depot");
    // Save sits inside the visit's own time on the preview, never on its drive and never below it, with no foot.
    await expect(grid(page).locator("[data-ghost-foot]")).toHaveCount(0);
    const [save, driveIn, driveOut] = await Promise.all([footSave(page), onSecond.locator('[data-drive="before"]'),
      onSecond.locator('[data-drive="after"]')].map(item => settledBox(page, item)));
    if (save === undefined || driveIn === undefined || driveOut === undefined) throw new Error("A box is missing");
    expect(save.y).toBeGreaterThanOrEqual(driveIn.y + driveIn.height);
    expect(save.y + save.height).toBeLessThanOrEqual(driveOut.y);
    // Nothing on the grid moves until Save: North keeps its booked leg, and South's old place keeps its own.
    await expect(northAfter).toHaveAttribute("title", "12 min to next stop");
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"] [data-drive="after"]`)).toHaveAttribute("title", "15 min to home");

    // Second move: the preview itself is picked up and dropped back on its own place, after North. That puts the visit
    // back: no preview is left on either route, it is selected where it is booked and its places are offered again.
    await dragTo(page, onSecond, fixture.first, 13 * 60 + 30);
    const south = card(page, fixture.first, fixture.south);
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await expect(place(page, fixture.second, undefined, undefined, utc(18))).toBeVisible();
    await expect(foot(page)).toHaveCount(0);
    await expect(northAfter).toHaveAttribute("title", "12 min to next stop");
    await expect(south.locator('[data-drive="after"]')).toHaveAttribute("title", "15 min to home");

    // Picked again, then dropped on its old slot itself: put back the same way. Nothing is drawn over the slot meanwhile.
    await dragTo(page, south, fixture.second, 13 * 60 + 5);
    await expect(onSecond).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    const picked = await settledBox(page, onSecond);
    await page.mouse.move(picked.x + picked.width / 2, picked.y + picked.height / 2);
    await page.mouse.down();
    await pointAt(page, fixture.first, 13 * 60 + 15, 12);
    await expect(cell(page, fixture.first).locator("[data-hover-ghost]")).toHaveCount(0);
    await expect(grid(page)).not.toContainText("Drop to put it back");
    // The old slot stays in view as the place to drop it, not faded like a visit in hand.
    await expect(south).toHaveAttribute("data-emphasis", "selected");
    await page.mouse.up();
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    await expect(south).toHaveAttribute("data-emphasis", "selected");

    // Third move, outside the promised window: the violation comes back, and still nothing is asked again.
    await dragTo(page, south, fixture.second, 15 * 60 + 30);
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toHaveAttribute("data-placement-ghost", "CHANGES_PROMISE");
    await expect(breaksPromise(page)).toBeVisible();
    expect(sent.previews).toHaveLength(asked + 1);

    // Escape cancels: every leg is put back as it is booked and nothing is saved.
    await blur(page);
    await page.keyboard.press("Escape");
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    await expect(northAfter).toHaveAttribute("title", "12 min to next stop");
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"] [data-drive="after"]`)).toHaveAttribute("title", "15 min to home");
    expect(sent.saves).toHaveLength(0);
  });

  test("a picked place dropped back on the old slot puts the visit back, even where its gap offers only a start outside the window", async ({ page }) => {
    // South's own gap, after North, offers only 3:30 PM, outside its 1:00 to 3:00 PM promise: by the starts alone, a drop
    // there would be a move that breaks the promise. Over the old slot itself, it is the visit put back.
    const late = movePreview(fixture);
    const lateAnswer = { ...late.answer, technicianDays: late.answer.technicianDays.map(day => day.technicianId !== fixture.first ? day
      : { ...day, gaps: day.gaps.map(item => item.afterAppointmentId !== fixture.north ? item : { ...item, starts: [start(20, 30, totals(54, 13700), 20, false)] }) }) };
    const sent = await mockPlacement(page, placementPreview.parse({ ...late, answer: lateAnswer }),
      { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = card(page, fixture.first, fixture.south);
    await dragTo(page, south, fixture.second, 13 * 60 + 5);
    const ghost = cell(page, fixture.second).locator("[data-placement-ghost]");
    await expect(ghost).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");

    // Dropped near the bottom of the old slot (booked 1:15 to 2:00 PM), and near its top.
    for (const minute of [13 * 60 + 55, 13 * 60 + 18]) {
      await dragTo(page, ghost, fixture.first, minute);
      await expect(grid(page).locator("[data-placement-ghost], [data-ghost-foot]")).toHaveCount(0);
      await expect(south).toHaveAttribute("data-emphasis", "selected");
      await expect(place(page, fixture.second, undefined, undefined, utc(18))).toBeVisible();
      await dragTo(page, south, fixture.second, 13 * 60 + 5);
      await expect(ghost).toBeVisible();
    }
    // Just below the old slot is the same gap, and there it is still a move, one that breaks the promise.
    await dragTo(page, ghost, fixture.first, 14 * 60 + 20);
    await expect(cell(page, fixture.first).locator("[data-placement-ghost]")).toHaveAttribute("data-placement-ghost", "CHANGES_PROMISE");
    await expect(breaksPromise(page)).toBeVisible();
    expect(sent.saves).toHaveLength(0);
    expect(sent.previews).toHaveLength(1);
  });

  test("a place drawn beside the old slot, over the same minutes, takes the drop at its own start in its own lane, not the visit put back", async ({ page }) => {
    // The first route also offers 1:30 PM in another gap: drawn in the lane beside South's old slot (1:15 to 2:00 PM).
    const beside = movePreview(fixture);
    const besideAnswer = { ...beside.answer, technicianDays: beside.answer.technicianDays.map(day => day.technicianId !== fixture.first ? day
      : { ...day, gaps: day.gaps.map(item => item.beforeAppointmentId !== fixture.north ? item : { ...item, starts: [start(18, 30, totals(65, 14000), 18, true)] }) }) };
    const sent = await mockPlacement(page, placementPreview.parse({ ...beside, answer: besideAnswer }),
      { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = card(page, fixture.first, fixture.south);
    await settledBox(page, south);
    await south.click();
    const window = place(page, fixture.first, undefined, fixture.north, utc(18, 30));
    await expect(window).toHaveAttribute("data-lane", "1");
    await expect(south).toHaveAttribute("data-lane", "0");

    // Dragged onto the middle of that window, inside the minutes the old slot covers: the window's own place is previewed.
    const [from, to] = await Promise.all([settledBox(page, south), settledBox(page, window)]);
    if (from === undefined || to === undefined) throw new Error("A box is missing");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    const hover = cell(page, fixture.first).locator("[data-hover-ghost]");
    await expect(hover).toHaveAttribute("data-hover-ghost", "KEEPS_PROMISE");
    await expect(hover).toContainText("1:30 PM");
    // It is drawn in the window's own lane, beside the old slot, never across the whole column.
    await expect(hover).toHaveAttribute("data-lane", "1");
    const [shown, slot] = await Promise.all([settledBox(page, hover), settledBox(page, south)]);
    if (shown === undefined || slot === undefined) throw new Error("A box is missing");
    expect(Math.abs(shown.x - to.x)).toBeLessThan(2);
    expect(Math.abs(shown.width - to.width)).toBeLessThan(2);
    expect(shown.x).toBeGreaterThanOrEqual(slot.x + slot.width);
    await page.mouse.up();

    // Dropped there, the window's place is picked, not South put back, and Save books its start.
    await expect(cell(page, fixture.first).locator("[data-placement-ghost]")).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    await expect(south).toHaveAttribute("data-stand", "returns");
    await footSave(page).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("moved");
    expect(placementSaveRequest.parse(sent.saves[0])).toMatchObject({ appointmentId: fixture.south, plannedStart: utc(18, 30) });
    expect(sent.previews).toHaveLength(1);
  });

  test("a recommended place a visit was moved to stays drawn while it is dragged elsewhere, until Escape", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const visit = card(page, fixture.first, fixture.south);
    // A press before the grid has its handlers is lost, and then no place is ever drawn.
    await settledBox(page, visit);
    await visit.click();
    const best = place(page, fixture.second, undefined, undefined, utc(18));
    const later = place(page, fixture.second, undefined, undefined, utc(20, 30));
    await settledBox(page, best);
    await best.click();
    // Picked: its preview stands in the window.
    const picked = cell(page, fixture.second).locator("[data-placement-ghost]");
    await expect(picked).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    await expect(best).toHaveCount(0);

    // Picked up again and carried to 3:30 PM: the 1:00 PM place it came from is drawn again, to drop back on.
    const held = await settledBox(page, picked);
    await page.mouse.move(held.x + held.width / 2, held.y + held.height / 2);
    await page.mouse.down();
    await pointAt(page, fixture.second, 15 * 60 + 45, 12);
    const hover = cell(page, fixture.second).locator("[data-hover-ghost]");
    await expect(hover).toContainText("3:30 PM");
    await expect(best).toBeVisible();
    // Back over it, the drop would take it again.
    const back = await settledBox(page, best);
    await page.mouse.move(back.x + back.width / 2, back.y + back.height / 2, { steps: 12 });
    await expect(hover).toContainText("1:00 PM");
    await page.mouse.up();
    await expect(picked).toHaveAttribute("data-placement-ghost", "KEEPS_PROMISE");
    await expect(best).toHaveCount(0);

    // Dropped on another place, the first stays drawn, and Escape lets go of the move and every place with it.
    await dragTo(page, picked, fixture.second, 15 * 60 + 45);
    await expect(picked).toHaveAttribute("data-placement-ghost", "CHANGES_PROMISE");
    await expect(later).toHaveCount(0);
    await expect(best).toBeVisible();
    await blur(page);
    await page.keyboard.press("Escape");
    await expect(grid(page).locator("[data-place-window]")).toHaveCount(0);
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    expect(sent.saves).toHaveLength(0);
    expect(sent.previews).toHaveLength(1);
  });

  test("a picked place says the time it gives every later visit, from the one answer, without moving them, and Cancel clears it", async ({ page }) => {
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
    await expect(south).toContainText("1:15 - 2:00 PM");

    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(place(page, fixture.first, fixture.north, fixture.south, utc(16, 30))).toBeVisible();
    await expect(south).not.toHaveAttribute("data-retimed");
    await expect(south).toContainText("1:15 - 2:00 PM");

    // The 11:30 AM window keeps South at its booked time, so it says nothing new.
    await place(page, fixture.first, fixture.north, fixture.south, utc(16, 30)).click();
    await expect(grid(page).locator("[data-placement-ghost]")).toBeVisible();
    await expect(south).not.toHaveAttribute("data-retimed");

    // The 12:00 PM window picks the later start: South stays at its booked time and says the one it would get.
    await place(page, fixture.first, fixture.north, fixture.south, utc(17)).click();
    await expect(south).toHaveAttribute("data-retimed", "true");
    await expect(south).toContainText("1:15 - 2:00 PM");
    await expect(south).toContainText("1:30 PM if saved");
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.north}"]`)).not.toHaveAttribute("data-retimed");
    expect(sent.previews).toHaveLength(1);

    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(south).not.toHaveAttribute("data-retimed");
    await expect(south).not.toContainText("if saved");
    expect(sent.saves).toHaveLength(0);
  });

  test("while dragging, the card is in hand and the visits dim and stay put; the drop says the times it would give them", async ({ page }) => {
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
    await expect(south).toContainText("1:15 - 2:00 PM");
    await expect(south).toHaveCSS("opacity", "1");

    const source = await settledBox(page, panel(page).locator(`[data-job-id="${fixture.job}"]`));
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await pointAt(page, fixture.first, 12 * 60);
    await expect(cell(page, fixture.first).locator("[data-hover-ghost]")).toContainText("12:00 PM");
    await expect(hand).toBeVisible();
    // The card in hand is small, the customer and the minutes alone; the place under the pointer says where it lands.
    await expect(hand).toContainText("60 min");
    await expect(hand).not.toContainText("To ");
    expect((await hand.boundingBox())?.width).toBeLessThanOrEqual(140);
    // The place under the pointer would push South later, but it stays where it is booked, dimmed, until the drop.
    await expect(south).toHaveCSS("opacity", "0.5");
    await expect(south).not.toHaveAttribute("data-retimed");
    await expect(south).toContainText("1:15 - 2:00 PM");

    await page.mouse.up();
    await expect(hand).toHaveCount(0);
    // The drop picks the place: the visits stay dimmed behind its preview, South at its booked time saying its new one.
    await expect(south).toHaveCSS("opacity", "0.5");
    await expect(south).toHaveAttribute("data-retimed", "true");
    await expect(south).toContainText("1:15 - 2:00 PM");
    await expect(south).toContainText("1:30 PM if saved");
  });

  test("a move to another arrival window is a policy violation that saves only once acknowledged", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "CHANGES_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 15 * 60 + 30);
    // The warning hangs under the picked place, short, with its tick; Save shares the tick's line and waits for it.
    const violation = breaksPromise(page);
    await expect(violation).toBeVisible();
    await expect(violation).not.toContainText("Dealership policy");
    await expect(foot(page)).not.toContainText("Compare");
    await expect(grid(page).locator('[data-placement-ghost="CHANGES_PROMISE"]')).toBeVisible();
    const save = footSave(page);
    await expect(save).toBeDisabled();
    const tick = await settledBox(page, violation.getByText("I acknowledge"));
    const button = await settledBox(page, save);
    expect(Math.abs((tick.y + tick.height / 2) - (button.y + button.height / 2))).toBeLessThan(6);
    await violation.getByRole("checkbox").check();
    await save.click();
    await expect(page.locator("[data-placement-saved]")).toContainText("Place South's appointment has been moved. Notify the customer.");
    expect(placementSaveRequest.parse(sent.saves[0])).toMatchObject({ appointmentId: fixture.south, acknowledged: true, plannedStart: utc(20, 30) });
  });

  test("a place that changes the promised window is offered only when none keeps it, and is drawn red, not a reason code's orange", async ({ page }) => {
    // Every start that fits leaves South's 1:00 to 3:00 PM promise: the second route takes it only at 3:30 PM.
    const late = movePreview(fixture);
    const answer = { ...late.answer, technicianDays: late.answer.technicianDays.map(day => ({ ...day,
      gaps: day.gaps.map(item => ({ ...item, starts: item.starts.filter(each => each.keepsWindow === false) })) })) };
    await mockPlacement(page, placementPreview.parse({ ...late, answer }),
      { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "CHANGES_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = card(page, fixture.first, fixture.south);
    await settledBox(page, south);
    await south.click();
    const window = place(page, fixture.second, undefined, undefined, utc(20, 30));
    await expect(window).toHaveAttribute("data-place-changes", "true");
    await expect(window).toContainText("Changes the Window");
    const red = "rgb(194, 54, 43)";
    await expect(window).toHaveCSS("border-top-color", red);
    await expect(window.getByText("Changes the Window")).toHaveCSS("color", red);
    // Picked, its warning and the edge of the foot under it are the same red.
    await window.click();
    await expect(breaksPromise(page)).toBeVisible();
    await expect(grid(page).locator("[data-ghost-foot]")).toHaveCSS("border-top-color", red);
    await expect(breaksPromise(page).getByText("Breaks the 1:00 PM to 3:00 PM promise")).toHaveCSS("color", red);
  });

  test("a recommended place clicked, then Enter, saves the move; the note names the customer and counts down five seconds", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const south = card(page, fixture.first, fixture.south);
    await south.click();
    await place(page, fixture.second, undefined, undefined, utc(18)).click();
    await expect(foot(page)).toHaveAttribute("data-placement-state", "KEEPS_PROMISE");
    await expect(footSave(page)).toHaveAttribute("aria-keyshortcuts", "Enter");
    await page.keyboard.press("Enter");

    const note = page.locator("[data-placement-saved]");
    await expect(note).toContainText("Place South's appointment has been moved.");
    await expect(note.getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(note.locator("[data-toast-timer]")).toBeVisible();
    // The note is one line, never wrapped, and nothing of it is cut off.
    const line = note.locator("p");
    expect(await line.evaluate(element => ({ wraps: getComputedStyle(element).whiteSpace !== "nowrap", cut: element.scrollWidth > element.clientWidth })))
      .toEqual({ wraps: false, cut: false });
    expect(sent.saves).toHaveLength(1);
    expect(placementSaveRequest.parse(sent.saves[0])).toMatchObject({ appointmentId: fixture.south, acknowledged: false, plannedStart: utc(18),
      spot: { technicianId: fixture.second, serviceDate: DATE } });
    // The note sits in the bottom right corner and goes by itself after five seconds.
    const box = await note.boundingBox();
    const viewport = page.viewportSize();
    expect(box !== null && viewport !== null && box.x + box.width > viewport.width - 60 && box.y + box.height > viewport.height - 60).toBe(true);
    await expect(note).toHaveCount(0, { timeout: 7_000 });
  });

  test("the save note and the calendar's own notes are both readable at once, on a small laptop too", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.route(url => url.pathname === "/api/schedule/drive",
      route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Scheduling is not connected for this client." }) }));
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await card(page, fixture.first, fixture.south).click();
    await place(page, fixture.second, undefined, undefined, utc(18)).click();
    await footSave(page).click();
    await expect(page.locator("[data-save-toast]")).toBeVisible();
    const [saved, note] = await Promise.all([page.locator("[data-save-toast]").boundingBox(), page.locator("[data-drive-unavailable]").boundingBox()]);
    if (saved === null || note === null) throw new Error("Expected both notes on screen");
    expect(note.y + note.height).toBeLessThanOrEqual(saved.y);
  });

  test("Enter saves a place picked by drag and drop too", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 13 * 60 + 5);
    await expect(foot(page)).toHaveAttribute("data-placement-state", "KEEPS_PROMISE");
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-placement-saved]")).toContainText("Place South's appointment has been moved.");
    expect(sent.saves).toHaveLength(1);
  });

  test("Enter never saves a move that changes the promise, even acknowledged; only Save does", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "CHANGES_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 15 * 60 + 30);
    const violation = breaksPromise(page);
    await expect(violation).toBeVisible();
    await expect(footSave(page)).not.toHaveAttribute("aria-keyshortcuts");
    await page.keyboard.press("Enter");
    await violation.getByRole("checkbox").check();
    await blur(page);
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-placement-saved]")).toHaveCount(0);
    // Save is still the way, and it is the only save sent.
    await footSave(page).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("Place South's appointment has been moved. Notify the customer.");
    expect(sent.saves).toHaveLength(1);
  });

  test("Enter does nothing on a place that cannot hold, or while the visit's details are open", async ({ page }) => {
    const sent = await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.first, 9 * 60);
    // No start fits before North, so there is no preview and no Save: the reason is said above the calendar.
    await expect(page.locator("[data-move-status]")).toContainText("It can be dropped here, but not saved.");
    await expect(foot(page)).toHaveCount(0);
    await blur(page);
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-placement-saved]")).toHaveCount(0);

    await place(page, fixture.second, undefined, undefined, utc(18)).click();
    await expect(foot(page)).toHaveAttribute("data-placement-state", "KEEPS_PROMISE");
    await details(page).click();
    await expect(page.getByRole("dialog")).toContainText("Appointment Details");
    await blur(page);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Still being placed, so nothing was saved under the dialog.
    await expect(foot(page)).toHaveAttribute("data-placement-state", "KEEPS_PROMISE");
    expect(sent.saves).toHaveLength(0);
    // With the details closed, the same place saves by Enter.
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-placement-saved]")).toContainText("Place South's appointment has been moved.");
    expect(sent.saves).toHaveLength(1);
  });

  test("a save the schedule overtook is explained, and the visit stays where it was", async ({ page }) => {
    await mockPlacement(page, movePreview(fixture), { status: 409, body: { error: "That place no longer fits. The schedule changed since the preview; preview it again." } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await dragTo(page, grid(page).locator(`[data-appointment-id="${fixture.south}"]`), fixture.second, 13 * 60 + 5);
    await footSave(page).click();
    await expect(foot(page).getByRole("alert")).toContainText("That place no longer fits.");
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
  });

  test("a new work order finds its times in the window and books one there, never placed from Unassigned", async ({ page }) => {
    const created = await newJobCreated(page, fixture.job);
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-1" } },
      offersFound(fixture.job));
    const form = await startNewWorkOrder(page, fixture.metroId);
    // The times take the map's place. The fields stay open to edit, and nothing is said above them.
    await expect(form.getByLabel("First Name", { exact: true })).toBeEnabled();
    await expect(form.getByLabel("Reason Code", { exact: true })).toBeEnabled();
    await expect(form.getByRole("button", { name: "Edit Work Order" })).toHaveCount(0);
    await expect(form.locator("h2").locator("..")).toHaveText(/^New Work Order\s*WaterFlex Account\s*Typed Address\s*×$/);
    const times = form.getByRole("group", { name: "Recommended times" });
    await expect(times.getByRole("radio")).toHaveCount(2);
    await expect(times.getByRole("radio").first()).toBeChecked();
    await expect(form.locator('[data-offer="offer-1"]')).toContainText("10:00 AM to 12:00 PM");
    await expect(form.locator('[data-offer="offer-1"]')).toContainText("Tue, Oct 6");
    await expect(form.locator('[data-offer="offer-1"]')).toContainText(/held for 4:\d\d/);
    await expect(form.getByRole("button", { name: "Book Appointment" })).toBeEnabled();
    await form.locator('[data-offer="offer-2"]').click();
    await expect(form.locator('[data-offer="offer-2"]').getByRole("radio")).toBeChecked();
    await form.getByRole("button", { name: "Book Appointment" }).click();

    // Booked: the window closes, and the day it was booked opens with the note in the corner. Nothing went to Unassigned.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("[data-placement-saved]")).toContainText("Fresh Customer's appointment has been booked for Tue, Oct 6.");
    await expect(page).toHaveURL(/date=2026-10-06/);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ firstName: "Fresh", serviceCode: "UI_PLACE_TEST", line1: "2 Elm St", confirmedPin: { manuallyConfirmed: true },
      customerRequest: "Gate code 1234, dog in the yard" });
    // The one note is the customer request: no message to the technician is sent.
    expect(created[0]).not.toHaveProperty("technicianMessage");
    expect(sent.searches).toEqual([{ jobId: fixture.job }]);
    expect(sent.books).toEqual([{ jobId: fixture.job, offerId: "offer-2" }]);
    expect(sent.previews).toEqual([]);
  });

  test("Place It Myself hands the job, with the times already held, to the Unassigned column to drag as any waiting job", async ({ page }) => {
    await newJobCreated(page, fixture.job);
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.job, kind: "NEW", undoId: "undo-1" } },
      offersFound(fixture.job));
    const form = await startNewWorkOrder(page, fixture.metroId);
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    await form.getByRole("button", { name: "Place It Myself" }).click();

    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The column opens on the job, its card leading, with the same held times: the booking service is not asked again.
    await expect(panel(page).getByRole("heading", { name: "Fresh Customer, Softener install" })).toBeVisible();
    await expect(panel(page).locator(`[data-placing-job="${fixture.job}"] [data-job-id="${fixture.job}"]`)).toBeVisible();
    await expect(panel(page).locator('[data-recommended-times="ready"] [data-offer="offer-1"]')).toBeVisible();
    await expect(panel(page).locator('[data-recommended-times="ready"] [data-offer="offer-2"]')).toBeVisible();
    expect(sent.searches).toEqual([{ jobId: fixture.job }]);
    expect(sent.releases).toEqual([]);
    // From here it is placed as today: the places a drag can land, and Save.
    await expect(place(page, fixture.first, fixture.north, fixture.south, utc(17))).toHaveText("12:00 PM Same as best");
    expect(sent.previews).toEqual([{ metroId: fixture.metroId, monday: DATE, jobId: fixture.job, timedDates: [DATE], withRestOfWeek: true }]);
    await dragTo(page, panel(page).locator(`[data-placing-job="${fixture.job}"] [data-job-id="${fixture.job}"]`), fixture.second, 9 * 60);
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toBeVisible();
    // Below Search again the column has only Save: where it was dropped, its drive and Enter are not said there.
    await expect(panel(page).locator("[data-placement-choice]")).toHaveCount(0);
    await expect(panel(page)).not.toContainText("min there");
    await expect(panel(page)).not.toContainText("Enter saves it here.");
    await panel(page).getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("has been scheduled.");
    // Placed by hand, the times the form held are given back.
    expect(sent.releases).toEqual([{ jobId: fixture.job, offerId: "offer-1" }]);
  });

  test("Place It Myself before any times are found takes the work order in and hands it to Unassigned, which asks the booking service", async ({ page }) => {
    const created = await newJobCreated(page, fixture.job);
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true } }, offersFound(fixture.job));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await titleNew(page).click();
    // With a location to place at, Place it myself stands where Request follow-up was.
    await expect(page.getByRole("dialog").getByRole("button", { name: "Request Follow-Up" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await startNewWorkOrder(page, fixture.metroId, false, "Place It Myself");

    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ line1: "2 Elm St", confirmedPin: { manuallyConfirmed: true } });
    expect(created[0]).not.toHaveProperty("followUp");
    // The column opens on the job, its card leading, and finds its times there, once.
    await expect(panel(page).locator(`[data-placing-job="${fixture.job}"] [data-job-id="${fixture.job}"]`)).toBeVisible();
    await expect(panel(page).locator('[data-recommended-times="ready"] [data-offer="offer-1"]')).toBeVisible();
    expect(sent.searches).toEqual([{ jobId: fixture.job }]);
    await dragTo(page, panel(page).locator(`[data-placing-job="${fixture.job}"] [data-job-id="${fixture.job}"]`), fixture.second, 9 * 60);
    await expect(cell(page, fixture.second).locator("[data-placement-ghost]")).toBeVisible();
    await expect(panel(page).getByRole("button", { name: "Save" })).toBeEnabled();
  });

  test("a time taken while booking shows the current times, and a search that finds none leads to Place it myself", async ({ page }) => {
    await newJobCreated(page, fixture.job);
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true } }, offersFound(fixture.job));
    await page.route("**/api/book/select", route => route.fulfill({ status: 409, json: { error: "That window is no longer available. These are the current times.",
      offers: [offer("offer-3", 16, 18)], search: { outcome: "AVAILABLE", prescribedSearchCompleted: true, elapsedMs: 80, retryable: false } } }));
    const form = await startNewWorkOrder(page, fixture.metroId);
    await form.getByRole("button", { name: "Book Appointment" }).click();
    await expect(form.getByRole("alert")).toHaveText("That window is no longer available. These are the current times.");
    await expect(form.locator("[data-offer]")).toHaveCount(1);
    await expect(form.locator('[data-offer="offer-3"]').getByRole("radio")).toBeChecked();
    await expect(form.getByRole("button", { name: "Book Appointment" })).toBeEnabled();

    // Searching again finds nothing: the times say so, and Place it myself is the way on.
    await page.route("**/api/book/refresh", route => route.fulfill({ json: { jobId: fixture.job, offers: [],
      search: { outcome: "NO_CANDIDATE_FOUND", prescribedSearchCompleted: true, elapsedMs: 40, retryable: false } } }));
    await form.getByRole("button", { name: "Search Again" }).click();
    await expect(form.getByRole("status").filter({ hasText: "The booking service found no time within the dealer's booking horizon." })).toBeVisible();
    await expect(form.getByRole("button", { name: /^Book / })).toHaveCount(0);
    await expect(form.getByRole("button", { name: "Place It Myself" })).toBeEnabled();
    expect(sent.books).toEqual([]);
  });

  test("closing a saved work order asks to keep it in Unassigned or discard it, and either gives the held times back", async ({ page }) => {
    await newJobCreated(page, fixture.job);
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true } }, offersFound(fixture.job));
    let form = await startNewWorkOrder(page, fixture.metroId);
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    // Escape asks first; Go back returns to the times as they were.
    await page.keyboard.press("Escape");
    const ask = page.getByRole("alertdialog", { name: "Keep Fresh Customer's work order?" });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Go Back" }).click();
    await expect(ask).toHaveCount(0);
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    expect(sent.releases).toEqual([]);

    await form.getByRole("button", { name: "Close new work order" }).click();
    await ask.getByRole("button", { name: "Keep in Unassigned" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("[data-placement-saved]")).toContainText("Fresh Customer's work order is waiting in Unassigned.");
    expect(sent.releases).toEqual([{ jobId: fixture.job, offerId: "offer-1" }]);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: fixture.job } })).status).toBe("PENDING");
    await expect(panel(page).locator(`[data-job-id="${fixture.job}"]`)).toBeVisible();

    // Discarded, the job is cancelled, not deleted, and leaves the column.
    form = await startNewWorkOrder(page, fixture.metroId, false);
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    await form.getByRole("button", { name: "Close new work order" }).click();
    await ask.getByRole("button", { name: "Discard Work Order" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("[data-placement-saved]")).toContainText("Fresh Customer's work order was discarded.");
    expect(sent.releases).toHaveLength(2);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: fixture.job } })).status).toBe("CANCELLED");
    await expect(panel(page).locator(`[data-job-id="${fixture.job}"]`)).toHaveCount(0);
  });

  test("the work order stays editable: details save with the booking, and a new reason code asks for times again", async ({ page }) => {
    const extra = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_PLACE_EXTRA", name: "Salt delivery", estDurationMin: 30 } });
    try {
      await newJobCreated(page, fixture.job);
      const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true } }, offersFound(fixture.job));
      const form = await startNewWorkOrder(page, fixture.metroId);
      await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
      // A detail does not change the times: they stay held, and the change is saved with the booking.
      await form.getByLabel("Work Order Type").fill("Repair");
      await form.getByLabel("Customer Request").fill("Mornings only");
      await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
      expect(sent.releases).toEqual([]);
      // Another reason code changes how long the visit is, so the held times are given back and Find times asked again.
      await form.getByRole("button", { name: "Add Another Reason Code" }).click();
      await chooseReasonCode(form, "UI_PLACE_EXTRA", "Second Reason Code");
      expect(sent.releases).toEqual([{ jobId: fixture.job, offerId: "offer-1" }]);
      await expect(form.locator("[data-offer]")).toHaveCount(0);
      await expect(form.getByRole("status").filter({ hasText: "The work order changed since these times were found. Find times again." })).toBeVisible();
      await expect(form.getByRole("button", { name: /^Book / })).toHaveCount(0);
      await form.getByRole("button", { name: "Find Times" }).click();
      await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
      expect(sent.searches).toEqual([{ jobId: fixture.job }, { jobId: fixture.job }]);
      const saved = await prisma.job.findUniqueOrThrow({ where: { id: fixture.job },
        select: { workOrderType: true, customerRequest: true, technicianMessage: true, reasonCodes: { select: { reasonCode: { select: { code: true } } } } } });
      expect(saved).toEqual({ workOrderType: "Repair", customerRequest: "Mornings only", technicianMessage: null, reasonCodes: [{ reasonCode: { code: "UI_PLACE_EXTRA" } }] });
    } finally {
      await prisma.jobReasonCode.deleteMany({ where: { reasonCodeId: extra.id } });
      await prisma.serviceCatalog.delete({ where: { id: extra.id } });
    }
  });

  test("a new address after the work order is saved brings the map back, and finding times takes the job in again there", async ({ page }) => {
    const created = await newJobCreated(page, fixture.job);
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true } }, offersFound(fixture.job));
    const form = await startNewWorkOrder(page, fixture.metroId);
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    await form.getByLabel("Street Address").fill("4 Oak St");
    // The held times are given back, and the third column is the map again, looking up the new address.
    expect(sent.releases).toEqual([{ jobId: fixture.job, offerId: "offer-1" }]);
    await expect(form.getByRole("group", { name: "Service Location" }).getByLabel("Service location map")).toBeVisible();
    await expect(form.getByText("4 Oak St, Omaha, NE 68102")).toBeVisible();
    await expect(form.getByRole("button", { name: "Place It Myself" })).toBeDisabled();
    // A saved job keeps its address, so the new one is taken in as a new job and the first is discarded.
    await form.getByRole("button", { name: "Find Times" }).click();
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    expect(created).toHaveLength(2);
    expect(created[1]).toMatchObject({ line1: "4 Oak St", confirmedPin: { manuallyConfirmed: true } });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: fixture.job } })).status).toBe("CANCELLED");
    expect(sent.searches).toHaveLength(2);
  });

  test("a map still loading as the times take its place never blocks finding times again", async ({ page }) => {
    await mockBookingLocation(page);
    // Saving the work order waits, so the map can be left loading, its tiles never answered, before it goes away.
    const saving = Promise.withResolvers<void>();
    const created: unknown[] = [];
    await page.route("**/api/schedule/placement/job", async route => {
      created.push(route.request().postDataJSON());
      await saving.promise;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobId: fixture.job, followUp: false }) });
    });
    const sent = await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true } }, offersFound(fixture.job));
    const form = await startNewWorkOrder(page, fixture.metroId);
    await expect(form.getByRole("button", { name: "Saving..." })).toBeVisible();
    let asked = 0;
    await page.route("http://localhost:8083/omaha/**/*.mvt", () => { asked++; });
    for (let step = 0; step < 3; step++) await form.getByRole("button", { name: "Zoom out" }).click();
    await expect.poll(() => asked).toBeGreaterThan(0);
    saving.resolve();
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    await expect(form.getByLabel("Service location map")).toHaveCount(0);

    // New minutes: the place is the one already confirmed, so the times can be asked for again.
    await form.getByLabel("Time Allotted (min)").fill("75");
    await form.getByRole("button", { name: "Find Times" }).click();
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    expect(sent.searches).toHaveLength(2);
    expect(created).toHaveLength(1);

    // A new customer name takes the job in again: the first is discarded only with the second one sent.
    await form.getByLabel("First Name", { exact: true }).fill("Renamed");
    await form.getByRole("button", { name: "Find Times" }).click();
    await expect(form.locator('[data-offer="offer-1"]')).toBeVisible();
    expect(created).toHaveLength(2);
    expect(created[1]).toMatchObject({ firstName: "Renamed", line1: "2 Elm St", confirmedPin: { manuallyConfirmed: true } });
    expect(sent.searches).toHaveLength(3);
  });

  test("a double click on open time opens an empty form, and only lets go while a job is being placed", async ({ page }) => {
    await mockPlacement(page, jobPreview(fixture), { status: 200, body: { saved: true } });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const open = cell(page, fixture.second);
    const box = await settledBox(page, open);
    await page.mouse.dblclick(box.x + box.width / 2, box.y + 12);
    const form = page.getByRole("dialog");
    await expect(form.getByRole("heading", { name: "New Work Order" })).toBeVisible();
    // Nothing comes from where it was opened: no technician, no time, no customer.
    await expect(form).not.toContainText("Place Second Tech");
    await expect(form.getByLabel("First Name", { exact: true })).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // A double click on a visit moves it, as a click does; it opens no form.
    const north = cell(page, fixture.first).locator(`[data-appointment-id="${fixture.north}"]`);
    await north.dblclick();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // While a waiting job is placed, a double click on open time lets go of it, as a click does, and opens nothing.
    await panel(page).locator(`[data-job-id="${fixture.job}"]`).click();
    await expect(panel(page).locator(`[data-placing-job="${fixture.job}"]`)).toBeVisible();
    await page.mouse.dblclick(box.x + box.width / 2, box.y + 12);
    await expect(panel(page).locator("[data-placing-job]")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("only a work order still waiting in Unassigned can be discarded, and one the client does not have is not found", async ({ page }) => {
    const booked = await prisma.appointment.findUniqueOrThrow({ where: { id: fixture.north }, select: { jobId: true } });
    const scheduled = await page.request.delete(`/api/work-orders/${booked.jobId}`);
    expect(scheduled.status()).toBe(409);
    expect(await scheduled.json()).toEqual({ error: "This work order is no longer waiting in Unassigned, so it cannot be discarded here." });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: booked.jobId } })).status).toBe("SCHEDULED");
    const missing = await page.request.delete("/api/work-orders/no-such-job");
    expect(missing.status()).toBe(404);
    const waiting = await page.request.delete(`/api/work-orders/${fixture.job}`);
    expect(await waiting.json()).toEqual({ discarded: true });
    // Discarded twice, the second is refused: it is no longer waiting.
    expect((await page.request.delete(`/api/work-orders/${fixture.job}`)).status()).toBe(409);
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
    await expect(cell(page, fixture.second).locator("[data-lunch-technician]")).toHaveCount(0);
    // The band sits at 11:40 AM on the timeline that starts at 8 AM, an hour tall.
    const box = await settledBox(page, band), timeline = await settledBox(page, cell(page, fixture.first));
    const hour = await hourPx(page);
    expect(Math.abs(box.y - timeline.y - (220 / 60) * hour)).toBeLessThan(2);
    expect(Math.abs(box.height - hour)).toBeLessThan(2);

    // While a visit is selected to move, the lunch steps back with the other visits, and comes back when it is let go.
    await mockPlacement(page, movePreview(fixture), { status: 200, body: { saved: true, appointmentId: fixture.south, kind: "KEEPS_PROMISE", undoId: "undo-1" } });
    await expect(band).toHaveCSS("opacity", "1");
    await card(page, fixture.first, fixture.south).click();
    await expect(place(page, fixture.second, undefined, undefined, utc(18))).toBeVisible();
    await expect(band).toHaveCSS("opacity", "0.5");
    await page.keyboard.press("Escape");
    await expect(band).toHaveCSS("opacity", "1");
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
    await expect(warning).toContainText("No Room for Lunch");
    await expect(warning).toHaveAttribute("aria-label", /No Room for Lunch between 10:30 AM and 1:30 PM/);
    // The band spans the whole window, three hours from 10:30 AM on the timeline that starts at 8 AM.
    const box = await settledBox(page, warning), timeline = await settledBox(page, cell(page, fixture.first));
    const hour = await hourPx(page);
    expect(Math.abs(box.y - timeline.y - 2.5 * hour)).toBeLessThan(2);
    expect(Math.abs(box.height - 3 * hour)).toBeLessThan(2);
    await expect(cell(page, fixture.first).locator("[data-lunch-technician]")).toHaveCount(0);
    // The header names it too, where no visit can cover it; the other technician's header does not.
    await expect(page.locator(`[data-technician-column="${fixture.first}"] [data-technician-unheld="NO_ROOM_FOR_LUNCH"]`)).toHaveAccessibleName("No Room for Lunch");
    await expect(page.locator(`[data-technician-column="${fixture.second}"] [data-technician-unheld]`)).toHaveCount(0);
    // One day without room does not hide another technician's lunch.
    await expect(cell(page, fixture.second).locator(`[data-lunch-technician="${fixture.second}"]`)).toBeVisible();
    await expect(cell(page, fixture.second).locator("[data-unheld-technician]")).toHaveCount(0);
    // The visits stay above the band and can still be opened.
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.north}"]`)).toBeVisible();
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
    await footSave(page).click();
    await expect(page.locator("[data-placement-saved]")).toContainText("moved");
    await expect(cell(page, fixture.second).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
  }

  test("Undo puts a saved move back where it was, once", async ({ page }) => {
    await saveMovesSouth(page);
    const banner = page.locator("[data-placement-saved]");
    await banner.getByRole("button", { name: "Undo" }).click();
    await expect(banner).toContainText("Place South's appointment has been moved back.");
    await expect(banner.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
    const south = await prisma.appointment.findUniqueOrThrow({ where: { id: fixture.south } });
    expect({ technicianId: south.technicianId, sequence: south.sequence }).toEqual({ technicianId: fixture.first, sequence: 1 });
    expect((await prisma.placementUndo.findUniqueOrThrow({ where: { id: undoIds[0] } })).usedAt).not.toBeNull();
  });

  test("Ctrl+Z undoes a saved move after its note has gone, once", async ({ page }) => {
    await saveMovesSouth(page);
    const undos: unknown[] = [];
    page.on("request", request => { if (request.url().endsWith("/api/schedule/placement/undo")) undos.push(request.postDataJSON()); });
    await expect(page.locator("[data-placement-saved]")).toHaveCount(0, { timeout: 7_000 });
    await page.keyboard.press("Control+z");
    await expect(page.locator("[data-placement-saved]")).toContainText("Place South's appointment has been moved back.");
    await expect(page.locator("[data-placement-saved]").getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
    const south = await prisma.appointment.findUniqueOrThrow({ where: { id: fixture.south } });
    expect({ technicianId: south.technicianId, sequence: south.sequence }).toEqual({ technicianId: fixture.first, sequence: 1 });
    expect((await prisma.placementUndo.findUniqueOrThrow({ where: { id: undoIds[0] } })).usedAt).not.toBeNull();
    // Nothing is left to undo: a second press sends nothing.
    await page.keyboard.press("Control+z");
    await expect(page.locator("[data-placement-saved]")).toContainText("has been moved back");
    expect(undos).toHaveLength(1);
  });

  test("Ctrl+Z in a text field is the field's own undo, not the schedule's", async ({ page }) => {
    await saveMovesSouth(page);
    const undos: unknown[] = [];
    page.on("request", request => { if (request.url().endsWith("/api/schedule/placement/undo")) undos.push(request.postDataJSON()); });
    await page.evaluate(() => { const field = document.createElement("input"); field.setAttribute("data-test-field", "true"); document.body.append(field); field.focus(); });
    await page.keyboard.type("abc");
    await page.keyboard.press("Control+z");
    // An undo would be on its way at once; give it the time to show it was not sent.
    await page.waitForTimeout(500);
    await page.locator("[data-test-field]").evaluate(field => field.remove());
    expect(undos).toHaveLength(0);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: fixture.south } })).technicianId).toBe(fixture.second);
  });

  test("Undo is refused once anything on those days changed since the save, and nothing is overwritten", async ({ page }) => {
    await saveMovesSouth(page);
    // Another dispatcher shifts North on the first route after the save.
    await prisma.appointment.update({ where: { id: fixture.north }, data: { plannedStart: new Date(utc(15, 30)) } });
    await page.locator("[data-placement-saved]").getByRole("button", { name: "Undo" }).click();
    await expect(page.locator("[data-placement-saved]").getByRole("alert")).toHaveText("Can't undo: the schedule changed. Move it back by hand.");
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: fixture.south } })).technicianId).toBe(fixture.second);
    expect((await prisma.placementUndo.findUniqueOrThrow({ where: { id: undoIds[0] } })).usedAt).toBeNull();
  });

  test("a change made elsewhere appears without a reload, with no note", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(cell(page, fixture.first).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible();
    await prisma.appointment.update({ where: { id: fixture.south }, data: { technicianId: fixture.second, sequence: 0 } });
    await returnUntil(page, () => expect(cell(page, fixture.second).locator(`[data-appointment-id="${fixture.south}"]`)).toBeVisible({ timeout: 1000 }));
    // The moved card says it; nothing else announces the change.
    await expect(page.getByText("The schedule was updated.")).toHaveCount(0);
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
    await place(page, fixture.first, fixture.north, fixture.south, utc(16, 30)).click();
    await expect(grid(page).locator("[data-placement-ghost]")).toBeVisible();

    await prisma.appointment.update({ where: { id: fixture.north }, data: { plannedEnd: new Date(utc(16, 30)) } });
    await returnUntil(page, () => expect(panel(page).locator("[data-placement-notice]"))
      .toHaveText("The schedule changed and that place is gone. Pick again.", { timeout: 1000 }));
    // Asked again once per change seen; a repeated focus before the reload lands may ask once more, never less.
    expect(previews.length).toBeGreaterThanOrEqual(2);
    expect(previews.at(-1)).toMatchObject({ jobId: fixture.job, timedDates: [DATE], withRestOfWeek: true });
    await expect(grid(page).locator("[data-placement-ghost]")).toHaveCount(0);
    await expect(panel(page).getByRole("button", { name: "Save" })).toHaveCount(0);
  });
});
