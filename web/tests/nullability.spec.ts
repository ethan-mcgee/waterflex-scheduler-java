import { test, expect } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { z } from "zod";
import { initialAvailability } from "../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { chooseReasonCode, openNewWorkOrder, scheduleMetro } from "./newWorkOrderPage";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

test("empty datasets expose no shift mutations and disable time-off submission", async ({ page }) => {
  expect(await prisma.serviceCatalog.count()).toBe(0);
  const metro = await scheduleMetro(prisma, "Empty dataset");
  try {
    const drawer = await openNewWorkOrder(page, metro.metroId);
    await expect(drawer.getByRole("button", { name: "Find Times" })).toBeDisabled();
  } finally { await metro.cleanup(); }
  await page.goto("/technicians");
  // A client with no branch has no technicians and no clock yet: the roster asks for a branch first.
  await expect(page.getByRole("heading", { name: "Add a Branch First" })).toBeVisible();
  await expect(page.getByRole("button", { name: /add exception|save day|edit .*exception|delete .*exception/i })).toHaveCount(0);
  await page.goto("/technicians/time-off");
  await page.getByRole("button", { name: /new request/i }).click();
  await expect(page.getByRole("button", { name: "Submit Request" })).toBeDisabled();
});

test("malformed booking responses retain entered form data and create no job", async ({ page }) => {
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_NULL_TEST", name: "UI test service", estDurationMin: 60 } });
  const metro = await scheduleMetro(prisma, "Malformed booking");
  try {
    await page.route("**/api/book/location", route => route.fulfill({ status: 200, contentType: "application/json", body: "null" }));
    const drawer = await openNewWorkOrder(page, metro.metroId);
    await chooseReasonCode(drawer, service.code);
    for (const [label, value] of Object.entries({ "First Name": "UI", "Last Name": "Test", Email: "ui@example.invalid", Phone: "4025550100", City: "Omaha", State: "NE", ZIP: "68102" }))
      await drawer.locator("label").filter({ hasText: new RegExp(`^${label}$`) }).locator("..").locator("input").fill(value);
    // The complete address is looked up on its own.
    await page.getByLabel("Street Address").fill("1 Main St");
    await expect(page.getByText("Invalid response. Reload before continuing.", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Street Address")).toHaveValue("1 Main St");
    expect(await prisma.job.count()).toBe(0);
  } finally { await prisma.serviceCatalog.delete({ where: { id: service.id } }); await metro.cleanup(); }
});

test("shift drafts follow the selected technician and time-off modal preserves failed input", async ({ page }) => {
  const metro = await prisma.metro.create({ data: { name: "UI controls metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "UI controls dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "UI controls depot", lat: 41.2, lng: -95.9,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "HOME", returnTo: "HOME" } } } });
  const first = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Ada Shift", color: "#2563eb", availabilityVersions: initialAvailability(420, 900), homeLat: 41.2, homeLng: -95.9, shiftStartMin: 420, shiftEndMin: 900,
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  const second = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Ben Shift", color: "#dc2626", availabilityVersions: initialAvailability(540, 1080), homeLat: 41.3, homeLng: -96.0, shiftStartMin: 540, shiftEndMin: 1080, active: false,
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_SHIFT_TEST", name: "Shift test service", estDurationMin: 60 } });
  const override = await prisma.technicianShiftOverride.create({ data: { technicianId: first.id, serviceDate: new Date("2099-10-05T00:00:00Z"), available: true, shiftStartMin: 480, shiftEndMin: 960 } });
  const dateParts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => dateParts.find(item => item.type === type)?.value ?? "";
  const currentDate = `${part("year")}-${part("month")}-${part("day")}`;
  const partial = await prisma.timeOffRequest.create({ data: { technicianId: first.id, category: "Other", reason: "Partial absence", status: "APPROVED",
    intervals: { create: { serviceDate: new Date(`${currentDate}T00:00:00Z`), startMin: 600, endMin: 720 } } } });
  const full = await prisma.timeOffRequest.create({ data: { technicianId: first.id, category: "Other", reason: "Full absence", status: "APPROVED",
    intervals: { create: { serviceDate: new Date(`${currentDate}T00:00:00Z`), startMin: 0, endMin: 1440 } } } });
  const malformed = await prisma.timeOffRequest.create({ data: { technicianId: first.id, category: "Other", reason: "Malformed analysis", status: "PENDING",
    intervals: { create: { serviceDate: new Date("2099-10-06T00:00:00Z"), startMin: 480, endMin: 1020 } },
    report: { create: { status: "ANALYZING", data: { days: null } } } } });
  try {
    await page.route("**/api/dispatch/availability", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) }));
    await page.goto("/technicians");
    await expect(page.getByRole("button", { name: "Shift test service" })).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("button", { name: "+ Add Exception" }).click();
    await expect(page.getByLabel("Start")).toHaveValue("07:00");
    await page.getByRole("button", { name: /Ben Shift/ }).click();
    await expect(page.getByText("Inactive Technician", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "+ Add Exception" }).click();
    await expect(page.getByLabel("Start")).toHaveValue("09:00");
    await page.getByRole("button", { name: /Ada Shift/ }).click();
    await page.getByRole("button", { name: `Edit Ada Shift's exception for 2099-10-05` }).click();
    await expect(page.getByLabel("Date")).toBeDisabled();
    page.once("dialog", async dialog => { expect(dialog.message()).toContain("default shift hours will be restored"); await dialog.dismiss(); });
    await page.getByRole("button", { name: `Delete Ada Shift's exception for 2099-10-05` }).click();

    await page.route("**/api/time-off", route => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "Overlapping time-off request" }) }));
    await page.goto("/technicians/time-off");
    await expect(page.getByText("Progress Unknown", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Pending" }).click();
    await expect(page.getByRole("button", { name: "Pending" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Analysis 0% complete")).toBeVisible();
    // A partly analyzed request is continued from the page, one day per call to the scheduling API.
    await expect(page.getByRole("button", { name: "Continue Analysis" })).toBeVisible();
    await page.getByRole("button", { name: "Ada Shift" }).click();
    await expect(page.getByText("The saved analysis report is malformed.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Ready for Review" }).click();
    await expect(page.getByText(/No requests match the ready for review filter/)).toBeVisible();
    const opener = page.getByRole("button", { name: /new request/i });
    await opener.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByLabel("Technician")).toBeFocused();
    await page.getByLabel("First Date").fill("2099-10-06");
    await page.getByLabel("Explain the Planned Absence").fill("Keep this explanation after failure");
    await page.getByRole("button", { name: "Submit Request" }).click();
    await expect(page.locator("p[role=alert]")).toHaveText("Overlapping time-off request");
    await expect(page.getByLabel("Explain the Planned Absence")).toHaveValue("Keep this explanation after failure");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(opener).toBeFocused();
  } finally {
    await prisma.timeOffRequest.deleteMany({ where: { id: { in: [partial.id, full.id, malformed.id] } } });
    await prisma.technicianShiftOverride.delete({ where: { id: override.id } });
    await prisma.serviceCatalog.delete({ where: { id: service.id } });
    await prisma.technician.deleteMany({ where: { id: { in: [first.id, second.id] } } });
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});

test("dispatch retains missing-location appointments and shows malformed-history errors", async ({ page }) => {
  const metro = await prisma.metro.create({ data: { name: "UI test metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "UI test dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "UI test depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "HOME", returnTo: "HOME" } } } });
  const tech = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "UI test tech", color: "#059669", availabilityVersions: initialAvailability(480, 1020), homeLat: 41.25, homeLng: -95.93, shiftStartMin: 480, shiftEndMin: 1020,
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_LOCATION_TEST", name: "UI location service", estDurationMin: 60 } });
  const customer = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName: "Missing", lastName: "Location", email: "missing@example.invalid", phone: "4025550100" } });
  const address = await prisma.address.create({ data: { customerId: customer.id, line1: "Unverified address", city: "Omaha", state: "NE", postalCode: "68102" } });
  const job = await prisma.job.create({ data: { customerId: customer.id, addressId: address.id, serviceId: service.id, durationMin: 60, status: "SCHEDULED" } });
  const start = new Date("2026-10-05T15:00:00Z"), end = new Date("2026-10-05T16:00:00Z");
  const appointment = await prisma.appointment.create({ data: { jobId: job.id, technicianId: tech.id, serviceDate: new Date("2026-10-05T00:00:00Z"), windowStart: start, windowEnd: end, plannedStart: start, plannedEnd: end, sequence: 0 } });
  try {
    await page.route("**/api/dispatch/**", route => route.fulfill({ status: 200, contentType: "application/json", body: "null" }));
    await page.goto("/work-orders/optimize?date=2026-10-05");
    await expect(page.getByText("Missing Location", { exact: true })).toBeVisible();
    await expect(page.getByText("Location data missing. Routing is blocked.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Optimize Routes" })).toBeDisabled();
    await expect(page.getByText("Invalid response. Reload before continuing.", { exact: true })).toBeVisible();
  } finally {
    await prisma.appointment.delete({ where: { id: appointment.id } }); await prisma.job.delete({ where: { id: job.id } });
    await prisma.address.delete({ where: { id: address.id } }); await prisma.customer.delete({ where: { id: customer.id } });
    await prisma.serviceCatalog.delete({ where: { id: service.id } });
    await prisma.technician.delete({ where: { id: tech.id } });
    await prisma.depot.delete({ where: { id: depot.id } }); await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});

test("sequential runs default to a fixed 30-mile radius and submit the selected preset", async ({ page }) => {
  const id = "44444444-4444-4444-8444-444444444444";
  let submittedConfig: unknown;
  await page.route("**/api/dispatch/testing**", async route => {
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ runs: [], horizon: { mode: "FIXED", dates: ["2026-10-05"] }, setup: { metroId: "metro-omaha", timeZone: "America/Chicago", source: "GENERATED", locatedAccounts: 0 } }) });
    const body = z.object({ action: z.string(), config: z.unknown().optional() }).parse(route.request().postDataJSON() as unknown);
    if (body.action === "create") submittedConfig = body.config;
    const parsed = z.object({ count: z.number(), seed: z.number().nullable(), policy: z.string(), weights: z.array(z.number()), radiusMi: z.number() })
      .parse(submittedConfig);
    const run = { id, status: "STOPPED", createdAt: "2026-09-21T12:00:00Z", config: { ...parsed, seed: parsed.seed ?? 123 },
      purgedAt: null, purgedCount: null, generation: null, revision: 1, error: null, horizon: ["2026-10-05"], currentHorizon: { mode: "DYNAMIC", dates: ["2026-10-05"] }, timeZone: "America/Chicago", technicians: [],
      requests: [], previews: [] };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(run) });
  });
  await page.goto("/dispatch/testing");
  const radius = page.getByLabel("Generation Radius");
  await expect(radius).toHaveValue("30");
  await expect(radius.locator("option")).toHaveText(["10 miles", "20 miles", "30 miles", "45 miles", "65 miles"]);
  await radius.selectOption("45");
  await page.getByRole("button", { name: "Start New Run" }).click();
  await expect.poll(() => z.object({ radiusMi: z.number() }).parse(submittedConfig).radiusMi).toBe(45);
  await expect(page.getByText(/45-mile generation radius/)).toBeVisible();
});

/** A daily proposal as the testing page receives it. */
const proposalFixture = (overrides: Record<string, unknown> = {}) => ({ proposalId: "proposal-ui-test", serviceDate: "2026-10-05",
  createdAt: "2026-09-21T12:00:00Z", decision: "IMPROVED", reason: "Lower modeled cost", costCents: 12345, state: "OPEN", committedAt: null,
  refusal: null, deniedAt: null, routes: [], unresolvedAppointmentIds: [], skippedTechnicianDays: [], changes: [], overnightRunId: null, ...overrides });

/** A booked sequential request on 2026-10-05 as the testing page receives it. */
const bookedRequestFixture = (runId: string, ordinal: number) => {
  const slot = { offerId: `offer-${ordinal}`, date: "2026-10-05", windowStart: "2026-10-05T14:00:00Z", windowEnd: "2026-10-05T18:00:00Z", expiresAt: "2026-09-21T12:10:00Z" };
  return { id: `booking-test:${runId}:${ordinal}`, ordinal, status: "BOOKED", offers: [slot], selected: slot, elapsedMs: 1200, serviceDate: "2026-10-05",
    startedAt: "2026-09-21T12:00:00Z", error: null, attempts: [],
    input: { ordinal, serviceCode: "SOFTENER_INSTALL", selectionUnit: 0.5, location: { slug: `fixture-${ordinal}`, neighborhood: "Downtown",
      line1: `${100 + ordinal} Fixture St`, city: "Omaha", state: "NE", postalCode: "68102", lat: 41.2565, lng: -95.9345 } } };
};

test("each request shows the days its search covered and its stage times, and what was not measured says so", async ({ page }) => {
  const id = "55555555-5555-4555-8555-555555555555";
  const attempt = (stages: Record<string, unknown> | undefined) => ({ at: "2026-09-21T12:00:00Z", horizon: stages ? ["2026-10-05", "2026-10-06"] : [],
    elapsedMs: 900, offers: [], selected: null, outcome: "BOOKED", error: null, search: null, ...(stages ? { stages } : {}) });
  const requests = [
    { ...bookedRequestFixture(id, 0), attempts: [attempt({ searchedDates: ["2026-10-05", "2026-10-06"], refinement: "COMPLETE", insertionMs: 38, refinementMs: 250 })] },
    { ...bookedRequestFixture(id, 1), attempts: [attempt({ searchedDates: ["2026-10-05"], refinement: "SKIPPED", insertionMs: 12 })] },
    // A run saved before searches were measured: its attempt has no stages.
    { ...bookedRequestFixture(id, 2), attempts: [{ ...attempt(undefined), horizon: ["2026-10-05", "2026-10-06", "2026-10-07"] }] },
  ];
  const run = { id, status: "COMPLETED", createdAt: "2026-09-21T12:00:00Z", config: { count: 3, seed: 42, policy: "earliest", weights: [1, 1, 1, 1], radiusMi: 30 },
    purgedAt: null, purgedCount: null, generation: null, revision: 2, error: null, horizon: ["2026-10-05"], currentHorizon: { mode: "DYNAMIC", dates: ["2026-10-05", "2026-10-06"] }, timeZone: "America/Chicago", technicians: [],
    requests, previews: [] };
  await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
  await page.route("**/api/dispatch/geometry**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    type: "FeatureCollection", routingIdentity: "routing-test", serviceDate: "2026-10-05", phase: "current", features: [], stops: [] }) }));
  await page.route("**/api/dispatch/testing**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(
    new URL(route.request().url()).searchParams.has("id") ? run : { runs: [run], horizon: null, setup: { metroId: "metro-omaha", timeZone: "America/Chicago", source: "GENERATED", locatedAccounts: 0 } }) }));

  await page.goto(`/dispatch/testing?run=${id}`);
  await expect(page.getByText("Booking Horizon Today: 2026-10-05, 2026-10-06 (dynamic horizon, America/Chicago).")).toBeVisible();
  const rows = page.locator("table tbody tr");
  await expect(rows.nth(0)).toContainText("2026-10-05 to 2026-10-06 (2 days)");
  await expect(rows.nth(0)).toContainText("38 ms");
  await expect(rows.nth(0)).toContainText("250 ms");
  await expect(rows.nth(1)).toContainText("2026-10-05 (1 day)");
  await expect(rows.nth(1)).toContainText("not run (skipped)");
  await expect(rows.nth(2).getByRole("cell", { name: "not measured" })).toHaveCount(3);
  await expect(page.getByText("Mean Insertion 25.0 ms (2)")).toBeVisible();
  await expect(page.getByText("Mean Refinement 250.0 ms (1)")).toBeVisible();
});

test("an unavailable booking horizon is named, not shown as an empty list", async ({ page }) => {
  await page.route("**/api/dispatch/testing**", route => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ runs: [], horizon: null, setup: null }) }));
  await page.goto("/dispatch/testing");
  await expect(page.getByText(/Booking Horizon Today: unavailable/)).toBeVisible();
  // A client without a branch has no area to test, and the page says so rather than offering a run.
  await expect(page.getByText("The active client has no branch yet, so it has no service area to test. Add a branch first.")).toBeVisible();
});

test("running sequential polling retains each booked day's route map and does not refetch roads", async ({ page }) => {
  const id = "22222222-2222-4222-8222-222222222222";
  // Two bookings on one day share one route map; a run has no proposals. The run names the technician whose route the
  // map draws, so the route is drawn rather than refused as an unknown technician's.
  const technician = { id: "tech-route", name: "Route Tech", color: "#2563eb", photoUrl: null, homeLat: 41.3, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020 };
  const run = { id, status: "RUNNING", createdAt: "2026-09-21T12:00:00Z", config: { count: 2, seed: 42, policy: "earliest", weights: [1, 1, 1, 1], radiusMi: 30 },
    purgedAt: null, purgedCount: null, generation: null, revision: 2, error: null, horizon: ["2026-10-05"], currentHorizon: { mode: "DYNAMIC", dates: ["2026-10-05"] }, timeZone: "America/Chicago", technicians: [technician],
    requests: [bookedRequestFixture(id, 0), bookedRequestFixture(id, 1)], previews: [] };
  let runReads = 0;
  const geometryQueries: string[] = [];
  await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
  await page.route("**/api/dispatch/geometry**", route => {
    geometryQueries.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      type: "FeatureCollection", routingIdentity: "routing-test", serviceDate: "2026-10-05", phase: "current", stops: [],
      features: [{ type: "Feature", properties: { technicianId: technician.id, interval: `${technician.id}:0`, legIndex: 0, seconds: 1200, meters: 10729 },
        geometry: { type: "LineString", coordinates: [[-95.95, 41.3], [-95.9, 41.28]] } }],
    }) });
  });
  await page.route("**/api/dispatch/testing**", route => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.searchParams.has("id")) runReads++;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(
      route.request().method() === "GET" && !url.searchParams.has("id") ? { runs: [run], horizon: { mode: "FIXED", dates: ["2026-10-05"] }, setup: { metroId: "metro-omaha", timeZone: "America/Chicago", source: "GENERATED", locatedAccounts: 0 } } : run) });
  });

  await page.goto(`/dispatch/testing?run=${id}`);
  await expect(page.getByRole("article", { name: "Routes for 2026-10-05" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Saved Proposals" })).toHaveCount(0);
  await expect.poll(() => geometryQueries.length).toBe(1);
  expect(geometryQueries).toEqual(["?metroId=metro-omaha&date=2026-10-05"]);
  await expect(page.getByText(/Unknown route technician/)).toHaveCount(0);
  const canvas = page.locator(".maplibregl-canvas");
  await expect(canvas).toHaveCount(1);
  await canvas.evaluate(element => { element.dataset.pollingMap = "retained"; });
  await page.waitForTimeout(2200);
  await expect.poll(() => runReads, { timeout: 5000 }).toBeGreaterThanOrEqual(2);
  expect(geometryQueries).toHaveLength(1);
  await expect(canvas).toHaveAttribute("data-polling-map", "retained");
});

test("address generation progress survives pause, reload, and resume into booking", async ({ page }) => {
  const id = "33333333-3333-4333-8333-333333333333";
  const progress = { acceptedCount: 1, targetCount: 3, candidatesTried: 12, batches: 3, elapsedMs: 154000,
    completedAt: null as string | null, consecutiveNoProgressBatches: 3 };
  let status = "PAUSED", advanceCalls = 0;
  let releaseAdvance!: () => void;
  const advanceGate = new Promise<void>(resolve => { releaseAdvance = resolve; });
  const responseRun = () => ({ id, status, createdAt: "2026-09-21T12:00:00Z",
    config: { count: 3, seed: 42, policy: "earliest", weights: [1, 1, 1, 1], radiusMi: 30 }, purgedAt: null, purgedCount: null,
    generation: { ...progress }, revision: status === "RUNNING" ? 3 : 4, error: null, horizon: ["2026-10-05"], currentHorizon: { mode: "DYNAMIC", dates: ["2026-10-05"] }, timeZone: "America/Chicago", technicians: [],
    requests: [], previews: [] });
  await page.route("**/api/dispatch/testing**", async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify(url.searchParams.has("id") ? responseRun() : { runs: [responseRun()], horizon: { mode: "FIXED", dates: ["2026-10-05"] }, setup: { metroId: "metro-omaha", timeZone: "America/Chicago", source: "GENERATED", locatedAccounts: 0 } }) });
    const body = z.object({ action: z.string() }).parse(route.request().postDataJSON() as unknown);
    if (body.action === "resume") status = "RUNNING";
    if (body.action === "pause") { status = "PAUSED"; releaseAdvance(); }
    if (body.action === "advance") {
      advanceCalls++;
      if (advanceCalls === 1) { await advanceGate; progress.acceptedCount = 2; progress.candidatesTried = 24; progress.batches = 4; progress.consecutiveNoProgressBatches = 0; }
      else { progress.acceptedCount = 3; progress.candidatesTried = 30; progress.batches = 5; progress.completedAt = "2026-09-21T12:03:00Z"; status = "COMPLETED"; }
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(responseRun()) });
  });
  await page.goto(`/dispatch/testing?run=${id}`);
  await expect(page.getByText("1 of 3 addresses ready.", { exact: false })).toBeVisible();
  await expect(page.getByText(/No new addresses were found in the last 3 batches/)).toBeVisible();
  await expect(page.getByRole("option", { name: /1\/3 addresses/ })).toBeAttached();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeEnabled();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("2 of 3 addresses ready.", { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByText("2 of 3 addresses ready.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("3 of 3 addresses ready.", { exact: false })).toBeVisible();
  await expect(page.getByText(/Address generation complete/)).toBeVisible();
});

test("older runs' saved engine previews and unresolved proposals cannot be applied", async ({ page }) => {
  const id = "33333333-3333-4333-8333-333333333333";
  // A run saved before the public API holds an engine optimization run.
  const engine = { run_id: "engine-preview", metro_id: "metro-omaha", service_date: "2026-10-05", status: "PREVIEW", reason: null,
    solver_status: "SOLVED", solve_ms: 10, routing_identity: "routing-test", configuration_version: "config-test", objective_improvement: 0,
    churn_penalty_minutes: 0, optimized: false, appointments_moved: 2, created_at: "2026-09-21T12:00:00Z", applied_at: null, warnings: [],
    route_summary_before: [], route_summary_after: [], changes: [] };
  const unresolved = proposalFixture({ proposalId: "proposal-unresolved", serviceDate: "2026-10-06", decision: "REJECTED_BY_POLICY",
    reason: "Some appointments could not be placed", state: "NOT_COMMITTABLE", unresolvedAppointmentIds: ["unplaced"] });
  const run = { id, status: "COMPLETED", createdAt: "2026-09-21T12:00:00Z", config: { count: 1, seed: 42, policy: "earliest", weights: [1, 1, 1, 1], radiusMi: 30 },
    purgedAt: null, purgedCount: null, generation: null, revision: 2, error: null, horizon: ["2026-10-05", "2026-10-06"], currentHorizon: { mode: "DYNAMIC", dates: ["2026-10-05", "2026-10-06"] }, timeZone: "America/Chicago", technicians: [], requests: [],
    previews: [{ id: "engine", serviceDate: "2026-10-05", optimizationId: "engine-preview", result: engine, error: null },
      { id: "unresolved", serviceDate: "2026-10-06", optimizationId: unresolved.proposalId, result: unresolved, error: null }] };
  await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
  await page.route("**/api/dispatch/geometry**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    type: "FeatureCollection", routingIdentity: "routing-test", serviceDate: new URL(route.request().url()).searchParams.get("date"), phase: "current", features: [], stops: [],
  }) }));
  await page.route("**/api/dispatch/testing**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(
    new URL(route.request().url()).searchParams.has("id") ? run : { runs: [run], horizon: { mode: "FIXED", dates: ["2026-10-05", "2026-10-06"] }, setup: { metroId: "metro-omaha", timeZone: "America/Chicago", source: "GENERATED", locatedAccounts: 0 } }) }));
  await page.goto(`/dispatch/testing?run=${id}`);
  await expect(page.getByRole("heading", { name: "Saved Proposals" })).toBeVisible();
  await expect(page.getByText(/Saved engine preview engine-preview: preview, 2 appointment\(s\) moved. Engine previews can no longer be applied./)).toBeVisible();
  await expect(page.getByText("Unresolved appointments: unplaced.", { exact: true })).toBeVisible();
  await expect(page.getByText("Nothing to Apply", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Apply Proposal" })).toHaveCount(0);
});

test("an older run's saved proposal confirms guarded apply, reports conflicts, and confirms purge", async ({ page }) => {
  const id = "11111111-1111-4111-8111-111111111111";
  const proposal = proposalFixture();
  const baseRun = { id, status: "COMPLETED", createdAt: "2026-09-21T12:00:00Z", config: { count: 1, seed: 42, policy: "earliest", weights: [1, 1, 1, 1], radiusMi: 30 },
    purgedAt: null, purgedCount: null, generation: null, revision: 2, error: null, horizon: ["2026-10-05"], currentHorizon: { mode: "DYNAMIC", dates: ["2026-10-05"] }, timeZone: "America/Chicago", technicians: [], requests: [] };
  let applied = false, purged = false, applyCalls = 0, runReads = 0;
  const committed = () => ({ ...proposal, state: "COMMITTED", committedAt: "2026-09-21T13:00:00Z" });
  await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
  await page.route("**/api/dispatch/geometry**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    type: "FeatureCollection", routingIdentity: "routing-test", serviceDate: "2026-10-05", phase: "current", features: [], stops: [],
  }) }));
  await page.route("**/api/dispatch/proposals/commit", async route => {
    applyCalls++;
    expect(route.request().postDataJSON()).toEqual({ proposalId: proposal.proposalId });
    if (applyCalls === 1) return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "Schedule version changed" }) });
    applied = true; return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(committed()) });
  });
  await page.route("**/api/dispatch/testing**", async route => {
    if (route.request().method() === "POST") {
      const body = z.object({ action: z.string() }).safeParse(route.request().postDataJSON() as unknown);
      if (body.success && body.data.action === "purge") purged = true;
    }
    const run = { ...baseRun, status: purged ? "PURGED" : "COMPLETED", purgedAt: purged ? "2026-09-21T14:00:00Z" : null, purgedCount: purged ? 1 : null,
      previews: [{ id: `${id}:2026-10-05`, serviceDate: "2026-10-05", optimizationId: proposal.proposalId, result: applied ? committed() : proposal, error: null }] };
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.searchParams.has("id")) runReads++;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(route.request().method() === "GET" && !url.searchParams.has("id") ? { runs: [run], horizon: { mode: "FIXED", dates: ["2026-10-05"] }, setup: { metroId: "metro-omaha", timeZone: "America/Chicago", source: "GENERATED", locatedAccounts: 0 } } : run) });
  });
  await page.goto(`/dispatch/testing?run=${id}`);
  await expect(page.getByRole("button", { name: "Apply Proposal" })).toBeVisible();
  const readsAfterLoad = runReads;
  await page.waitForTimeout(2200);
  expect(runReads).toBe(readsAfterLoad);
  await page.getByRole("button", { name: "Reload Progress" }).click();
  await expect.poll(() => runReads).toBe(readsAfterLoad + 1);
  page.once("dialog", dialog => dialog.dismiss()); await page.getByRole("button", { name: "Apply Proposal" }).click(); expect(applyCalls).toBe(0);
  page.once("dialog", dialog => dialog.accept()); await page.getByRole("button", { name: "Apply Proposal" }).click();
  await expect(page.getByText("Schedule version changed", { exact: true })).toBeVisible();
  page.once("dialog", dialog => dialog.accept()); await page.getByRole("button", { name: "Apply Proposal" }).click();
  await expect(page.getByRole("button", { name: "Apply Proposal" })).toHaveCount(0);
  await expect(page.getByText("Applied", { exact: true })).toBeVisible();
  page.once("dialog", dialog => dialog.accept()); await page.getByRole("button", { name: "Delete Generated Appointments" }).click();
  await expect(page.getByText(/Purged 1 generated appointment/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete Generated Appointments" })).toBeEnabled();
});

test("a queued overnight run with no worker says so, is cancelled in place, and a lost portal is retried rather than shown raw", async ({ page }) => {
  const run = { runId: "8f7d2a52-5a0f-4c39-9c86-4a1f0f6b2c11", trigger: "MANUAL", scheduledFor: null, createdAt: "2026-12-18T20:19:06.000Z",
    startedAt: null, finishedAt: null, days: [] };
  let status: "QUEUED" | "CANCELLED" = "QUEUED";
  // The portal is unreachable, as a stopped or restarting one is, until the page has said so.
  let reachable = false;
  const cancels: unknown[] = [];
  await page.route(/\/api\/clients\/overnight$/, route => {
    if (route.request().method() === "GET" && !reachable) return route.abort("connectionrefused");
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ times: [],
      runs: [{ ...run, status, finishedAt: status === "CANCELLED" ? "2026-12-18T20:30:00.000Z" : null }],
      // No worker has ever reported: the run is called stuck, not given a made-up last report.
      workerSeenAt: null, workerSilent: true }) });
  });
  await page.route("**/api/clients/overnight/run/cancel", async route => {
    cancels.push(route.request().postDataJSON());
    status = "CANCELLED";
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ run: { ...run, status, finishedAt: "2026-12-18T20:30:00.000Z" } }) });
  });
  await page.goto("/settings/optimizer?tab=overnight");
  const card = page.getByRole("region", { name: "Overnight Optimization" });
  await expect(card.getByRole("alert")).toHaveText("Lost contact with the portal. Retrying.");
  await expect(card.getByText("Failed to fetch")).toHaveCount(0);
  // The page keeps trying, and the message goes once the portal answers.
  reachable = true;
  await expect(card.getByText("No overnight worker is running. Start the stack with docker compose up.")).toBeVisible({ timeout: 15000 });
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Run Now" })).toBeDisabled();

  await card.getByRole("button", { name: "Cancel Run" }).click();
  const question = card.getByRole("group", { name: "Cancel the overnight run" });
  await expect(question).toContainText("Days already proposed stay for review.");
  await question.getByRole("button", { name: "Keep Running" }).click();
  expect(cancels).toHaveLength(0);
  await card.getByRole("button", { name: "Cancel Run" }).click();
  await question.getByRole("button", { name: "Cancel Run" }).click();
  await expect(card.getByRole("status")).toHaveText("Run cancelled. Days already proposed stay for review.");
  expect(cancels).toEqual([{ runId: run.runId }]);
  await expect(card.locator("summary")).toContainText("| Cancelled |");
  await expect(card.getByRole("button", { name: "Run Now" })).toBeEnabled();
  await expect(card.getByRole("button", { name: "Cancel Run" })).toHaveCount(0);
});
