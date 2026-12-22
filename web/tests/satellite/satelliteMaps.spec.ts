import { test, expect, type Locator, type Page } from "../portalTest";
import { createPrismaClient } from "../../lib/portalDatabase";
import { initialAvailability } from "../../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../../lib/clients";
import { coverageBounds } from "../../lib/coverage";
import { AREA_MARGIN_MI } from "../../lib/mapLimitsCore";
import { mockBookingLocation } from "../bookingLocationFixture";
import { chooseReasonCode, field, openNewWorkOrder, scheduleMetro } from "../newWorkOrderPage";

// The portal runs with a Google key against tests/satellite/googleTilesStub.ts (playwright.satellite.config.ts).
const prisma = createPrismaClient();
const COPYRIGHT = "Imagery ©2026 Browser Test";
/** The longest credit Google gave over Omaha, read 2026-12-22. */
const LONG_COPYRIGHT = "Imagery ©2026 Airbus, Landsat / Copernicus, Maxar Technologies, USDA/FPAC/GEO";
const SATELLITE_TILE = /\/api\/map\/satellite\/\d+\/\d+\/\d+$/;
const STREET_TILE = /localhost:8083\/omaha\/\d+\/\d+\/\d+\.mvt$/;

test.beforeAll(async () => { await prisma.$executeRaw`DELETE FROM "satellite_tile_usage"`; });
test.afterAll(async () => { await prisma.$executeRaw`DELETE FROM "satellite_tile_usage"`; await prisma.$disconnect(); });

/** Counts the map tiles the page asks for, by kind, and answers street tiles empty so no tile server is needed. */
async function watchTiles(page: Page) {
  const asked = { satellite: 0, streets: 0 };
  page.on("request", request => {
    if (SATELLITE_TILE.test(request.url())) asked.satellite += 1;
    if (STREET_TILE.test(request.url())) asked.streets += 1;
  });
  await page.route("http://localhost:8083/omaha.json", route => route.fulfill({ json: { bounds: [-98, 40, -94, 43] } }));
  await page.route(STREET_TILE, route => route.fulfill({ status: 200, contentType: "application/x-protobuf", body: "" }));
  return asked;
}

/** One booked visit for a technician, without which a day cannot be optimized. */
async function bookVisit(technicianId: string, date: string) {
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "SAT_VISIT", name: "Satellite visit service", estDurationMin: 45 } });
  const customer = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName: "Satellite", lastName: "Visit", email: "satellite@example.invalid", phone: "4025550100" } });
  const address = await prisma.address.create({ data: { customerId: customer.id, line1: "1 Main St", city: "Omaha", state: "NE", postalCode: "68102", lat: 41.28, lng: -95.9,
    geocodePrecision: "ROOFTOP", pinConfirmedAt: new Date("2026-09-01T00:00:00Z") } });
  const job = await prisma.job.create({ data: { customerId: customer.id, addressId: address.id, serviceId: service.id, durationMin: 45, status: "SCHEDULED" } });
  const time = (clock: string) => new Date(`${date}T${clock}:00.000Z`);
  const appointment = await prisma.appointment.create({ data: { jobId: job.id, technicianId, serviceDate: time("00:00"), windowStart: time("15:00"), windowEnd: time("17:00"),
    plannedStart: time("15:15"), plannedEnd: time("16:00"), sequence: 0 } });
  return async () => {
    await prisma.appointment.delete({ where: { id: appointment.id } });
    await prisma.job.delete({ where: { id: job.id } });
    await prisma.address.delete({ where: { id: address.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
    await prisma.serviceCatalog.delete({ where: { id: service.id } });
  };
}

/** Answers the map's credit request with the long credit. */
async function longCredit(page: Page) {
  await page.route("**/api/map/satellite/attribution?**", route => route.fulfill({ json: { copyright: LONG_COPYRIGHT } }));
}

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("The element must be drawn");
  return box;
}

/** True when neither box covers any of the other. */
function apart(a: Box, b: Box): boolean {
  return a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
}

/** A metro with one working technician, for the schedule's route map; its road geometry is answered empty. */
async function routeMapDay(page: Page) {
  const metro = await prisma.metro.create({ data: { name: "Satellite map metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Satellite map dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Satellite map depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "DEPOT", returnTo: "HOME" } } } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Satellite Tech", color: "#c2185b",
    homeLat: 41.3, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  await page.route("**/api/dispatch/geometry?**", route => {
    const date = new URL(route.request().url()).searchParams.get("date");
    return route.fulfill({ json: { type: "FeatureCollection", routingIdentity: "satellite-test", serviceDate: date, phase: "current", features: [], stops: [],
      endpoints: [{ technicianId: technician.id, departure: "DEPOT", returnTo: "HOME", departureLat: 41.25, departureLng: -95.93, returnLat: 41.3, returnLng: -95.95 }],
      skippedTechnicianDays: [], totals: { seconds: 0, meters: 0, costCents: 0 } } });
  });
  return { metroId: metro.id, technicianId: technician.id, cleanup: async () => {
    await prisma.technician.delete({ where: { id: technician.id } });
    await prisma.depotEndpointPolicy.deleteMany({ where: { depotId: depot.id } });
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  } };
}

test.describe("the route map", () => {
  let day: Awaited<ReturnType<typeof routeMapDay>>;
  test.afterEach(async () => { await day.cleanup(); });

  test("draws Google's imagery through the portal, with Google's logo and credit, and loads no street tiles", async ({ page }) => {
    const asked = await watchTiles(page);
    day = await routeMapDay(page);
    const relayed = page.waitForResponse(response => SATELLITE_TILE.test(response.url()) && response.status() === 200);
    await page.goto(`/work-orders/schedule?metroId=${day.metroId}&view=map`);
    const map = page.locator("[data-work-orders-map]");
    await relayed;
    await expect(map.getByRole("img", { name: "Google Maps" })).toBeVisible();
    // Google's credit for the view waits behind "Data Sources".
    await expect(map.getByText(COPYRIGHT)).toHaveCount(0);
    await map.getByRole("button", { name: "Data Sources" }).click();
    await expect(map.getByText(COPYRIGHT)).toBeVisible();
    // Google's credit replaces the street map's "i" while imagery shows.
    await expect(map.getByRole("button", { name: "Map credits" })).toHaveCount(0);
    expect(asked.streets).toBe(0);
    // The portal counted what it relayed.
    const usage = await page.request.get("/api/map/satellite/usage");
    const counted = await usage.json() as unknown;
    expect(counted).toMatchObject({ cap: 100000 });
    expect(typeof counted === "object" && counted !== null && "tiles" in counted && typeof counted.tiles === "number" && counted.tiles >= 1).toBe(true);
  });

  test("puts Google's credit in the upper right and the zoom buttons in the lower right, and opens the credit below the logo", async ({ page }) => {
    await watchTiles(page);
    await longCredit(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    day = await routeMapDay(page);
    for (const view of ["map", "dual"]) {
      await page.goto(`/work-orders/schedule?metroId=${day.metroId}&view=${view}`);
      const map = page.locator("[data-work-orders-map]");
      const logo = map.getByRole("img", { name: "Google Maps" }), credit = map.getByText(LONG_COPYRIGHT), sources = map.getByRole("button", { name: "Data Sources" });
      await expect(sources).toHaveAttribute("aria-expanded", "false");
      await expect(credit).toHaveCount(0);
      const frame = await boxOf(map.locator("canvas.maplibregl-canvas")), drawn = await boxOf(logo), link = await boxOf(sources);
      // Google's logo is 18 of its file's 22px, and must stand 16 to 19px high, 10px clear of the map's top.
      expect(drawn.height * 18 / 22).toBeGreaterThanOrEqual(15.9);
      expect(drawn.height * 18 / 22).toBeLessThanOrEqual(19);
      expect(drawn.y - frame.y).toBeCloseTo(10, 0);
      expect(frame.x + frame.width - (link.x + link.width)).toBeCloseTo(10, 0);
      // The buttons take the corner the credit left, as far from the edges as the legend.
      const fit = await boxOf(map.getByRole("button", { name: "Fit map to the day" })), zoom = await boxOf(map.getByRole("group", { name: "Zoom" }));
      expect(frame.y + frame.height - (fit.y + fit.height)).toBeCloseTo(10, 0);
      expect(frame.x + frame.width - (fit.x + fit.width)).toBeCloseTo(10, 0);
      await sources.click();
      await expect(sources).toHaveAttribute("aria-expanded", "true");
      const card = await boxOf(credit);
      expect(card.y).toBeGreaterThanOrEqual(drawn.y + drawn.height);
      expect(card.x).toBeGreaterThanOrEqual(frame.x);
      expect(apart(card, zoom)).toBe(true);
      await sources.click();
      await expect(credit).toHaveCount(0);
    }
  });

  test("keeps the optimizer's notice clear of Google's credit", async ({ page }) => {
    await watchTiles(page);
    await longCredit(page);
    // Narrow enough that a notice centered on the map would reach the credit.
    await page.setViewportSize({ width: 1200, height: 900 });
    day = await routeMapDay(page);
    const date = "2026-10-05", cancelVisit = await bookVisit(day.technicianId, date);
    try {
      // The run never answers, so the board keeps showing the current plan while it waits.
      await page.route(url => url.pathname === "/api/dispatch/proposals", route =>
        route.request().method() === "GET" ? route.fulfill({ json: { proposals: [] } }) : new Promise<void>(() => {}));
      await page.goto(`/work-orders/optimize?metroId=${day.metroId}&date=${date}`);
      await expect(page.getByRole("button", { name: "Data Sources" })).toBeVisible();
      await page.getByRole("button", { name: "Optimize Routes" }).click();
      const notice = page.getByText("Showing the current plan while the optimizer searches");
      await expect(notice).toBeVisible();
      const told = await boxOf(notice), logo = await boxOf(page.getByRole("img", { name: "Google Maps" })), frame = await boxOf(page.locator("canvas.maplibregl-canvas"));
      expect(told.x - frame.x).toBeCloseTo(10, 0);
      expect(logo.x - (told.x + told.width)).toBeGreaterThanOrEqual(9.5);
      // Centered on the map, as it is without Google's credit, it would have reached the credit.
      expect(frame.x + frame.width / 2 + told.width / 2).toBeGreaterThan(logo.x - 10);
    } finally { await cancelVisit(); }
  });

  test("shows Google's logo alone once Google names no source", async ({ page }) => {
    await watchTiles(page);
    await longCredit(page);
    day = await routeMapDay(page);
    await page.goto(`/work-orders/schedule?metroId=${day.metroId}&view=map`);
    const map = page.locator("[data-work-orders-map]"), sources = map.getByRole("button", { name: "Data Sources" });
    await expect(sources).toBeVisible();
    await page.route("**/api/map/satellite/attribution?**", route => route.fulfill({ json: { copyright: "" } }));
    await map.getByRole("button", { name: "Zoom in" }).click();
    await expect(sources).toHaveCount(0);
    await expect(map.getByRole("img", { name: "Google Maps" })).toBeVisible();
  });

  test("keeps a map error clear of Google's credit", async ({ page }) => {
    await watchTiles(page);
    await longCredit(page);
    day = await routeMapDay(page);
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill({ status: 503, json: { error: "Road geometry is unavailable." } }));
    await page.goto(`/work-orders/schedule?metroId=${day.metroId}&view=map`);
    const map = page.locator("[data-work-orders-map]");
    await expect(map.getByRole("button", { name: "Data Sources" })).toBeVisible();
    const error = map.getByRole("status").filter({ hasText: "Stop markers remain visible" });
    await expect(error).toBeVisible();
    const notice = await boxOf(error), logo = await boxOf(map.getByRole("img", { name: "Google Maps" }));
    expect(apart(notice, logo)).toBe(true);
    expect(apart(notice, await boxOf(map.getByRole("button", { name: "Fit map to the day" })))).toBe(true);
  });

  test("shows the streets and its own credit when the month's imagery is used up", async ({ page }) => {
    const asked = await watchTiles(page);
    day = await routeMapDay(page);
    await page.route(SATELLITE_TILE, route => route.fulfill({ status: 429, json: { error: "This month's satellite imagery allowance is used up." } }));
    await page.goto(`/work-orders/schedule?metroId=${day.metroId}&view=map`);
    const map = page.locator("[data-work-orders-map]");
    await expect(map.getByText("Satellite imagery is unavailable; the street map is shown.")).toBeVisible();
    await expect(map.getByRole("button", { name: "Map credits" })).toHaveAttribute("aria-expanded", "false");
    await expect(map.getByRole("img", { name: "Google Maps" })).toHaveCount(0);
    await expect.poll(() => asked.streets).toBeGreaterThan(0);
    // The day's anchors are still drawn on the street map.
    await expect(map.getByRole("img", { name: "Depot" })).toHaveCount(1);
  });
});

test.describe("the route map's limits", () => {
  let day: Awaited<ReturnType<typeof routeMapDay>>;
  test.afterEach(async () => { await day.cleanup(); });

  test("stops zooming out where the coverage fills it, cannot be dragged off it, and asks for no imagery outside it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const tiles: Array<{ z: number; x: number; y: number }> = [];
    page.on("request", request => {
      const match = /\/api\/map\/satellite\/(\d+)\/(\d+)\/(\d+)$/.exec(request.url());
      if (match !== null) tiles.push({ z: Number(match[1]), x: Number(match[2]), y: Number(match[3]) });
    });
    await watchTiles(page);
    day = await routeMapDay(page);
    await page.goto(`/work-orders/schedule?metroId=${day.metroId}&view=map`);
    const map = page.locator("[data-work-orders-map]");
    const camera = map.locator("[data-map-zoom]");
    await expect(map.getByRole("img", { name: "Google Maps" })).toBeVisible();
    const zoomOut = map.getByRole("button", { name: "Zoom out" });
    // Zooming out stops at the coverage; the button then says it can go no further. It is pressed until it greys, the
    // way a person would, without pairing each press with a reading: the day's framing can land during the first press
    // and the zoom is recorded only when a move ends, so a press and the zoom read after it may not match. A press that
    // lands as an ease reaches the limit does nothing, as for a person, so it is not made to wait for an enabled button.
    await expect.poll(async () => {
      if (await zoomOut.getAttribute("aria-disabled") !== "true") await zoomOut.click({ force: true });
      return zoomOut.getAttribute("aria-disabled");
    }, { timeout: 30_000, intervals: [700] }).toBe("true");
    // The last ease ends where the button greys; the camera then stays put at the limit.
    const settled = async () => { const at = await camera.getAttribute("data-map-zoom"); await page.waitForTimeout(400); return at !== null && at === await camera.getAttribute("data-map-zoom") ? at : null; };
    await expect.poll(settled).not.toBeNull();
    const limit = Number(await camera.getAttribute("data-map-zoom"));
    expect(limit).toBeGreaterThan(6);
    await zoomOut.click({ force: true });
    await page.waitForTimeout(400);
    await expect(camera).toHaveAttribute("data-map-zoom", limit.toFixed(3));
    // At that zoom the coverage fills the map's width, so a drag sideways cannot move the depot off where it is.
    const depot = map.getByRole("img", { name: "Depot" });
    const at = await depot.boundingBox();
    const canvas = await map.locator("canvas.maplibregl-canvas").boundingBox();
    if (at === null || canvas === null) throw new Error("The map and its depot must be drawn");
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.width / 2 + 500, canvas.y + canvas.height / 2, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    const after = await depot.boundingBox();
    expect(Math.abs((after?.x ?? Number.NaN) - at.x)).toBeLessThan(3);
    // Every tile asked for touches the coverage box: none was asked for past it.
    const area = coverageBounds([{ lat: 41.25, lng: -95.93, radiusMi: 65 }], AREA_MARGIN_MI);
    const lng = (x: number, z: number) => x / 2 ** z * 360 - 180;
    const lat = (y: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;
    expect(tiles.length).toBeGreaterThan(0);
    for (const { z, x, y } of tiles) {
      const touches = lng(x + 1, z) >= area.west && lng(x, z) <= area.east && lat(y, z) >= area.south && lat(y + 1, z) <= area.north;
      expect(touches, `tile ${z}/${x}/${y}`).toBe(true);
    }
  });
});

test.describe("the pin maps", () => {
  test("a technician's home pin is confirmed on imagery, and still when Google fails", async ({ page }) => {
    const metro = await prisma.metro.create({ data: { name: "Satellite home metro", timezone: "America/Chicago" } });
    const dealer = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Satellite home dealer" } });
    const depot = await prisma.depot.create({ data: { name: "Satellite home depot", metroId: metro.id, dealershipId: dealer.id, lat: 41.16, lng: -96.01 } });
    try {
      const asked = await watchTiles(page);
      await longCredit(page);
      await page.route("**/api/technicians/geocode", route => route.fulfill({ json: { candidates: [{
        lat: 41.1637462, lng: -96.0079032, precision: "APPROXIMATE",
        bounds: { south: 41.1623576, north: 41.1654397, west: -96.0109311, east: -96.0046578 },
      }] } }));
      const enterAddress = async () => {
        await page.goto("/technicians");
        await page.getByRole("button", { name: "+ Add Technician" }).click();
        await page.getByLabel("Street address").fill("2125 Crest Ridge Dr");
        await page.getByLabel("City", { exact: true }).fill("Papillion");
        await page.getByLabel("State", { exact: true }).fill("NE");
        await page.getByLabel("Postal Code").fill("68133");
      };
      await enterAddress();
      await expect(page.getByRole("img", { name: "Google Maps" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Confirm Home Pin" })).toBeEnabled();
      expect(asked.streets).toBe(0);
      // A pin map has the credit in its lower left, and opens it above the logo, clear of the zoom buttons.
      const sources = page.getByRole("button", { name: "Data Sources" }), opened = page.getByText(LONG_COPYRIGHT);
      await expect(sources).toHaveAttribute("aria-expanded", "false");
      await expect(opened).toHaveCount(0);
      await sources.click();
      const card = await boxOf(opened), logo = await boxOf(page.getByRole("img", { name: "Google Maps" })), zoom = await boxOf(page.getByRole("group", { name: "Zoom" }));
      const frame = await boxOf(page.locator("canvas.maplibregl-canvas"));
      expect(logo.x - frame.x).toBeCloseTo(10, 0);
      expect(frame.y + frame.height - (logo.y + logo.height)).toBeCloseTo(5, 0);
      expect(frame.y + frame.height - (zoom.y + zoom.height)).toBeCloseTo(10, 0);
      expect(card.y + card.height).toBeLessThanOrEqual(logo.y);
      expect(apart(card, zoom)).toBe(true);
      await sources.click();
      await expect(opened).toHaveCount(0);
      // Google failing (not the cap) ends imagery after a few tiles; the pin can still be confirmed on the streets.
      await page.route(SATELLITE_TILE, route => route.fulfill({ status: 502, json: { error: "Satellite imagery is unavailable." } }));
      await enterAddress();
      await expect(page.getByRole("button", { name: "Map credits" })).toBeVisible();
      await expect(page.getByRole("img", { name: "Google Maps" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Confirm Home Pin" })).toBeEnabled();
      await page.getByRole("button", { name: "Confirm Home Pin" }).click();
      await expect(page.getByText("Home pin confirmed")).toBeVisible();
      await expect.poll(() => asked.streets).toBeGreaterThan(0);
    } finally {
      await prisma.depot.delete({ where: { id: depot.id } });
      await prisma.dealership.delete({ where: { id: dealer.id } });
      await prisma.metro.delete({ where: { id: metro.id } });
    }
  });

  test("a new work order's pin stays placeable when the month's imagery is used up", async ({ page }) => {
    const metro = await scheduleMetro(prisma, "Satellite new work order");
    const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "SAT_PIN", name: "Satellite pin service", estDurationMin: 30 } });
    try {
      await mockBookingLocation(page);
      await page.route(SATELLITE_TILE, route => route.fulfill({ status: 429, json: { error: "This month's satellite imagery allowance is used up." } }));
      const drawer = await openNewWorkOrder(page, metro.metroId);
      await chooseReasonCode(drawer, service.code);
      for (const [label, value] of Object.entries({ "First Name": "Sat", "Last Name": "Pin", Email: "sat@example.invalid", Phone: "4025550100", City: "Omaha", State: "NE", ZIP: "68130" }))
        await field(page, label).fill(value);
      await page.getByLabel("Street Address").fill("123 Cascio Drive");
      await expect(drawer.getByText("123 Cascio Drive, Omaha, NE 68130")).toBeVisible();
      await expect(drawer.getByRole("button", { name: "Map credits" })).toBeVisible();
      await expect(drawer.getByText(/Map unavailable/)).toHaveCount(0);
      await expect(drawer.getByRole("button", { name: "Find Times" })).toBeEnabled();
    } finally {
      await prisma.serviceCatalog.delete({ where: { id: service.id } });
      await metro.cleanup();
    }
  });
});
