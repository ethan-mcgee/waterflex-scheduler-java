import { test, expect, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability } from "../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { MIN_HOUR_PX } from "../lib/calendarFitCore";
import { settledBox } from "./scheduleGrid";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

const DATE = "2026-10-07"; // a Wednesday

type Fixture = { metroId: string; cleanup: () => Promise<void> };

/**
 * A metro with six technicians on 8:00 to 17:00 shifts and one visit, so the calendar has a full day to fit, and more
 * columns than fit a laptop's calendar at a fixed column width, so every column has to share the width.
 */
async function seed(): Promise<Fixture> {
  const metro = await prisma.metro.create({ data: { name: "Fit metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Fit dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Fit depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "DEPOT", returnTo: "HOME" } } } });
  const names = ["Fit First Tech", "Fit Second Tech", "Fit Third Tech", "Fit Fourth Tech", "Fit Fifth Tech", "Fit Sixth Tech"];
  const colors = ["#c2185b", "#5e35b1", "#00897b", "#ef6c00", "#1565c0", "#6d4c41"];
  const technicians = await Promise.all(names.map((name, index) => prisma.technician.create({ data: {
    clientId: DEFAULT_CLIENT_ID, name, color: colors[index] ?? "#c2185b",
    homeLat: 41.3, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } })));
  const first = technicians[0];
  if (first === undefined) throw new Error("Expected the first technician");
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_FIT_SERVICE", name: "Fit softener service", estDurationMin: 45 } });
  const customer = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName: "Fit", lastName: "Customer", email: "fit@example.invalid", phone: "4025550100" } });
  const address = await prisma.address.create({ data: { customerId: customer.id, line1: "1 Fit St", city: "Omaha", state: "NE", postalCode: "68102",
    lat: 41.27, lng: -95.9, geocodePrecision: "ROOFTOP", pinConfirmedAt: new Date("2026-09-01T00:00:00Z") } });
  const job = await prisma.job.create({ data: { customerId: customer.id, addressId: address.id, serviceId: service.id, durationMin: 45, status: "SCHEDULED" } });
  const visit = await prisma.appointment.create({ data: { jobId: job.id, technicianId: first.id, serviceDate: new Date(`${DATE}T00:00:00Z`),
    windowStart: new Date(`${DATE}T15:00:00.000Z`), windowEnd: new Date(`${DATE}T17:00:00.000Z`),
    plannedStart: new Date(`${DATE}T15:15:00.000Z`), plannedEnd: new Date(`${DATE}T16:00:00.000Z`), sequence: 0 } });
  return { metroId: metro.id, cleanup: async () => {
    await prisma.appointment.delete({ where: { id: visit.id } });
    await prisma.job.delete({ where: { id: job.id } });
    await prisma.address.delete({ where: { id: address.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
    await prisma.serviceCatalog.delete({ where: { id: service.id } });
    await prisma.technician.deleteMany({ where: { id: { in: technicians.map(tech => tech.id) } } });
    await prisma.depot.delete({ where: { id: depot.id } }); await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  } };
}

/** How far the page itself can scroll, each way. */
const pageOverflow = (page: Page) => page.evaluate(() => {
  const root = document.scrollingElement;
  if (root === null) throw new Error("Expected a scrolling element");
  return { down: root.scrollHeight - window.innerHeight, across: root.scrollWidth - window.innerWidth };
});

/**
 * How far the day grid scrolls down and sideways inside itself, the hour height it chose, and how many technicians'
 * column heads end past its right edge.
 */
const gridFit = (page: Page) => page.locator('[data-schedule-view="day"]').evaluate(grid => {
  if (!(grid instanceof HTMLElement)) throw new Error("Expected the day grid");
  const hourPx = Number(grid.dataset.hourPx);
  if (!Number.isFinite(hourPx)) throw new Error("The day grid gives no hour height");
  const right = grid.getBoundingClientRect().right;
  const heads = [...grid.querySelectorAll("[data-technician-column]")];
  // The right-most column's head and timeline: their right borders, and how far their right edge sits from the frame's
  // inside edge, where the frame draws the calendar's right line.
  const frame = grid.parentElement?.closest("[class*=scheduleBody]");
  if (!(frame instanceof HTMLElement)) throw new Error("Expected the calendar's frame");
  const frameInside = frame.getBoundingClientRect().right - parseFloat(getComputedStyle(frame).borderRightWidth);
  const lastHead = heads.at(-1), lastCell = [...grid.querySelectorAll("[data-drop-technician]")].at(-1);
  if (lastHead === undefined || lastCell === undefined) throw new Error("Expected the last technician's column");
  const edge = (element: Element) => ({ border: getComputedStyle(element).borderRightWidth,
    fromFrame: Math.round(Math.abs(frameInside - element.getBoundingClientRect().right)) });
  return { overflow: grid.scrollHeight - grid.clientHeight, across: grid.scrollWidth - grid.clientWidth, hourPx, heads: heads.length,
    cut: heads.filter(head => head.getBoundingClientRect().right > right + 0.5).length, lastEdge: [edge(lastHead), edge(lastCell)] };
});

const SIZES = [[1280, 720], [1366, 768], [1440, 900], [1920, 1080], [2560, 1440]] as const;

test.describe("the schedule fits the window", () => {
  let fixture: Fixture;
  test.beforeEach(async () => { fixture = await seed(); });
  test.afterEach(async () => { await fixture.cleanup(); });

  for (const view of ["day", "map", "dual"] as const) {
    test(`the ${view} view never scrolls the page, at any common screen size`, async ({ page }) => {
      for (const [width, height] of SIZES) {
        await page.setViewportSize({ width, height });
        await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}${view === "day" ? "" : `&view=${view}`}`);
        if (view === "map") await expect(page.locator("[data-work-orders-map]")).toBeVisible();
        // A column is as tall as its hours, so once one has settled the grid has its final fit.
        else await settledBox(page, page.locator("[data-drop-technician]").last());
        await page.screenshot({ path: test.info().outputPath(`${view}-${width}x${height}.png`) });

        expect(await pageOverflow(page), `${view} at ${width}x${height}`).toEqual({ down: 0, across: 0 });
        const board = await page.getByRole("region", { name: "Schedule" }).boundingBox();
        expect(board?.y !== undefined && board.y + board.height <= height).toBe(true);
        if (view !== "map") {
          // The whole day shows without scrolling the grid, unless the hours would be too short to read.
          const fit = await gridFit(page);
          if (fit.hourPx > MIN_HOUR_PX) expect(fit.overflow, `${view} grid at ${width}x${height}`).toBeLessThanOrEqual(0);
          // Every technician's column fits the width: the grid never scrolls sideways and no column is cut off at its edge.
          expect(fit.heads, `${view} columns at ${width}x${height}`).toBe(6);
          expect({ across: fit.across, cut: fit.cut }, `${view} grid at ${width}x${height}`).toEqual({ across: 0, cut: 0 });
          // The last column ends on the frame and leaves the calendar's right line to it, so the two never double up.
          expect(fit.lastEdge, `${view} last column at ${width}x${height}`).toEqual([{ border: "0px", fromFrame: 0 }, { border: "0px", fromFrame: 0 }]);
        }
      }
    });
  }

  test("the note about drive times lies over the calendar and never moves it", async ({ page }) => {
    const answered = Promise.withResolvers<void>();
    await page.route(url => url.pathname === "/api/schedule/drive", async route => {
      await answered.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Scheduling is not connected for this client." }) });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const calendar = page.locator('[data-schedule-view="day"]'), visit = calendar.locator("[data-appointment-id]");
    await expect(calendar).toHaveAttribute("data-hour-fitted", "true");
    const boxes = async () => ({ calendar: await calendar.boundingBox(), visit: await visit.boundingBox(), hourPx: await calendar.getAttribute("data-hour-px") });
    const before = await boxes();
    answered.resolve();
    const note = page.locator("[data-drive-unavailable]");
    await expect(note).toBeVisible();
    expect(await boxes()).toEqual(before);
    // It is read, not pressed: what lies under it still takes the pointer.
    const box = await note.boundingBox();
    if (box === null) throw new Error("Expected the note on screen");
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-schedule-view="day"]') !== null,
      [box.x + box.width / 2, box.y + box.height / 2] as const)).toBe(true);
  });

  test("other pages still scroll as before", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    await page.goto("/technicians");
    const frame = await page.locator("[data-portal-frame]").boundingBox();
    expect(frame?.height ?? 0).toBeGreaterThan(400);
  });
});
