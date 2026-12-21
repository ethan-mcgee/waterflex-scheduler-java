import { test, expect, type Locator, type Page } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability } from "../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { settledBox } from "./scheduleGrid";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

const DATE = "2026-10-07"; // a Wednesday
const at = (hour: number, minute = 0) => new Date(`${DATE}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`);

type Fixture = { metroId: string; first: string; second: string; visit: string; waitingJob: string; cleanup: () => Promise<void> };

/**
 * A metro with two technicians: the first has one booked visit at 10:15 local (15:15 UTC) on DATE, and the client has
 * one more job waiting for a visit, of another type.
 */
async function seed(): Promise<Fixture> {
  const metro = await prisma.metro.create({ data: { name: "Work orders metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Work orders dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Work orders depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "DEPOT", returnTo: "HOME" } } } });
  const technician = (name: string, color: string) => prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name, color,
    homeLat: 41.3, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  const first = await technician("Wo First Tech", "#c2185b");
  const second = await technician("Wo Second Tech", "#5e35b1");
  const softener = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_WO_SOFTENER", name: "Wo softener service", estDurationMin: 45 } });
  const repair = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_WO_REPAIR", name: "Wo repair call", estDurationMin: 60 } });
  const customer = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName: "Wo", lastName: "Customer", email: "wo@example.invalid", phone: "4025550100" } });
  const address = await prisma.address.create({ data: { customerId: customer.id, line1: "1 Work Order St", city: "Omaha", state: "NE", postalCode: "68102",
    lat: 41.27, lng: -95.9, geocodePrecision: "ROOFTOP", pinConfirmedAt: new Date("2026-09-01T00:00:00Z") } });
  const bookedJob = await prisma.job.create({ data: { customerId: customer.id, addressId: address.id, serviceId: softener.id, durationMin: 45, status: "SCHEDULED", workOrderType: "Maintenance" } });
  const visit = await prisma.appointment.create({ data: { jobId: bookedJob.id, technicianId: first.id, serviceDate: new Date(`${DATE}T00:00:00Z`),
    windowStart: at(15), windowEnd: at(17), plannedStart: at(15, 15), plannedEnd: at(16), sequence: 0 } });
  const waitingAddress = await prisma.address.create({ data: { customerId: customer.id, line1: "9 Waiting Ave", city: "Bellevue", state: "NE", postalCode: "68005",
    lat: 41.15, lng: -95.92, geocodePrecision: "ROOFTOP" } });
  const waitingJob = await prisma.job.create({ data: { customerId: customer.id, addressId: waitingAddress.id, serviceId: repair.id, durationMin: 60, status: "PENDING", workOrderType: "Repair",
    reasonCodes: { create: { position: 2, reasonCodeId: softener.id } } } });
  return { metroId: metro.id, first: first.id, second: second.id, visit: visit.id, waitingJob: waitingJob.id, cleanup: async () => {
    await prisma.appointment.delete({ where: { id: visit.id } });
    await prisma.job.deleteMany({ where: { id: { in: [bookedJob.id, waitingJob.id] } } });
    await prisma.address.deleteMany({ where: { id: { in: [address.id, waitingAddress.id] } } });
    await prisma.customer.delete({ where: { id: customer.id } });
    await prisma.serviceCatalog.deleteMany({ where: { id: { in: [softener.id, repair.id] } } });
    await prisma.technician.deleteMany({ where: { id: { in: [first.id, second.id] } } });
    await prisma.depot.delete({ where: { id: depot.id } }); await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  } };
}

const frame = (page: Page) => page.locator("[data-portal-frame]");
const calendar = (page: Page) => page.locator('[data-schedule-view="day"]');
const unassigned = (page: Page) => page.getByRole("complementary", { name: "Place a job" });
const reasonFilter = (page: Page) => page.getByRole("combobox", { name: "Reason Code", exact: true });
/** Picks a reason code from the filter, which is a listbox rather than a native select so its options can show colors. */
async function pickReason(page: Page, name: string) {
  await reasonFilter(page).click();
  await page.getByRole("option", { name, exact: true }).click();
}
/** A CSS color as the browser computes it, so a hex and an rgb() can be compared. */
const computedColor = (page: Page, color: string) => page.evaluate(value => {
  const probe = document.createElement("i");
  probe.style.color = value;
  document.body.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  return computed;
}, color);

type RoutesAnswer = { status: number; body: unknown };

/**
 * The day's road routes as the geometry route answers them, with the one booked visit on the given technician's route.
 * The routes time it at 10:20, five minutes after its booked start, so a pin drawn from the routes can be told from one
 * drawn from the visits while no routes are drawn.
 */
function routesOf(fixture: Fixture, technicianId: string): RoutesAnswer {
  const depot = { lat: 41.25, lng: -95.93 }, home = { lat: 41.3, lng: -95.95 };
  const endpoint = (id: string) => ({ technicianId: id, departure: "DEPOT", returnTo: "HOME",
    departureLat: depot.lat, departureLng: depot.lng, returnLat: home.lat, returnLng: home.lng });
  // A day with stops has their road legs; one leg from the depot to the visit stands for the route.
  const leg = { type: "Feature", properties: { technicianId, interval: `${technicianId}:0`, legIndex: 0, seconds: 1200, meters: 10000 },
    geometry: { type: "LineString", coordinates: [[depot.lng, depot.lat], [-95.9, 41.27]] } };
  return { status: 200, body: { type: "FeatureCollection", routingIdentity: "shell-test", serviceDate: DATE, phase: "current", features: [leg],
    stops: [{ id: fixture.visit, technicianId, sequence: 0, plannedStart: at(15, 20).toISOString(), lat: 41.27, lng: -95.9 }],
    endpoints: [endpoint(fixture.first), endpoint(fixture.second)], skippedTechnicianDays: [], totals: { seconds: 0, meters: 0, costCents: 0 } } };
}

/**
 * Serves the day's road routes, counting the requests. A test sets `next` to change what later requests get, and
 * `held` to keep them waiting until it settles.
 */
async function serveRoutes(page: Page, first: RoutesAnswer) {
  const served: { count: number; next: RoutesAnswer; held: Promise<void> | null } = { count: 0, next: first, held: null };
  await page.route("**/api/dispatch/geometry?**", async route => {
    served.count++;
    const answer = served.next;
    if (served.held !== null) await served.held;
    await route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
  });
  return served;
}

/** Moves the booked visit to the second technician, as another dispatcher would, behind the page's back. */
const moveVisit = (fixture: Fixture) => prisma.appointment.update({ where: { id: fixture.visit }, data: { technicianId: fixture.second } });
/** Returning to the tab makes the page check the schedule's version at once, rather than at its next twenty second check. */
const returnToTab = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
const pinOf = (page: Page) => page.locator("[data-work-orders-map] [data-stop-marker]");
/** The pin's name when it is drawn from the routes (`routesOf`), and when it is drawn from the visits alone. */
const routedPin = (technician: string) => new RegExp(`^${technician}, stop 1: .*planned 10:20 AM$`);
const visitPin = (technician: string) => new RegExp(`^${technician}, stop 1: .*planned 10:15 AM$`);

/**
 * Waits until the calendar has fitted its hours to the space it ends up with: a note about the drive times, if any,
 * appears above it once they settle, and the calendar fits its day again so the last hour ends on its bottom edge.
 */
async function calendarSettled(page: Page, technicianId: string) {
  await expect(page.locator("[data-drive]")).not.toHaveAttribute("data-drive", "loading");
  await expect(async () => {
    const grid = calendar(page);
    const labels = grid.locator("[data-hour-label]");
    const span = (Number(await labels.last().getAttribute("data-hour-label")) - Number(await labels.first().getAttribute("data-hour-label"))) / 60;
    const hour = Number(await grid.getAttribute("data-hour-px"));
    const timeline = await grid.locator(`[data-drop-technician="${technicianId}"]`).boundingBox();
    const edge = await grid.boundingBox();
    if (timeline === null || edge === null) throw new Error("Expected the calendar on screen");
    expect(Math.abs(timeline.y + span * hour - (edge.y + edge.height))).toBeLessThan(1);
  }).toPass({ timeout: 5_000 });
}

test.describe("the work orders section", () => {
  let fixture: Fixture;
  test.beforeEach(async ({ page }) => {
    fixture = await seed();
    await page.setViewportSize({ width: 1440, height: 1100 });
  });
  test.afterEach(async () => { await fixture.cleanup(); });

  test("opens in the portal frame, and every work orders page is one click away", async ({ page }) => {
    await page.goto("/work-orders");
    await expect(page).toHaveURL(/\/work-orders\/schedule/);
    await expect(frame(page)).toHaveAttribute("data-section", "work-orders");
    await expect(page.getByRole("heading", { name: "Work Orders Schedule" })).toBeVisible();

    const sections = page.getByRole("navigation", { name: "Pages", exact: true });
    for (const [label, path, title] of [["Recurring", "recurring", "Recurring Work Orders"], ["Outstanding", "outstanding", "Outstanding Work Orders"],
      ["Statistics", "statistics", "Work Orders Statistics"], ["Archive", "archive", "Work Orders Archive"], ["Schedule", "schedule", "Work Orders Schedule"]] as const) {
      await sections.getByRole("link", { name: label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/work-orders/${path}`));
      await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
      await expect(sections.getByRole("link", { name: label, exact: true })).toHaveAttribute("aria-current", "page");
    }
    // A new work order is made on the schedule, so the menu has no page for it.
    await expect(sections.getByRole("link", { name: "New Work Order" })).toHaveCount(0);
  });

  test("the placeholder sections show no rows and keep their filters disabled", async ({ page }) => {
    await page.goto("/work-orders/archive");
    await expect(page.getByRole("main").getByRole("status")).toContainText("Archive is not built yet");
    for (const label of ["Technician", "Work Order Type", "Date From", "Date To"]) await expect(page.getByLabel(label, { exact: true })).toBeDisabled();
    await expect(page.locator("table")).toHaveCount(0);
  });

  test("the day calendar shows the metro's technicians, the booked visit at its time, and the waiting work order", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(page.locator(`[data-schedule-date="${DATE}"]`)).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Schedule view" }).getByRole("link", { name: "Calendar" })).toHaveAttribute("aria-current", "page");
    await expect(calendar(page).locator(`[data-technician-column="${fixture.first}"]`)).toContainText("Wo First Tech");
    await expect(calendar(page).locator(`[data-technician-column="${fixture.second}"]`)).toContainText("Wo Second Tech");

    const visit = calendar(page).locator(`[data-appointment-id="${fixture.visit}"]`);
    await expect(visit).toContainText("10:15");
    await expect(visit).toContainText("Wo Customer");
    await expect(visit).toHaveAttribute("title", "Wo Customer, Wo softener service");
    await expect(visit).toContainText("10:15 - 11:00 AM");
    // The card names the ZIP alone, and no longer carries the status clock.
    await expect(visit.locator("[data-card-place]")).toHaveText("68102");
    await expect(visit.getByRole("img", { name: "Scheduled" })).toHaveCount(0);
    // The calendar draws no legend: each card names its reason code, and the Reason Code filter shows the colors.
    await expect(page.getByLabel("Schedule legend")).toHaveCount(0);
    await expect(unassigned(page).locator(`[data-waiting-order="${fixture.waitingJob}"]`)).toContainText("Wo repair call +1 more, 60 min");
    await expect(unassigned(page)).toContainText("Unassigned 1");

    await expect(reasonFilter(page)).toBeEnabled();
    await expect(page.getByLabel("Branch", { exact: true })).toBeDisabled();
  });

  test("filters hide visits and waiting work orders on the page and clear back", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const visit = calendar(page).locator(`[data-appointment-id="${fixture.visit}"]`);
    const waiting = unassigned(page).locator(`[data-waiting-order="${fixture.waitingJob}"]`);
    await expect(visit).toBeVisible();

    await page.getByLabel("Work Order Type").selectOption({ label: "Repair" });
    await expect(visit).toHaveCount(0);
    await expect(waiting).toBeVisible();

    await page.getByRole("button", { name: "Clear Filters" }).click();
    await pickReason(page, "Wo repair call");
    await expect(reasonFilter(page)).toHaveText("Wo repair call");
    await expect(visit).toHaveCount(0);
    await expect(waiting).toBeVisible();
    // A work order matches on any of its reason codes: the waiting one's second code is the visit's first.
    await pickReason(page, "Wo softener service");
    await expect(visit).toBeVisible();
    await expect(waiting).toBeVisible();

    await page.getByRole("button", { name: "Clear Filters" }).click();
    await page.getByLabel("Status", { exact: true }).selectOption({ label: "Scheduled" });
    await expect(visit).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await expect(unassigned(page)).toContainText("No waiting jobs match these filters.");

    await page.getByRole("button", { name: "Clear Filters" }).click();
    await page.getByLabel("City / ZIP").fill("68005");
    await expect(visit).toHaveCount(0);
    await expect(waiting).toBeVisible();

    await page.getByLabel("City / ZIP").fill("Lincoln");
    await expect(visit).toHaveCount(0);
    await expect(waiting).toHaveCount(0);
    // The count is of everything waiting, not of what the filters show.
    await expect(unassigned(page)).toContainText("Unassigned 1");
  });

  test("the Reason Code filter shows the colors the calendar draws, answers a select's keys, and shows none on the map", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const visit = calendar(page).locator(`[data-appointment-id="${fixture.visit}"]`);
    await expect(visit).toBeVisible();
    const list = page.getByRole("listbox", { name: "Reason Code", exact: true });
    const swatchOf = (name: string) => list.getByRole("option", { name, exact: true }).locator("span[aria-hidden]");

    // The visit is drawn in its first reason code's color, and that code's option shows the same color.
    const cardColor = await visit.evaluate(element => element instanceof HTMLElement
      ? element.style.getPropertyValue("--svc") || element.style.borderLeftColor : "");
    expect(cardColor).not.toBe("");
    await reasonFilter(page).click();
    await expect(list).toBeVisible();
    await expect(swatchOf("Wo softener service")).toBeVisible();
    expect(await swatchOf("Wo softener service").evaluate(element => getComputedStyle(element).backgroundColor)).toBe(await computedColor(page, cardColor));
    // All colors nothing, so it has no swatch.
    await expect(swatchOf("All")).toBeHidden();

    // Escape closes the list without choosing; the arrows and Enter choose, as a native select's keys do.
    await reasonFilter(page).press("Escape");
    await expect(list).toBeHidden();
    await expect(reasonFilter(page)).toHaveText("");
    await reasonFilter(page).press("ArrowDown");
    await expect(reasonFilter(page)).toHaveAttribute("aria-expanded", "true");
    await reasonFilter(page).press("ArrowDown");
    await reasonFilter(page).press("Enter");
    await expect(list).toBeHidden();
    await expect(reasonFilter(page)).toHaveText("Wo repair call");
    await expect(visit).toHaveCount(0);
    // A press anywhere else closes the list and keeps the choice.
    await reasonFilter(page).click();
    await expect(list).toBeVisible();
    await page.locator(`h2[data-schedule-date="${DATE}"]`).click();
    await expect(list).toBeHidden();
    await expect(reasonFilter(page)).toHaveText("Wo repair call");

    // The map is not colored by reason code, so there the options carry no swatch.
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}&view=map`);
    await reasonFilter(page).click();
    await expect(list.getByRole("option", { name: "Wo softener service", exact: true })).toBeVisible();
    await expect(swatchOf("Wo softener service")).toBeHidden();
  });

  test("in Dual View the calendar runs as far down as the map, with no legend under it", async ({ page }) => {
    for (const [width, height] of [[1280, 720], [1920, 1080]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=dual&date=${DATE}`);
      const grid = await calendar(page).boundingBox();
      const map = await page.locator("[data-work-orders-map]").boundingBox();
      if (grid === null || map === null) throw new Error("Expected the calendar and the map on screen");
      await expect(page.getByLabel("Schedule legend")).toHaveCount(0);
      // The grid sits inside the calendar's 1px frame, whose bottom is the map's.
      expect(Math.abs(grid.y + grid.height + 1 - (map.y + map.height))).toBeLessThan(2);
    }
  });

  test("today's calendar draws a line at the current time from a dot on the time axis, and moves it each minute", async ({ page }) => {
    const box = async (locator: Locator) => {
      const found = await locator.boundingBox();
      if (found === null) throw new Error("Expected the element on screen");
      return found;
    };
    // 10:10 AM in the metro (America/Chicago, five hours behind UTC in October), on the fixture's day.
    await page.clock.install({ time: new Date(`${DATE}T15:10:00.000Z`) });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(calendar(page)).toHaveAttribute("data-hour-fitted", "true");
    await calendarSettled(page, fixture.first);
    const line = calendar(page).locator("[data-now-line]");
    const dot = calendar(page).locator("[data-now-dot]");
    await expect(dot).toHaveAttribute("data-now-dot", "610");
    await expect(line).toBeVisible();

    // The line sits ten minutes past the 10 AM line the columns draw (it is centred on its 1px, so half a pixel above
    // the minute's top). Every hour label still shows: nothing on the axis covers one.
    const hour = Number(await calendar(page).getAttribute("data-hour-px"));
    const ten = await box(calendar(page).locator('[data-hour-line="600"]').first());
    const drawn = await box(line);
    expect(Math.abs(drawn.y - (ten.y + (hour * 10) / 60))).toBeLessThan(1);
    await expect(calendar(page).locator('[data-hour-label="600"]')).toBeVisible();
    // It runs across the technicians' columns, from the first to the grid's edge, starting from the dot, which is
    // centred on it and sits on the axis, ending where the first column begins.
    const column = await box(calendar(page).locator(`[data-technician-column="${fixture.first}"]`));
    expect(Math.abs(drawn.x - column.x)).toBeLessThan(1.5);
    expect(drawn.height).toBeLessThanOrEqual(1.5);
    const marker = await box(dot);
    expect(Math.abs(marker.y + marker.height / 2 - (drawn.y + drawn.height / 2))).toBeLessThan(1.5);
    expect(Math.abs(marker.x + marker.width - column.x)).toBeLessThan(1.5);
    expect(marker.width).toBe(10);

    // Five minutes on, the line and its dot have moved with the clock.
    await page.clock.fastForward("05:00");
    await expect(dot).toHaveAttribute("data-now-dot", "615");
    const moved = await box(line);
    expect(Math.abs(moved.y - drawn.y - (hour * 5) / 60)).toBeLessThan(1.5);

    // Another day has no current time to show.
    await page.getByRole("button", { name: "Next day" }).click();
    await expect(page.getByRole("heading", { name: "Thursday, 10/08/26" })).toBeVisible();
    await expect(calendar(page).locator("[data-now-dot]")).toHaveCount(0);
    await expect(calendar(page).locator("[data-now-line]")).toHaveCount(0);

    // Dual View's calendar draws it too.
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=dual&date=${DATE}`);
    await expect(calendar(page).locator("[data-now-dot]")).toHaveAttribute("data-now-dot", "615");
    await expect(calendar(page).locator("[data-now-line]")).toBeVisible();
  });

  test("each hour's label sits on its hour's line, joined to it by a tick, the first and last just inside the edges", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(calendar(page)).toHaveAttribute("data-hour-fitted", "true");
    await calendarSettled(page, fixture.first);
    const box = async (locator: Locator) => {
      const found = await locator.boundingBox();
      if (found === null) throw new Error("Expected the element on screen");
      return found;
    };
    // The first and last hours draw no lines of their own: the day starts on the column heads' bottom border and ends
    // on the calendar's bottom edge, the lines the top and bottom of the schedule already have.
    const labels = calendar(page).locator("[data-hour-label]");
    const count = await labels.count();
    expect(count).toBeGreaterThanOrEqual(3);
    const startMinute = Number(await labels.first().getAttribute("data-hour-label"));
    const endMinute = Number(await labels.last().getAttribute("data-hour-label"));
    const hour = Number(await calendar(page).getAttribute("data-hour-px"));
    const timeline = await box(calendar(page).locator(`[data-drop-technician="${fixture.first}"]`));
    const heads = await box(calendar(page).locator(`[data-technician-column="${fixture.first}"]`));
    const grid = await box(calendar(page));
    await expect(calendar(page).locator(`[data-hour-line="${startMinute}"], [data-hour-line="${endMinute}"]`)).toHaveCount(0);
    await expect(calendar(page).locator("[data-day-end]")).toHaveCount(0);
    expect(Math.abs(timeline.y - (heads.y + heads.height))).toBeLessThan(0.5);
    expect(Math.abs(timeline.y + ((endMinute - startMinute) / 60) * hour - (grid.y + grid.height))).toBeLessThan(1);

    // Between the edges, measured against the hour lines the technicians' columns draw; the edges against the day's
    // top and bottom.
    const lineAt = async (minute: number) => minute === startMinute || minute === endMinute
      ? timeline.y + ((minute - startMinute) / 60) * hour
      : (await box(calendar(page).locator(`[data-hour-line="${minute}"]`).first())).y;
    const read = async (index: number) => {
      const label = labels.nth(index);
      const minute = Number(await label.getAttribute("data-hour-label"));
      return { box: await box(label), placement: await label.getAttribute("data-placement"), line: await lineAt(minute) };
    };

    const first = await read(0);
    expect(first.placement).toBe("below");
    expect(Math.abs(first.box.y - (first.line + 2))).toBeLessThan(1);
    const last = await read(count - 1);
    expect(last.placement).toBe("above");
    expect(Math.abs(last.box.y + last.box.height - (last.line - 2))).toBeLessThan(1);
    for (let index = 1; index < count - 1; index += 1) {
      const between = await read(index);
      expect(between.placement).toBe("line");
      expect(Math.abs(between.box.y + between.box.height / 2 - between.line)).toBeLessThan(1);
    }

    // One tick for each line between the edges, on the line it marks, ending at the first column's left edge.
    const head = await box(calendar(page).locator(`[data-technician-column="${fixture.first}"]`));
    const ticks = calendar(page).locator("[data-hour-tick]");
    await expect(ticks).toHaveCount(count - 2);
    for (let index = 0; index < count - 2; index += 1) {
      const tick = await box(ticks.nth(index));
      const minute = Number(await ticks.nth(index).getAttribute("data-hour-tick"));
      expect(Math.abs(tick.y - await lineAt(minute))).toBeLessThan(1);
      expect(Math.abs(tick.x + tick.width - head.x)).toBeLessThan(2);
    }
  });

  test("technicians can be hidden and shown again, and Unassigned folds away", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await page.getByRole("button", { name: "Hide Wo Second Tech" }).click();
    await expect(calendar(page).locator(`[data-technician-column="${fixture.second}"]`)).toHaveCount(0);
    await page.getByLabel("Show a hidden technician").selectOption({ label: "Wo Second Tech" });
    await expect(calendar(page).locator(`[data-technician-column="${fixture.second}"]`)).toBeVisible();

    await page.getByRole("button", { name: "Collapse unassigned" }).click();
    await expect(page.locator("[data-unassigned-column]")).toHaveCount(0);
    await page.getByRole("button", { name: "Expand unassigned" }).click();
    await expect(page.locator("[data-unassigned-column]")).toBeVisible();
  });

  test("each view's side panels stay as they were left after switching views and coming back", async ({ page }) => {
    const views = page.getByRole("navigation", { name: "Schedule view" });
    const routes = page.getByRole("complementary", { name: "Routes" });
    const rail = page.getByRole("complementary", { name: "Technicians" });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await page.getByRole("button", { name: "Collapse unassigned" }).click();
    await expect(page.locator("[data-unassigned-column]")).toHaveCount(0);

    await views.getByRole("link", { name: "Map View" }).click();
    await expect(routes).toBeVisible();
    await page.getByRole("button", { name: "Collapse routes" }).click();
    await expect(rail).toBeVisible();

    // Dual keeps its own default: the Unassigned column starts folded there, and its map has no Routes panel at all.
    await views.getByRole("link", { name: "Dual View" }).click();
    await expect(calendar(page)).toBeVisible();
    await expect(page.locator("[data-work-orders-map]")).toBeVisible();
    await expect(routes).toHaveCount(0);
    await expect(rail).toHaveCount(0);
    await page.getByRole("button", { name: "Expand unassigned" }).click();
    await expect(page.locator("[data-unassigned-column]")).toBeVisible();

    await views.getByRole("link", { name: "Calendar" }).click();
    await expect(calendar(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Expand unassigned" })).toBeVisible();
    await expect(page.locator("[data-unassigned-column]")).toHaveCount(0);

    await views.getByRole("link", { name: "Map View" }).click();
    await expect(rail).toBeVisible();
    await expect(routes).toHaveCount(0);

    await views.getByRole("link", { name: "Dual View" }).click();
    await expect(page.locator("[data-unassigned-column]")).toBeVisible();

    // A full reload keeps the choice too.
    await page.reload();
    await expect(page.locator("[data-unassigned-column]")).toBeVisible();
    await expect(rail).toHaveCount(0);
  });

  test("the schedule reopens on the view and day last viewed after leaving it, and a link's own view and day still win", async ({ page }) => {
    const sections = page.getByRole("navigation", { name: "Sections" });
    const views = page.getByRole("navigation", { name: "Schedule view" });
    const map = page.locator("[data-work-orders-map]");
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    await views.getByRole("link", { name: "Map View" }).click();
    await expect(map).toBeVisible();
    await page.getByRole("button", { name: "Next day" }).click();
    await expect(page.getByRole("heading", { name: "Thursday, 10/08/26" })).toBeVisible();

    await sections.getByRole("link", { name: "Technicians" }).click();
    await expect(page).toHaveURL(/\/technicians$/);
    await sections.getByRole("link", { name: "Work Orders" }).click();
    await expect(page).toHaveURL(/\/work-orders\/schedule$/);
    await expect(page.getByRole("heading", { name: "Thursday, 10/08/26" })).toBeVisible();
    await expect(map).toBeVisible();
    await expect(calendar(page)).toHaveCount(0);

    // A fresh load of the bare address keeps both too.
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}`);
    await expect(page.getByRole("heading", { name: "Thursday, 10/08/26" })).toBeVisible();
    await expect(map).toBeVisible();

    // The Calendar toggle opens the calendar, though the map is remembered, and is remembered in its turn.
    await views.getByRole("link", { name: "Calendar" }).click();
    await expect(calendar(page)).toBeVisible();
    await expect(map).toHaveCount(0);
    await page.goto("/branches");
    await page.goto("/work-orders/schedule");
    await expect(calendar(page)).toBeVisible();
    await expect(map).toHaveCount(0);

    // A link's own view and day win over the remembered ones.
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=dual&date=${DATE}`);
    await expect(page.getByRole("heading", { name: "Wednesday, 10/07/26" })).toBeVisible();
    await expect(calendar(page)).toBeVisible();
    await expect(map).toBeVisible();
    await page.goto("/branches");
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}`);
    await expect(page.getByRole("heading", { name: "Wednesday, 10/07/26" })).toBeVisible();
    await expect(calendar(page)).toBeVisible();
    await expect(map).toBeVisible();
  });

  test("a link that places a job opens the calendar even when the map was the last view", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}&view=map`);
    await expect(page.locator("[data-work-orders-map]")).toBeVisible();
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}&placeJob=${fixture.waitingJob}`);
    await expect(calendar(page)).toBeVisible();
    await expect(unassigned(page).getByRole("heading", { name: "Wo Customer, Wo repair call" })).toBeVisible();
  });

  test("the calendar keeps one layout on a laptop and on a wide monitor", async ({ page }) => {
    const box = (locator: Locator) => settledBox(page, locator);
    for (const [width, height] of [[1280, 720], [2560, 1440]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
      // The day and the technician picker share the calendar's head row.
      const day = await box(page.locator(`h2[data-schedule-date="${DATE}"]`));
      const picker = await box(page.getByRole("group", { name: "Display Calendar For" }));
      expect(picker.y).toBeLessThan(day.y + day.height);
      expect(day.y).toBeLessThan(picker.y + picker.height);

      // Unassigned is the first column: its head starts on the technicians' line and is as tall as theirs.
      // Read again when they differ: the drive times' notice arrives after a fetch and moves the board between two reads.
      await expect(async () => {
        const head = await box(page.locator("[data-unassigned-head]"));
        const column = await box(calendar(page).locator(`[data-technician-column="${fixture.first}"]`));
        expect(Math.abs(head.y - column.y)).toBeLessThan(1);
        expect(Math.abs(head.height - column.height)).toBeLessThan(1);
      }).toPass({ timeout: 10_000 });
      // The grid fills the board to the head row's edge rather than stopping at a fixed width.
      const grid = await box(calendar(page));
      expect(Math.abs(grid.x + grid.width - (picker.x + picker.width))).toBeLessThan(2);

      // Folded, the strip runs the calendar's height and its count sits clear of the name.
      await page.getByRole("button", { name: "Collapse unassigned" }).click();
      const count = await box(page.locator("[data-unassigned-count]"));
      const label = await box(page.locator("[data-unassigned-label]"));
      expect(count.y + count.height <= label.y || label.y + label.height <= count.y).toBe(true);
      const strip = await box(unassigned(page));
      expect(strip.height).toBeGreaterThanOrEqual((await box(calendar(page))).height - 1);
      await page.getByRole("button", { name: "Expand unassigned" }).click();
    }
  });

  test("the map pages its own days, and Assign opens the day calendar with that work order being placed", async ({ page }) => {
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}&view=map`);
    await page.getByRole("button", { name: "Next day" }).click();
    await expect(page.getByRole("heading", { name: "Thursday, 10/08/26" })).toBeVisible();
    await page.getByRole("button", { name: "Previous day" }).click();
    await expect(page.getByRole("heading", { name: "Wednesday, 10/07/26" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`view=map.*date=${DATE}|date=${DATE}.*view=map`));

    const routes = page.getByRole("complementary", { name: "Routes" });
    await expect(routes.getByRole("region", { name: "Wo First Tech's route" })).toContainText("1 stop");
    await expect(routes.getByRole("region", { name: "Unassigned work orders" })).toContainText("Bellevue, NE 68005");
    await expect(page.locator("[data-work-orders-map]")).toBeVisible();

    // Beside the calendar the map stands alone: the calendar already lists each route's visits and the unassigned work.
    await page.getByRole("navigation", { name: "Schedule view" }).getByRole("link", { name: "Dual View" }).click();
    await expect(calendar(page)).toBeVisible();
    await expect(page.locator("[data-work-orders-map]")).toBeVisible();
    await expect(routes).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Technicians" })).toHaveCount(0);

    await page.getByRole("navigation", { name: "Schedule view" }).getByRole("link", { name: "Map View" }).click();
    await expect(routes).toBeVisible();
    await routes.getByRole("link", { name: "Assign" }).click();
    await expect(page).toHaveURL(new RegExp(`/work-orders/schedule\\?.*placeJob=${fixture.waitingJob}`));
    await expect(calendar(page)).toBeVisible();
    await expect(unassigned(page).getByRole("heading", { name: "Wo Customer, Wo repair call" })).toBeVisible();
  });

  test("the map shows each working technician's home or depot on a day with no work orders", async ({ page }) => {
    const empty = "2026-10-08";
    const depot = { lat: 41.25, lng: -95.93 }, home = { lat: 41.3, lng: -95.95 };
    // The depot sends routes out from the depot and home at night, so both anchors show for each technician.
    const endpoint = (technicianId: string) => ({ technicianId, departure: "DEPOT", returnTo: "HOME",
      departureLat: depot.lat, departureLng: depot.lng, returnLat: home.lat, returnLng: home.lng });
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      type: "FeatureCollection", routingIdentity: "shell-test", serviceDate: empty, phase: "current", features: [], stops: [],
      endpoints: [endpoint(fixture.first), endpoint(fixture.second)], skippedTechnicianDays: [], totals: { seconds: 0, meters: 0, costCents: 0 } }) }));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${empty}&view=map`);
    const map = page.locator("[data-work-orders-map]");
    await expect(map.locator("[data-stop-marker]")).toHaveCount(0);
    await expect(map.getByRole("img", { name: "Depot" })).toHaveCount(1);
    // The Schedule map has the same zoom and fit buttons as the board's.
    await expect(map.getByRole("group", { name: "Zoom" }).getByRole("button", { name: /^Zoom (in|out)$/ })).toHaveCount(2);
    await expect(map.getByRole("button", { name: "Fit map to the day" })).toHaveAttribute("aria-disabled", "false");
    // The tile credit starts closed.
    await expect(map.getByRole("button", { name: "Map credits" })).toHaveAttribute("aria-expanded", "false");
    await expect(map.getByText("© OpenMapTiles © OpenStreetMap contributors")).toHaveCSS("opacity", "0");
    const firstHome = map.getByRole("button", { name: "Wo First Tech's home" }), secondHome = map.getByRole("button", { name: "Wo Second Tech's home" });
    await expect(firstHome).toHaveCount(1);
    await expect(secondHome).toHaveCount(1);
    // Each home is its technician's initials in their color, and opens their name; the two share one address, so the
    // covered one is opened from the keyboard.
    await expect(firstHome).toHaveText("WT");
    await expect(firstHome).toHaveCSS("background-color", "rgb(194, 24, 91)");
    await expect(secondHome).toHaveCSS("background-color", "rgb(94, 53, 177)");
    await firstHome.focus();
    await page.keyboard.press("Enter");
    const popup = map.locator(".maplibregl-popup-content");
    await expect(popup).toHaveText("Wo First Tech");
    await page.keyboard.press("Enter");
    await expect(popup).toHaveCount(0);
    await secondHome.focus();
    await page.keyboard.press("Space");
    await expect(popup).toContainText("Wo Second Tech");
    // The Schedule map has the same folded legend; opened, it lists its routes and places.
    await map.getByRole("button", { name: "Legend", exact: true }).click();
    const legend = map.getByRole("region", { name: "Map legend" });
    await expect(legend.getByRole("list", { name: "Routes" })).toHaveText("Technician's Route");
    await expect(legend.getByRole("list", { name: "Places" })).toHaveText(/Home\s*Depot/);
    await expect(legend).toContainText("Click a pin or home for details");
  });

  test("a visit pin on the map opens its details from the keyboard as well as by click", async ({ page }) => {
    const depot = { lat: 41.25, lng: -95.93 }, home = { lat: 41.3, lng: -95.95 };
    const endpoint = (technicianId: string) => ({ technicianId, departure: "DEPOT", returnTo: "HOME",
      departureLat: depot.lat, departureLng: depot.lng, returnLat: home.lat, returnLng: home.lng });
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      type: "FeatureCollection", routingIdentity: "shell-test", serviceDate: DATE, phase: "current", features: [],
      stops: [{ id: fixture.visit, technicianId: fixture.first, sequence: 0, plannedStart: at(15, 15).toISOString(), lat: 41.27, lng: -95.9 }],
      endpoints: [endpoint(fixture.first), endpoint(fixture.second)], skippedTechnicianDays: [], totals: { seconds: 0, meters: 0, costCents: 0 } }) }));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}&view=map`);
    const map = page.locator("[data-work-orders-map]");
    const pin = map.locator("[data-stop-marker]");
    await expect(pin).toHaveCount(1);
    await pin.focus();
    await page.keyboard.press("Enter");
    await expect(map.locator(".maplibregl-popup-content")).toContainText("Wo First Tech, stop 1");
  });

  test("in Dual View a moved visit redraws the map without a reload, the old routes staying until the new ones arrive", async ({ page }) => {
    const served = await serveRoutes(page, routesOf(fixture, fixture.first));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=dual&date=${DATE}`);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo First Tech"));
    const before = served.count;

    let release = () => {};
    served.held = new Promise(resolve => { release = resolve; });
    served.next = routesOf(fixture, fixture.second);
    await moveVisit(fixture);
    await expect.poll(async () => { await returnToTab(page); return served.count; }).toBeGreaterThan(before);
    // The page now has the moved visit, but its routes are still on their way: the map keeps drawing the old ones
    // rather than flashing empty and falling back to pins from the visits.
    await page.waitForTimeout(300);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo First Tech"));
    release();
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo Second Tech"));
    await expect(pinOf(page)).toHaveCount(1);
  });

  test("Map View notices another dispatcher's move by itself and redraws its routes panel and map", async ({ page }) => {
    const served = await serveRoutes(page, routesOf(fixture, fixture.first));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=map&date=${DATE}`);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo First Tech"));
    const firstRoute = page.getByRole("region", { name: "Wo First Tech's route" }), secondRoute = page.getByRole("region", { name: "Wo Second Tech's route" });
    await expect(firstRoute.getByRole("button")).toContainText("1 stop");
    await expect(secondRoute.getByRole("button")).toContainText("0 stops");
    const before = served.count;

    served.next = routesOf(fixture, fixture.second);
    await moveVisit(fixture);
    await expect.poll(async () => { await returnToTab(page); return served.count; }).toBeGreaterThan(before);
    await expect(firstRoute.getByRole("button")).toContainText("0 stops");
    await expect(secondRoute.getByRole("button")).toContainText("1 stop");
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo Second Tech"));
  });

  test("Map View redraws another dispatcher's move within seconds while the tab stays open, with no reload", async ({ page }) => {
    const served = await serveRoutes(page, routesOf(fixture, fixture.first));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=map&date=${DATE}`);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo First Tech"));
    await page.evaluate(() => { Reflect.set(window, "liveTestMark", true); });

    served.next = routesOf(fixture, fixture.second);
    await moveVisit(fixture);
    // No focus and no wait for the twenty second check: the database's change hint brings it.
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo Second Tech"), { timeout: 5_000 });
    expect(await page.evaluate(() => Reflect.get(window, "liveTestMark") === true)).toBe(true);
  });

  test("with the live stream refused, the calendar still catches up on its own check", async ({ page }) => {
    await page.clock.install();
    await page.route("**/api/live", route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unavailable" }) }));
    const served = await serveRoutes(page, routesOf(fixture, fixture.first));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=map&date=${DATE}`);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo First Tech"));
    const before = served.count;

    served.next = routesOf(fixture, fixture.second);
    await moveVisit(fixture);
    await page.clock.runFor(21_000);
    await expect.poll(() => served.count).toBeGreaterThan(before);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo Second Tech"));
  });

  test("when the moved day's routes cannot be drawn, the map says so and pins the visits where they now are", async ({ page }) => {
    const served = await serveRoutes(page, routesOf(fixture, fixture.first));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=map&date=${DATE}`);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo First Tech"));
    const before = served.count;

    served.next = { status: 503, body: { error: "Road routes are down." } };
    await moveVisit(fixture);
    await expect.poll(async () => { await returnToTab(page); return served.count; }).toBeGreaterThan(before);
    await expect(page.locator("[data-work-orders-map]").getByText("Road routes are down. Stop markers remain visible.")).toBeVisible();
    await expect(pinOf(page)).toHaveAttribute("aria-label", visitPin("Wo Second Tech"));
  });

  test("filtering or hiding a technician leaves the map's routes as they are, asking for none again", async ({ page }) => {
    const served = await serveRoutes(page, routesOf(fixture, fixture.first));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&view=dual&date=${DATE}`);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo First Tech"));
    const before = served.count;
    await page.getByLabel("Work Order Type").selectOption({ label: "Maintenance" });
    await page.getByRole("button", { name: "Hide Wo Second Tech" }).click();
    await page.waitForTimeout(1000);
    expect(served.count).toBe(before);
    await expect(pinOf(page)).toHaveAttribute("aria-label", routedPin("Wo First Tech"));
  });

  test("the map opens framed as the fit button frames the day, after a resize, after leaving the schedule and on another day", async ({ page }) => {
    const depot = { lat: 41.25, lng: -95.93 }, home = { lat: 41.3, lng: -95.95 };
    const endpoint = (technicianId: string) => ({ technicianId, departure: "DEPOT", returnTo: "HOME",
      departureLat: depot.lat, departureLng: depot.lng, returnLat: home.lat, returnLng: home.lng });
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      type: "FeatureCollection", routingIdentity: "shell-test", serviceDate: new URL(route.request().url()).searchParams.get("date"), phase: "current",
      features: [], stops: [], endpoints: [endpoint(fixture.first), endpoint(fixture.second)], skippedTechnicianDays: [], totals: { seconds: 0, meters: 0, costCents: 0 } }) }));
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=2026-10-08&view=map`);
    const map = page.locator("[data-work-orders-map]");
    await expect(map.getByRole("img", { name: "Depot" })).toHaveCount(1);
    const camera = map.locator("[data-map-zoom]");
    const settled = async () => { const at = await camera.getAttribute("data-map-zoom"); await page.waitForTimeout(300); return at !== null && at === await camera.getAttribute("data-map-zoom") ? Number(at) : null; };
    const fit = map.getByRole("button", { name: "Fit map to the day" });
    // Pressing the fit button changes nothing when the map is already where it would put it.
    const unchangedByFit = async () => {
      const before = await settled();
      if (before === null) return Infinity;
      await fit.click();
      const after = await settled();
      return after === null ? Infinity : Math.abs(after - before);
    };
    await expect.poll(unchangedByFit).toBeLessThan(0.01);
    // Folding the routes panel resizes the map, which keeps the day framed.
    await page.getByRole("button", { name: "Collapse routes" }).click();
    await expect.poll(unchangedByFit).toBeLessThan(0.01);
    await page.getByRole("button", { name: "Expand routes" }).click();
    await expect(page.getByRole("button", { name: "Collapse routes" })).toBeVisible();
    await expect.poll(unchangedByFit).toBeLessThan(0.01);
    const framed = await settled();
    if (framed === null) throw new Error("The map does not say its zoom");

    // Zoomed in, the map stays zoomed until the user leaves; coming back, and on another day, it opens framed again.
    await map.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(async () => (await settled()) ?? 0).toBeGreaterThan(framed + 0.5);
    await page.goto("/work-orders");
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=2026-10-08&view=map`);
    await expect(map.getByRole("img", { name: "Depot" })).toHaveCount(1);
    await expect.poll(unchangedByFit).toBeLessThan(0.01);
    await map.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(async () => (await settled()) ?? 0).toBeGreaterThan(framed + 0.5);
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=2026-10-09&view=map`);
    await expect(map.getByRole("img", { name: "Depot" })).toHaveCount(1);
    await expect.poll(unchangedByFit).toBeLessThan(0.01);
  });

  test("the dealership menu names the active client and no longer leads to a classic portal", async ({ page }) => {
    await page.goto("/work-orders/schedule");
    await page.locator("[data-dealership-menu]").click();
    const menu = page.getByRole("menu", { name: "Dealership" });
    await expect(menu.getByRole("menuitemradio", { checked: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Classic portal" })).toHaveCount(0);
  });

  test("switching dealership acts for the chosen client", async ({ page }) => {
    const other = await prisma.client.create({ data: { id: `wo-other-${Date.now()}`, name: "Work orders other client" } });
    try {
      await page.goto("/work-orders/schedule");
      await page.locator("[data-dealership-menu]").click();
      await page.getByRole("menuitemradio", { name: "Work orders other client" }).click();
      await expect(page.locator("[data-dealership-menu]")).toContainText("Work orders other client");
      await expect(page.getByRole("main").getByRole("status")).toContainText("No metro is set up yet");
    } finally {
      await page.context().clearCookies();
      await prisma.client.delete({ where: { id: other.id } });
    }
  });
});

test("every page opens in the one portal frame, under its own section, with no classic sidebar", async ({ page }) => {
  for (const [path, section, link] of [["/", "work-orders", null], ["/work-orders/schedule", "work-orders", "Schedule"],
    ["/work-orders/follow-up", "work-orders", "Follow-Up"], ["/work-orders/optimize", "work-orders", "Optimize"], ["/technicians", "technicians", "Roster"],
    ["/technicians/time-off", "technicians", "Time Off"], ["/branches", "branches", "Dealerships and Depots"], ["/settings/solver", "settings", "Solver Settings"]] as const) {
    await page.goto(path);
    await expect(frame(page)).toHaveAttribute("data-section", section);
    await expect(page.locator(".app-sidebar, #client-switcher")).toHaveCount(0);
    // The frame holds the page's only main landmark; pages draw no main of their own.
    await expect(page.getByRole("main")).toHaveCount(1);
    if (link !== null) await expect(page.getByRole("navigation", { name: "Pages", exact: true }).getByRole("link", { name: link, exact: true })).toHaveAttribute("aria-current", "page");
  }
  await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Technicians" }).click();
  await expect(page).toHaveURL(/\/technicians$/);
  await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Work Orders" }).click();
  await expect(page).toHaveURL(/\/work-orders\/schedule/);
});

test("the pages' old addresses lead to their places in the portal, keeping the query", async ({ page }) => {
  for (const [from, to] of [["/book", /\/work-orders\/schedule\?new=1$/], ["/work-orders/new", /\/work-orders\/schedule\?new=1$/], ["/dispatch/follow-up", /\/work-orders\/follow-up$/],
    ["/dispatch?date=2026-10-05", /\/work-orders\/optimize\?date=2026-10-05$/],
    ["/time-off?status=ready", /\/technicians\/time-off\?status=ready$/], ["/dealerships", /\/branches$/], ["/settings", /\/settings\/solver$/],
    ["/schedule?week=2026-10-07&placeJob=job-1", /\/work-orders\/schedule\?week=2026-10-07&placeJob=job-1$/]] as const) {
    await page.goto(from);
    await expect(page).toHaveURL(to);
  }
});
