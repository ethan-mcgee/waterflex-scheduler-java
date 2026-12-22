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

/** Answers the map's credit request with the long credit. */
async function longCredit(page: Page) {
  await page.route("**/api/map/satellite/attribution?**", route => route.fulfill({ json: { copyright: LONG_COPYRIGHT } }));
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("The element must be drawn");
  return box;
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
  return { metroId: metro.id, cleanup: async () => {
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

  test("shows Google's credit in full where it fits, and gives way to the open legend without covering it", async ({ page }) => {
    await watchTiles(page);
    await longCredit(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    day = await routeMapDay(page);
    await page.goto(`/work-orders/schedule?metroId=${day.metroId}&view=map`);
    const map = page.locator("[data-work-orders-map]");
    const logo = map.getByRole("img", { name: "Google Maps" }), credit = map.getByText(LONG_COPYRIGHT), sources = map.getByRole("button", { name: "Data Sources" });
    await expect(credit).toBeVisible();
    await expect(sources).toHaveCount(0);
    // Google's logo is 18 of its file's 22px, and must stand 16 to 19px high with 10px clear above it.
    const drawn = await boxOf(logo);
    expect(drawn.height * 18 / 22).toBeGreaterThanOrEqual(15.9);
    expect(drawn.height * 18 / 22).toBeLessThanOrEqual(19);
    const fit = await boxOf(map.getByRole("button", { name: "Fit map to the day" }));
    expect(drawn.y - (fit.y + fit.height)).toBeGreaterThanOrEqual(10);
    // Narrowed until the credit has room beside the legend's pill but not beside its open card.
    const room = await boxOf(map.locator("canvas.maplibregl-canvas"));
    await page.setViewportSize({ width: Math.round(1440 - room.width + 680), height: 900 });
    await expect(credit).toBeVisible();
    await map.getByRole("button", { name: "Legend", exact: true }).click();
    await expect(sources).toBeVisible();
    await expect(credit).toBeHidden();
    const legend = await boxOf(map.getByRole("region", { name: "Map legend" })), beside = await boxOf(logo);
    expect(beside.x).toBeGreaterThanOrEqual(legend.x + legend.width + 10);
    await map.getByRole("button", { name: "Collapse legend" }).click();
    await expect(credit).toBeVisible();
    await expect(sources).toHaveCount(0);
  });

  test("keeps a map error clear of Google's credit", async ({ page }) => {
    await watchTiles(page);
    await longCredit(page);
    day = await routeMapDay(page);
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill({ status: 503, json: { error: "Road geometry is unavailable." } }));
    await page.goto(`/work-orders/schedule?metroId=${day.metroId}&view=map`);
    const map = page.locator("[data-work-orders-map]");
    await expect(map.getByText(LONG_COPYRIGHT)).toBeVisible();
    const error = map.getByRole("status").filter({ hasText: "Stop markers remain visible" });
    await expect(error).toBeVisible();
    const notice = await boxOf(error), logo = await boxOf(map.getByRole("img", { name: "Google Maps" }));
    expect(notice.y + notice.height).toBeLessThanOrEqual(logo.y);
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
      // The wide map shows the long credit in full. Narrowed, it has no room for it, so "Data Sources" opens it, clear of
      // the logo and the zoom buttons.
      const sources = page.getByRole("button", { name: "Data Sources" }), opened = page.getByText(LONG_COPYRIGHT).filter({ visible: true });
      await expect(opened).toHaveCount(1);
      await expect(sources).toHaveCount(0);
      const wide = page.viewportSize();
      if (wide === null) throw new Error("The browser must have a window size");
      await page.setViewportSize({ width: 420, height: wide.height });
      await expect(sources).toHaveAttribute("aria-expanded", "false");
      await expect(opened).toHaveCount(0);
      await sources.click();
      await expect(sources).toHaveAttribute("aria-expanded", "true");
      await expect(opened).toHaveCount(1);
      const card = await boxOf(opened), logo = await boxOf(page.getByRole("img", { name: "Google Maps" })), zoom = await boxOf(page.getByRole("group", { name: "Zoom" }));
      expect(card.y + card.height).toBeLessThanOrEqual(logo.y);
      expect(card.x + card.width).toBeLessThanOrEqual(zoom.x);
      await sources.click();
      await expect(opened).toHaveCount(0);
      await page.setViewportSize(wide);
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
