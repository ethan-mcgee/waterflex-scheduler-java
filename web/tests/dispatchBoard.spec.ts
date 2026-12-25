import { test, expect, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability } from "../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { randomUUID } from "node:crypto";
import { cancelRequestBody, commitProposalRequest, previewRequest } from "../lib/contracts";
import { addCalendarDays, todayInTz } from "../lib/date";
import { longDate, shortDate } from "../app/dispatch/format";
import { halvesJpeg } from "./technicianPhotoFixture";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

const DATE = "2026-10-05";
const at = (hour: number, minute = 0, date = DATE) => `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;

type Fixture = { date: string; metroId: string; first: { id: string }; second: { id: string }; north: string; south: string; cleanup: () => Promise<void> };

/** A metro day with two technicians: the first has two visits, the second none, and the depot sends routes out from the depot and home at night. */
async function seed(date = DATE): Promise<Fixture> {
  const metro = await prisma.metro.create({ data: { name: "Board browser metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Board browser dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Board browser depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "DEPOT", returnTo: "HOME" } } } });
  const technician = (name: string, color: string, homeLat: number) => prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name, color,
    homeLat, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  const first = await technician("Board First Tech", "#dc2626", 41.3);
  const second = await technician("Board Second Tech", "#059669", 41.2);
  const service = await prisma.serviceCatalog.create({ data: { clientId: DEFAULT_CLIENT_ID, code: "UI_BOARD_TEST", name: "Softener service", estDurationMin: 45 } });
  const visit = async (lastName: string, lat: number, sequence: number, hour: number, pinned: boolean) => {
    const customer = await prisma.customer.create({ data: { clientId: DEFAULT_CLIENT_ID, firstName: "Board", lastName, email: `${lastName.toLowerCase()}@example.invalid`, phone: "4025550100" } });
    const address = await prisma.address.create({ data: { customerId: customer.id, line1: `${sequence + 1} Main St`, city: "Omaha", state: "NE", postalCode: "68102", lat, lng: -95.9,
      geocodePrecision: "ROOFTOP", pinConfirmedAt: pinned ? new Date("2026-09-01T00:00:00Z") : null } });
    const job = await prisma.job.create({ data: { customerId: customer.id, addressId: address.id, serviceId: service.id, durationMin: 45, status: "SCHEDULED" } });
    const appointment = await prisma.appointment.create({ data: { jobId: job.id, technicianId: first.id, serviceDate: new Date(`${date}T00:00:00Z`),
      windowStart: new Date(at(hour, 0, date)), windowEnd: new Date(at(hour + 2, 0, date)), plannedStart: new Date(at(hour, 15, date)), plannedEnd: new Date(at(hour + 1, 0, date)), sequence } });
    return { customer, address, job, appointment };
  };
  const north = await visit("North", 41.28, 0, 15, true);
  const south = await visit("South", 41.22, 1, 17, false);
  return { date, metroId: metro.id, first, second, north: north.appointment.id, south: south.appointment.id, cleanup: async () => {
    for (const item of [north, south]) {
      await prisma.appointment.delete({ where: { id: item.appointment.id } }); await prisma.job.delete({ where: { id: item.job.id } });
      await prisma.address.delete({ where: { id: item.address.id } }); await prisma.customer.delete({ where: { id: item.customer.id } });
    }
    await prisma.serviceCatalog.delete({ where: { id: service.id } });
    await prisma.technician.deleteMany({ where: { id: { in: [first.id, second.id] } } });
    await prisma.depot.delete({ where: { id: depot.id } }); await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  } };
}

const leg = (technicianId: string, legIndex: number, from: [number, number], to: [number, number]) => ({ type: "Feature",
  properties: { technicianId, interval: `${technicianId}:0`, legIndex, seconds: 1200, meters: 10729 }, geometry: { type: "LineString", coordinates: [from, to] } });

function geometry(fixture: Fixture, phase: "current" | "proposal", costCents: number | null) {
  const depot: [number, number] = [-95.93, 41.25], firstHome: [number, number] = [-95.95, 41.3], secondHome: [number, number] = [-95.95, 41.2];
  const north: [number, number] = [-95.9, 41.28], south: [number, number] = [-95.9, 41.22];
  const { first, second, date } = fixture;
  const moved = phase === "proposal";
  const stops = [{ id: fixture.north, technicianId: first.id, sequence: 0, plannedStart: at(15, 15, date), lat: north[1], lng: north[0] },
    { id: fixture.south, technicianId: moved ? second.id : first.id, sequence: moved ? 0 : 1, plannedStart: at(17, moved ? 5 : 15, date), lat: south[1], lng: south[0] }];
  const features = moved
    ? [leg(first.id, 0, depot, north), leg(first.id, 1, north, firstHome), leg(second.id, 0, depot, south), leg(second.id, 1, south, secondHome)]
    : [leg(first.id, 0, depot, north), leg(first.id, 1, north, south), leg(first.id, 2, south, firstHome)];
  const endpoint = (technicianId: string, home: [number, number]) => ({ technicianId, departure: "DEPOT", returnTo: "HOME",
    departureLat: depot[1], departureLng: depot[0], returnLat: home[1], returnLng: home[0] });
  const seconds = features.length * 1200, meters = features.length * 10729;
  return { type: "FeatureCollection", routingIdentity: "board-test", serviceDate: date, phase, features, stops,
    endpoints: [endpoint(first.id, firstHome), endpoint(second.id, secondHome)], skippedTechnicianDays: [],
    totals: costCents === null ? { seconds, meters, costCents: null, costUnavailableReason: "The current plan does not hold within its shifts" }
      : { seconds, meters, costCents, busiest: moved ? { technicianId: second.id, paidMinutes: 355, regularMinutes: 480 } : { technicianId: first.id, paidMinutes: 442, regularMinutes: 480 } } };
}

function proposal(fixture: Fixture, state: "OPEN" | "COMMITTED" = "OPEN") {
  return { proposalId: "board-proposal", serviceDate: DATE, createdAt: "2026-10-04T15:00:00Z", decision: "IMPROVED", reason: "Lower modeled cost", costCents: 150000,
    costLowerBoundCents: 147650, state, committedAt: state === "COMMITTED" ? "2026-10-04T15:05:00Z" : null, refusal: null, deniedAt: null,
    routes: [{ technicianId: fixture.first.id, serviceDate: DATE, stops: [{ appointmentId: fixture.north, sequence: 0, plannedStart: at(15, 15), plannedEnd: at(16) }], paidMinutes: 230, regularMinutes: 480 },
      { technicianId: fixture.second.id, serviceDate: DATE, stops: [{ appointmentId: fixture.south, sequence: 0, plannedStart: at(17, 5), plannedEnd: at(17, 50) }], paidMinutes: 355, regularMinutes: 480 }],
    unresolvedAppointmentIds: [], skippedTechnicianDays: [],
    changes: [{ appointmentId: fixture.south, fromTechnicianId: fixture.first.id, toTechnicianId: fixture.second.id, fromSequence: 1, toSequence: 0, fromStart: at(17, 15), toStart: at(17, 5) }],
    overnightRunId: null };
}

const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

async function mockApis(page: Page, fixture: Fixture, options: { currentCost?: number | null; proposalGeometryStatus?: number; commitStatus?: number } = {}) {
  const calls = { current: 0, commit: 0 };
  await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
  await page.route("**/api/dispatch/geometry?**", route => { calls.current++; return route.fulfill(json(geometry(fixture, "current", options.currentCost === undefined ? 184600 : options.currentCost))); });
  await page.route(url => url.pathname === "/api/dispatch/proposals", route =>
    route.fulfill(json(route.request().method() === "GET" ? { proposals: [] } : proposal(fixture))));
  await page.route("**/api/dispatch/proposals/board-proposal/geometry", route => route.fulfill(options.proposalGeometryStatus === 409
    ? json({ error: "The schedule changed since this proposal was made. Preview the day again." }, 409) : json(geometry(fixture, "proposal", 150000))));
  await page.route("**/api/dispatch/proposals/commit", route => { calls.commit++; return route.fulfill(options.commitStatus === 409
    ? json({ error: "The schedule changed since this proposal was made. Preview the day again." }, 409) : json(proposal(fixture, "COMMITTED"))); });
  return calls;
}

test("the board optimizes, compares and commits a metro day on the map", async ({ page }) => {
  const fixture = await seed();
  try {
    // The second technician has a profile photo, which their home and their changes show in place of their initials.
    await page.goto("about:blank");
    await prisma.technicianPhoto.create({ data: { technicianId: fixture.second.id, contentType: "image/jpeg", bytes: new Uint8Array(await halvesJpeg(page)) } });
    const calls = await mockApis(page, fixture);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
    await expect(page.getByRole("heading", { name: "Ready to Optimize" })).toBeVisible();
    await expect(page.getByText("$1,846", { exact: true })).toBeVisible();
    await expect(page.getByText("1h 00m", { exact: true })).toBeVisible();
    await expect(page.getByText("20 mi", { exact: true })).toBeVisible();
    // The map is not titled on screen, by a "Current Plan" pill or a visit count; its heading names it for screen readers.
    const mapSection = page.locator('section[aria-labelledby="map-heading"]');
    const mapHeading = mapSection.getByRole("heading", { name: "Current Plan", exact: true });
    await expect(mapHeading).toBeAttached();
    expect((await mapHeading.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
    await expect(mapSection.getByText(/\d+ visits? on \d+ routes?/)).toHaveCount(0);
    // The legend sits on the map folded to a pill; opened, it lists what the map draws, and focus moves into it.
    const legendPill = page.getByRole("button", { name: "Legend", exact: true });
    await expect(legendPill).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("region", { name: "Map legend" })).toHaveCount(0);
    await legendPill.click();
    const legend = page.getByRole("region", { name: "Map legend" });
    await expect(legend.getByRole("list", { name: "Routes" })).toHaveText("Technician's Route");
    await expect(legend.getByRole("list", { name: "Places" })).toHaveText(/Home\s*Depot/);
    await expect(legend.getByRole("button", { name: "Collapse legend" })).toBeFocused();
    await expect(legend).toContainText("Click a pin or home for details");
    await legend.getByRole("button", { name: "Collapse legend" }).click();
    await expect(legendPill).toBeFocused();
    await expect(legend).toHaveCount(0);
    // A click anywhere on the open legend closes it too.
    await legendPill.click();
    await legend.getByText("Places").click();
    await expect(legend).toHaveCount(0);
    await expect(legendPill).toBeVisible();
    const markers = page.locator("[data-stop-marker]");
    await expect(markers).toHaveCount(2);
    await expect(markers.first()).toHaveCSS("border-top-color", "rgb(220, 38, 38)");
    await expect(page.getByRole("img", { name: "Depot" })).toHaveCount(1);
    // The tile credit starts closed as an "i"; it opens on a click, and a click on the open credit closes it again.
    const creditButton = page.getByRole("button", { name: "Map credits" });
    const credit = page.getByText("© OpenMapTiles © OpenStreetMap contributors");
    await expect(creditButton).toHaveAttribute("aria-expanded", "false");
    await expect(credit).toHaveCSS("opacity", "0");
    await creditButton.click();
    await expect(creditButton).toHaveAttribute("aria-expanded", "true");
    await expect(credit).toHaveCSS("opacity", "1");
    await expect(creditButton).toHaveCSS("box-shadow", "none");
    await credit.click();
    await expect(creditButton).toHaveAttribute("aria-expanded", "false");
    await expect(credit).toHaveCSS("opacity", "0");
    await expect(page.getByRole("button", { name: "Board First Tech's home" })).toHaveCount(1);
    // The second technician has no visit but works the day, so their route's anchor shows too.
    await expect(page.getByRole("button", { name: "Board Second Tech's home" })).toHaveCount(1);
    // Each home is its technician's initials in their color, and opens their name when clicked or chosen from the keyboard.
    const firstHome = page.getByRole("button", { name: "Board First Tech's home" }), secondHome = page.getByRole("button", { name: "Board Second Tech's home" });
    await expect(firstHome).toHaveText("BT");
    await expect(firstHome).toHaveAttribute("data-home-marker", "BT");
    await expect(firstHome).toHaveCSS("background-color", "rgb(220, 38, 38)");
    await expect(secondHome).toHaveCSS("background-color", "rgb(5, 150, 105)");
    await expect(firstHome).not.toHaveAttribute("data-home-photo");
    // A home with a photo shows it, ringed in the technician's color, and keeps the initials only as its text.
    await expect(secondHome).toHaveAttribute("data-home-photo", "");
    await expect(secondHome).toHaveCSS("background-image", new RegExp(`/api/technicians/${fixture.second.id}/photo\\?v=\\d+`));
    await expect(secondHome).toHaveCSS("color", "rgba(0, 0, 0, 0)");
    // The name shows in a pill with no close button: a second click, or Enter again, closes it.
    const homePopup = page.locator(".maplibregl-popup");
    await firstHome.click();
    await expect(homePopup).toHaveCount(1);
    const pill = homePopup.locator(".maplibregl-popup-content");
    await expect(pill).toHaveText("Board First Tech");
    await expect(pill).toHaveCSS("border-top-left-radius", "999px");
    await expect(homePopup.getByRole("button")).toHaveCount(0);
    await firstHome.click();
    await expect(homePopup).toHaveCount(0);
    await secondHome.focus();
    await page.keyboard.press("Enter");
    await expect(pill).toHaveText("Board Second Tech");
    await expect(secondHome).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(homePopup).toHaveCount(0);

    await page.getByRole("button", { name: "Optimize Routes" }).click();
    await expect(page.getByRole("heading", { name: "Optimized Plan Ready to Review" })).toBeVisible();
    await expect(page.getByText("$1,500", { exact: true })).toBeVisible();
    await expect(page.getByText("−$346", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Compare" })).toHaveAttribute("aria-pressed", "true");
    // The header has no line under its title, so the panel and map take the height: the date stepper names the day.
    await expect(page.getByText("Board browser metro")).toHaveCount(0);
    await expect(page.getByText(longDate(DATE))).toHaveCount(0);
    await expect(page.getByText("America/Chicago")).toHaveCount(0);
    // A plan waiting for a decision has no caption.
    await expect(page.getByText(/Proposal made|Lower modeled cost/)).toHaveCount(0);
    // Beside the plan switch the map shows no title pill; its heading still names the map for screen readers.
    await expect(page.getByRole("heading", { name: "Current vs. Optimized" })).toBeAttached();
    await expect(page.getByText("Gray dashed lines are current routes")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Board Second Tech's home" })).toHaveCount(1);
    // Comparing, the legend adds the dashed current route and the changed stop.
    await page.getByRole("button", { name: "Legend", exact: true }).click();
    await expect(page.getByRole("region", { name: "Map legend" }).getByRole("list", { name: "Routes" })).toHaveText(/Technician's Route\s*Current Route\s*Changed Stop/);
    await page.getByRole("button", { name: "Collapse legend" }).click();
    // The changes sit beside the map, by technician: the visit moves into the second route and out of the first.
    const panel = page.getByRole("complementary", { name: "What Changed" });
    await expect(panel.getByRole("heading", { name: "What Changed", exact: true })).toBeVisible();
    await expect(panel).not.toContainText("Select a visit");
    await expect(page.getByRole("heading", { level: 1, name: "Optimize Routes", exact: true })).toBeVisible();
    const gaining = panel.getByRole("region", { name: "Board Second Tech's changes" });
    const losing = panel.getByRole("region", { name: "Board First Tech's changes" });
    await expect(gaining.getByRole("button", { name: "Highlight Board Second Tech's route" }).locator("[data-avatar-photo] img")).toBeVisible();
    await expect(losing.getByRole("button", { name: "Highlight Board First Tech's route" })).toHaveText("BT");
    // Each technician's band names them and counts their changes, and folds their list away.
    const toggle = gaining.getByRole("button", { name: /Board Second Tech/, expanded: true });
    await expect(toggle).toContainText("1 change");
    // A visit is headed by how the route sees it, then shown as its place before and after; the customer is its name.
    await expect(gaining.getByRole("heading", { name: "Moved In", level: 4 })).toBeVisible();
    await expect(losing.getByRole("heading", { name: "Moved Out", level: 4 })).toBeVisible();
    const movedIn = gaining.getByRole("button", { name: "Board South, moved in from Board First Tech: stop 2 at 12:15 PM, now stop 1 at 12:05 PM" });
    // Both technicians are drawn as their initials in their color: the first's before the arrow, the second's after.
    await expect(movedIn).toHaveText(/^BT\s*Stop 2 · 12:15 PM\s*BT\s*Stop 1\s*·\s*12:05 PM$/);
    await expect(movedIn).not.toContainText("Softener service");
    await expect(losing.getByRole("button", { name: "Board South, moved out to Board Second Tech: stop 2 at 12:15 PM, now stop 1 at 12:05 PM" })).toBeVisible();
    // Only what changes is dark: here the technician's stop and the start both change.
    await expect(movedIn.locator("[data-changed=true]")).toHaveCount(2);
    await toggle.click();
    await expect(gaining.getByRole("button", { name: /Board Second Tech/, expanded: false })).toContainText("1 change");
    await expect(movedIn).toHaveCount(0);
    await gaining.getByRole("button", { name: /Board Second Tech/, expanded: false }).click();
    await expect(movedIn).toBeVisible();
    await expect(page.getByRole("button", { name: /Board South.*\(changed\)/ })).toHaveCSS("box-shadow", /rgb\(12, 89, 179\)/);

    const highlight = gaining.getByRole("button", { name: "Highlight Board Second Tech's route" });
    await highlight.click();
    await expect(highlight).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: /Board North/ })).toHaveAttribute("data-dimmed", "");
    // A home fades with its technician's route.
    await expect(page.getByRole("button", { name: "Board First Tech's home" })).toHaveAttribute("data-dimmed", "");
    await expect(page.getByRole("button", { name: "Board Second Tech's home" })).not.toHaveAttribute("data-dimmed");
    await highlight.click();
    await expect(page.getByRole("button", { name: /Board North/ })).not.toHaveAttribute("data-dimmed");
    await expect(page.getByRole("button", { name: "Board First Tech's home" })).not.toHaveAttribute("data-dimmed");

    // Selecting a visit in the panel shows its place in the plan, as selecting its pin does.
    await gaining.getByRole("button", { name: /Board South/ }).click();
    await expect(page.getByRole("complementary", { name: "Board South" })).toContainText("Stop 1 of 1 · Board Second Tech");
    // The visit has its own card beside the map's, not a strip inside it.
    const mapCard = page.getByRole("region", { name: "Current vs. Optimized", exact: true });
    await expect(mapCard).toHaveCount(1);
    await expect(mapCard.getByRole("complementary", { name: "Board South" })).toHaveCount(0);
    await page.getByRole("complementary", { name: "Board South" }).getByRole("button", { name: /Close/ }).click();

    await page.getByRole("button", { name: "Optimized", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Optimized Plan", exact: true })).toBeVisible();
    await page.locator("[data-stop-marker]").and(page.getByRole("button", { name: /Board South/ })).click();
    const detail = page.getByRole("complementary", { name: "Board South" });
    await expect(detail.getByRole("heading", { name: "Board South" })).toBeVisible();
    await expect(detail).toContainText("Stop 1 of 1 · Board Second Tech · Optimized Plan");
    await expect(detail).toContainText("Rooftop Match");
    await expect(detail).toContainText("Scheduled");
    // The kind of work, as its card on the Schedule is colored; this fixture's code is in no category.
    await expect(detail.locator("[data-category-tag]")).toHaveText("Uncategorized");
    await detail.getByRole("button", { name: "Close stop details" }).click();
    await expect(detail).toHaveCount(0);

    page.once("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "Commit Optimized Plan" }).click();
    await expect(page.getByRole("heading", { name: "The optimized plan is live" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Commit Optimized Plan" })).toHaveCount(0);
    expect(calls.commit).toBe(1);
    await expect.poll(() => calls.current).toBe(2);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("heading", { name: "Ready to Optimize" })).toBeVisible();
  } finally { await fixture.cleanup(); }
});

test("a commit the portal refuses is a notification, and the plan cannot be committed again", async ({ page }) => {
  const fixture = await seed();
  try {
    const calls = await mockApis(page, fixture, { commitStatus: 409 });
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
    await page.getByRole("button", { name: "Optimize Routes" }).click();
    const changes = page.getByRole("complementary", { name: "What Changed" });
    await expect(changes).toBeVisible();
    // Nothing warns ahead of time: the panel names no refusal until one happens.
    await expect(changes).not.toContainText("refused");
    page.once("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "Commit Optimized Plan" }).click();
    await expect.poll(() => calls.commit).toBe(1);
    await expect(page.locator("[data-save-toast=error]").getByRole("alert"))
      .toHaveText("Plan not committed. The schedule changed since this proposal was made. Preview the day again.");
    await expect(page.getByRole("button", { name: "Commit Optimized Plan" })).toBeDisabled();
    await expect(page.getByRole("heading", { name: "Optimized Plan Ready to Review" })).toBeVisible();
    // Discarding the plan takes its notification with it.
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(page.locator("[data-save-toast]")).toHaveCount(0);
  } finally { await fixture.cleanup(); }
});

test("a day that changed after the proposal cannot be committed, and an unpriced day is never shown as free", async ({ page }) => {
  const fixture = await seed();
  try {
    await mockApis(page, fixture, { currentCost: null, proposalGeometryStatus: 409 });
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
    const costTile = page.getByRole("group", { name: "Estimated Cost" });
    await expect(costTile).toContainText("Unavailable");
    await expect(costTile).not.toContainText("$0");
    await page.getByRole("button", { name: "Optimize Routes" }).click();
    // The refusal is a notification in the corner, not a line in the panel; the button stays disabled with the reason.
    const notice = page.locator("[data-save-toast=error]");
    await expect(notice.getByRole("alert")).toHaveText("This plan can no longer be applied. The schedule changed since this proposal was made. Preview the day again.");
    await expect(page.getByRole("region", { name: "Optimized Plan Ready to Review" }).getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Commit Optimized Plan" })).toBeDisabled();
    await notice.getByRole("button", { name: "Close" }).click();
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Commit Optimized Plan" })).toBeDisabled();
    await expect(page.getByRole("group", { name: "Plan shown on map" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Savings Left" }), "What was proven was about the day before it changed").toHaveCount(0);
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("heading", { name: "Ready to Optimize" })).toBeVisible();
  } finally { await fixture.cleanup(); }
});

test("the figures say how busy the busiest technician is, and what another plan could still save", async ({ page }) => {
  const fixture = await seed();
  try {
    await mockApis(page, fixture);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
    const busiest = page.getByRole("group", { name: "Busiest Technician" }), left = page.getByRole("group", { name: "Savings Left" });
    await expect(busiest).toContainText("92%");
    await expect(busiest.getByTitle("Board First Tech works 7h 22m of 8h 00m.")).toBeVisible();
    await expect(left).toHaveCount(0);

    await page.getByRole("button", { name: "Optimize Routes" }).click();
    await expect(page.getByRole("heading", { name: "Optimized Plan Ready to Review" })).toBeVisible();
    // The busiest of the new plan is another technician. The old share is struck through.
    await expect(busiest.locator("[class*=metricBefore]")).toHaveText("Current plan 92%");
    await expect(busiest.getByTitle("Board Second Tech works 5h 55m of 8h 00m.")).toContainText("74%");
    await expect(busiest.locator("[class*=deltaGood]")).toHaveText("−18 pts");
    // $1,500.00 and at least $1,476.50: rounded so that it never promises too little or proves too much.
    await expect(left).toContainText("Up to $24");
    await expect(left.getByTitle("No plan that keeps to the rules can cost less than $1,476. Sharing the work evenly can be part of the difference.")).toBeVisible();

    // Discarding the plan leaves the current one, about which nothing was proven.
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("heading", { name: "Ready to Optimize" })).toBeVisible();
    await expect(left).toHaveCount(0);
    await expect(busiest).toContainText("92%");

    // A cheaper plan that shares the work less evenly was found and not taken: the day costs more than it has to.
    await page.route(url => url.pathname === "/api/dispatch/proposals", route => route.fulfill(json(route.request().method() === "GET" ? { proposals: [] }
      : { ...proposal(fixture), decision: "REJECTED_BY_POLICY", state: "NOT_COMMITTABLE", reason: "FAIRNESS_REGRESSION_WITHIN_ALLOWANCE: the cheaper plan found spreads work less evenly",
        costCents: 184600, costLowerBoundCents: 184550, changes: [] })));
    await page.getByRole("button", { name: "Optimize Routes" }).click();
    await expect(page.getByRole("heading", { name: "The optimized plan was not accepted" })).toBeVisible();
    await expect(left).toContainText("Under $1");
  } finally { await fixture.cleanup(); }
});

test("a scheduler that does not say how busy anyone is, or what the lowest cost is, leaves no figure for either", async ({ page }) => {
  const fixture = await seed();
  try {
    await mockApis(page, fixture);
    const silent = (phase: "current" | "proposal", costCents: number) => { const drawn = geometry(fixture, phase, costCents);
      return { ...drawn, totals: { seconds: drawn.totals.seconds, meters: drawn.totals.meters, costCents } }; };
    const said = proposal(fixture);
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill(json(silent("current", 184600))));
    await page.route("**/api/dispatch/proposals/board-proposal/geometry", route => route.fulfill(json(silent("proposal", 150000))));
    await page.route(url => url.pathname === "/api/dispatch/proposals", route => route.fulfill(json(route.request().method() === "GET" ? { proposals: [] }
      : { ...said, costLowerBoundCents: null, routes: said.routes.map(({ technicianId, serviceDate, stops }) => ({ technicianId, serviceDate, stops })) })));
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
    const figures = page.getByRole("group", { name: /^(Estimated Cost|Savings Left|Drive Time|Distance|Busiest Technician)$/ });
    await expect(page.getByText("$1,846", { exact: true })).toBeVisible();
    await expect(figures).toHaveCount(3);
    await page.getByRole("button", { name: "Optimize Routes" }).click();
    await expect(page.getByRole("heading", { name: "Optimized Plan Ready to Review" })).toBeVisible();
    await expect(figures).toHaveCount(3);
  } finally { await fixture.cleanup(); }
});

test("a running optimization can be cancelled and the board returns to ready", async ({ page }) => {
  const fixture = await seed();
  try {
    await mockApis(page, fixture);
    let optimizeRequestId: string | null = null;
    let cancelledId: string | null = null;
    let release: () => void = () => { };
    const cancelled = new Promise<void>(resolve => { release = resolve; });
    // The optimize call stays open until the board cancels it, then answers as the portal does for a cancelled scheduler call.
    await page.route(url => url.pathname === "/api/dispatch/proposals", async route => {
      if (route.request().method() === "GET") return route.fulfill(json({ proposals: [] }));
      optimizeRequestId = previewRequest.parse(route.request().postDataJSON()).requestId;
      await cancelled;
      return route.fulfill(json({ error: "Optimization cancelled. Nothing was changed." }, 409));
    });
    await page.route("**/api/dispatch/proposals/cancel", route => {
      cancelledId = cancelRequestBody.parse(route.request().postDataJSON()).requestId;
      release();
      return route.fulfill(json({ outcome: "CANCELLING" }));
    });
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
    await page.getByRole("button", { name: "Optimize Routes" }).click();
    await expect(page.getByRole("heading", { name: "Optimizing Routes" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Ready to Optimize" })).toBeVisible();
    await expect(page.getByText("Optimization cancelled. Nothing was changed.")).toBeVisible();
    expect(optimizeRequestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(cancelledId).toBe(optimizeRequestId);
  } finally { await fixture.cleanup(); }
});

/** The board's mocks, with the proposal list holding the plan once one has been made, as the portal keeps it. */
async function mockKeptPlan(page: Page, fixture: Fixture) {
  const kept = { made: false };
  await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
  await page.route("**/api/dispatch/geometry?**", route => route.fulfill(json(geometry(fixture, "current", 184600))));
  await page.route(url => url.pathname === "/api/dispatch/proposals", route => {
    if (route.request().method() !== "GET") { kept.made = true; return route.fulfill(json(proposal(fixture))); }
    const day = new URL(route.request().url()).searchParams.get("date");
    return route.fulfill(json({ proposals: kept.made && day === DATE ? [proposal(fixture)] : [] }));
  });
  await page.route("**/api/dispatch/proposals/board-proposal/geometry", route => route.fulfill(json(geometry(fixture, "proposal", 150000))));
}

test("the board reopens on the day, the optimized plan and the map view left, until the plan is discarded", async ({ page }) => {
  const fixture = await seed();
  try {
    await mockKeptPlan(page, fixture);
    const sections = page.getByRole("navigation", { name: "Sections" });
    const leaveAndReturn = async () => {
      await sections.getByRole("link", { name: "Technicians" }).click();
      await expect(page).toHaveURL(/\/technicians$/);
      await sections.getByRole("link", { name: "Work Orders" }).click();
      await page.getByRole("navigation", { name: "Pages", exact: true }).getByRole("link", { name: "Optimize", exact: true }).click();
      await expect(page).toHaveURL(/\/work-orders\/optimize$/);
    };
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
    await page.getByRole("button", { name: "Next day" }).click();
    await expect(page.getByLabel("Dispatch date")).toHaveValue("2026-10-06");
    await leaveAndReturn();
    await expect(page.getByLabel("Dispatch date")).toHaveValue("2026-10-06");
    await expect(page.getByRole("heading", { name: "Ready to Optimize" })).toBeVisible();

    await page.getByRole("button", { name: "Previous day" }).click();
    await expect(page.getByLabel("Dispatch date")).toHaveValue(DATE);
    await page.getByRole("button", { name: "Optimize Routes" }).click();
    await expect(page.getByRole("heading", { name: "Optimized Plan Ready to Review" })).toBeVisible();
    await page.getByRole("button", { name: "Optimized", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Optimized Plan", exact: true })).toBeVisible();

    await leaveAndReturn();
    await expect(page.getByLabel("Dispatch date")).toHaveValue(DATE);
    await expect(page.getByRole("heading", { name: "Optimized Plan Ready to Review" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Optimized", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("heading", { name: "Optimized Plan", exact: true })).toBeVisible();

    // Discarded, it stays gone, though the portal still keeps it as open.
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("heading", { name: "Ready to Optimize" })).toBeVisible();
    await leaveAndReturn();
    await expect(page.getByLabel("Dispatch date")).toHaveValue(DATE);
    await expect(page.getByRole("heading", { name: "Ready to Optimize" })).toBeVisible();
  } finally { await fixture.cleanup(); }
});

test("the board fits the window and never scrolls the page, with and without the list of changes", async ({ page }) => {
  const fixture = await seed();
  try {
    await mockApis(page, fixture);
    const overflow = () => page.evaluate(() => {
      const root = document.scrollingElement;
      if (root === null) throw new Error("Expected a scrolling element");
      return { down: root.scrollHeight - window.innerHeight, across: root.scrollWidth - window.innerWidth };
    });
    for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
      await expect(page.locator("[data-stop-marker]")).toHaveCount(2);
      expect(await overflow(), `ready at ${width}x${height}`).toEqual({ down: 0, across: 0 });
      await page.getByRole("button", { name: "Optimize Routes" }).click();
      await expect(page.getByRole("heading", { name: "What Changed" })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`dispatch-${width}x${height}.png`) });
      expect(await overflow(), `with changes at ${width}x${height}`).toEqual({ down: 0, across: 0 });
      const map = await page.locator('section[aria-labelledby="map-heading"]').boundingBox();
      expect(map !== null && map.height >= 280).toBe(true);
      // Where the window has room, the map and the changes both fit without the workspace scrolling either.
      if (height >= 900) expect(await page.locator("[data-dispatch-workspace]").evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
    }
  } finally { await fixture.cleanup(); }
});

/** A drawn day with no visits: each working technician's start and end as their depot policy sets them, and no stops. */
function emptyDay(fixture: Fixture, date: string, second: { departure: "HOME" | "DEPOT"; returnTo: "HOME" | "DEPOT" }) {
  const depot = { lat: 41.25, lng: -95.93 }, firstHome = { lat: 41.3, lng: -95.95 }, secondHome = { lat: 41.2, lng: -95.95 };
  const place = (anchor: "HOME" | "DEPOT", home: { lat: number; lng: number }) => anchor === "HOME" ? home : depot;
  const endpoint = (technicianId: string, departure: "HOME" | "DEPOT", returnTo: "HOME" | "DEPOT", home: { lat: number; lng: number }) => ({ technicianId, departure, returnTo,
    departureLat: place(departure, home).lat, departureLng: place(departure, home).lng, returnLat: place(returnTo, home).lat, returnLng: place(returnTo, home).lng });
  return { type: "FeatureCollection", routingIdentity: "board-test", serviceDate: date, phase: "current", features: [], stops: [],
    endpoints: [endpoint(fixture.first.id, "DEPOT", "HOME", firstHome), endpoint(fixture.second.id, second.departure, second.returnTo, secondHome)],
    skippedTechnicianDays: [], totals: { seconds: 0, meters: 0, costCents: 0 } };
}

test("a day with no visits still shows each working technician's home or depot, as the depot policy sets them", async ({ page }) => {
  const fixture = await seed();
  try {
    const empty = "2026-10-06";
    let second: { departure: "HOME" | "DEPOT"; returnTo: "HOME" | "DEPOT" } = { departure: "HOME", returnTo: "HOME" };
    await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill(json(emptyDay(fixture, empty, second))));
    await page.route(url => url.pathname === "/api/dispatch/proposals", route => route.fulfill(json({ proposals: [] })));
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${empty}`);
    await expect(page.getByText("No visits are booked on this day.")).toBeVisible();
    await expect(page.locator("[data-stop-marker]")).toHaveCount(0);
    await expect(page.getByRole("img", { name: "Depot" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Board First Tech's home" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Board Second Tech's home" })).toHaveCount(1);
    await page.getByRole("button", { name: "Legend", exact: true }).click();
    await expect(page.getByRole("region", { name: "Map legend" }).getByRole("list", { name: "Places" })).toHaveText(/Home\s*Depot/);

    // With routes that leave from and return to the depot, the second technician's home is not a route anchor.
    second = { departure: "DEPOT", returnTo: "DEPOT" };
    await page.reload();
    await expect(page.getByRole("img", { name: "Depot" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Board First Tech's home" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Board Second Tech's home" })).toHaveCount(0);
    // The browser remembers the legend was left open, and then that it was folded again.
    const legend = page.getByRole("region", { name: "Map legend" });
    await expect(legend).toBeVisible();
    await legend.getByRole("button", { name: "Collapse legend" }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "Board First Tech's home" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Legend", exact: true })).toHaveAttribute("aria-expanded", "false");
    await expect(legend).toHaveCount(0);
  } finally { await fixture.cleanup(); }
});

test("a route anchor for a technician the board does not know is named, not drawn as a home with an invented name or color", async ({ page }) => {
  const fixture = await seed();
  try {
    const empty = "2026-10-06";
    const day = emptyDay(fixture, empty, { departure: "HOME", returnTo: "HOME" });
    const ghost = { ...day.endpoints[0], technicianId: "ghost-technician" };
    await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill(json({ ...day, endpoints: [...day.endpoints, ghost] })));
    await page.route(url => url.pathname === "/api/dispatch/proposals", route => route.fulfill(json({ proposals: [] })));
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${empty}`);
    await expect(page.getByRole("status").filter({ hasText: "Unknown route technician ghost-technician." })).toBeVisible();
    await expect(page.locator("[data-home-marker]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Technician's home" })).toHaveCount(0);
  } finally { await fixture.cleanup(); }
});

test("the board's map opens framed as the fit button frames the day, and again after the dispatcher zoomed it and came back", async ({ page }) => {
  const fixture = await seed();
  try {
    const empty = "2026-10-06";
    await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill(json(emptyDay(fixture, empty, { departure: "HOME", returnTo: "HOME" }))));
    await page.route(url => url.pathname === "/api/dispatch/proposals", route => route.fulfill(json({ proposals: [] })));
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${empty}`);
    await expect(page.getByRole("img", { name: "Depot" })).toHaveCount(1);
    const camera = page.locator("[data-map-zoom]");
    const settled = async () => { const at = await camera.getAttribute("data-map-zoom"); await page.waitForTimeout(300); return at !== null && at === await camera.getAttribute("data-map-zoom") ? Number(at) : null; };
    const near = (target: number) => async () => { const at = await settled(); return at === null ? Infinity : Math.abs(at - target); };
    await expect.poll(settled).not.toBeNull();
    const opened = await settled();
    if (opened === null) throw new Error("The map does not say its zoom");
    // The fit button has nothing to change: the map already opened where it would put it.
    await page.getByRole("button", { name: "Fit map to the day" }).click();
    await expect.poll(near(opened)).toBeLessThan(0.01);

    // Scrolling the wheel over the map zooms it out, and it stays there while the dispatcher is on the board.
    const box = await page.locator("canvas.maplibregl-canvas").boundingBox();
    if (box === null) throw new Error("The map canvas is not on screen");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 600);
    await expect.poll(async () => (await settled()) ?? Infinity).toBeLessThan(opened - 0.5);

    // Coming back, the map opens on the day again rather than where it was left.
    await page.goto("/work-orders");
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${empty}`);
    await expect(page.getByRole("img", { name: "Depot" })).toHaveCount(1);
    await expect.poll(near(opened)).toBeLessThan(0.01);
  } finally { await fixture.cleanup(); }
});

test("the map's own zoom buttons zoom it, and fit to the day brings back the day", async ({ page }) => {
  const fixture = await seed();
  try {
    const empty = "2026-10-06";
    await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
    await page.route("**/api/dispatch/geometry?**", route => route.fulfill(json(emptyDay(fixture, empty, { departure: "HOME", returnTo: "HOME" }))));
    await page.route(url => url.pathname === "/api/dispatch/proposals", route => route.fulfill(json({ proposals: [] })));
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${empty}`);
    await expect(page.getByRole("img", { name: "Depot" })).toHaveCount(1);
    // MapLibre's own buttons and compass are gone; the map's buttons stack above the credit's "i".
    await expect(page.locator(".maplibregl-ctrl-zoom-in, .maplibregl-ctrl-compass")).toHaveCount(0);
    const zoomIn = page.getByRole("group", { name: "Zoom" }).getByRole("button", { name: "Zoom in" });
    const fit = page.getByRole("button", { name: "Fit map to the day" });
    await expect(fit).toHaveAttribute("aria-disabled", "false");
    const [fitBox, creditBox] = await Promise.all([fit.boundingBox(), page.getByRole("button", { name: "Map credits" }).boundingBox()]);
    if (fitBox === null || creditBox === null) throw new Error("The map's buttons are not on screen");
    expect(fitBox.y + fitBox.height).toBeLessThan(creditBox.y);
    expect(Math.abs((fitBox.x + fitBox.width / 2) - (creditBox.x + creditBox.width / 2))).toBeLessThan(1);

    const camera = page.locator("[data-map-zoom]");
    const settled = async () => { const at = await camera.getAttribute("data-map-zoom"); await page.waitForTimeout(300); return at === await camera.getAttribute("data-map-zoom") ? at : null; };
    const fitted = Number(await camera.getAttribute("data-map-zoom"));
    await zoomIn.click();
    await zoomIn.click();
    await expect.poll(async () => Number(await settled())).toBeGreaterThan(fitted + 1.5);
    // Tabbing reaches the next button, whose keyboard ring is drawn inside the round button.
    const zoomOut = page.getByRole("group", { name: "Zoom" }).getByRole("button", { name: "Zoom out" });
    await zoomIn.focus();
    await page.keyboard.press("Tab");
    await expect(zoomOut).toBeFocused();
    await expect(zoomOut).toHaveCSS("box-shadow", "rgb(24, 25, 25) 0px 0px 0px 2px inset");

    await fit.click();
    await expect.poll(async () => { const at = await settled(); return at === null ? Infinity : Math.abs(Number(at) - fitted); }).toBeLessThan(0.01);
  } finally { await fixture.cleanup(); }
});

test("the changes sit in the panel, and a technician's avatar brings their route forward on the map", async ({ page }) => {
  const fixture = await seed();
  try {
    await mockKeptPlan(page, fixture);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${DATE}`);
    await page.getByRole("button", { name: "Optimize Routes" }).click();
    const panel = page.getByRole("region", { name: "Optimized Plan Ready to Review" }).getByRole("complementary", { name: "What Changed" });
    await expect(panel).toBeVisible();
    const avatar = panel.getByRole("button", { name: "Highlight Board Second Tech's route" });
    await avatar.click();
    await expect(avatar).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: /Board North/ })).toHaveAttribute("data-dimmed", "");

    // The board reopens the plan left on it, with its changes in the panel.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Optimized Plan Ready to Review" })).toBeVisible();
    await expect(panel.getByRole("region", { name: "Board Second Tech's changes" })).toBeVisible();
  } finally { await fixture.cleanup(); }
});

/**
 * An overnight run over the fixture's metro, as the worker stores it: tomorrow's plan moves the south visit to the
 * second technician; the next day has no better plan; the third waits too; the fourth was skipped; and the fifth's plan
 * is out of date, as the first technician's day changed after it was made.
 */
async function seedOvernight(fixture: Fixture) {
  const day = (offset: number) => addCalendarDays(fixture.date, offset);
  const dates = { waiting: fixture.date, none: day(1), later: day(2), skipped: day(7), stale: day(8) };
  const { first, second } = fixture;
  const plan = async (date: string, decision: "IMPROVED" | "NO_IMPROVEMENT") => {
    const id = `board-night-${date}-${randomUUID().slice(0, 8)}`, moved = decision === "IMPROVED";
    const baseline = [{ appointmentId: fixture.north, technicianId: first.id, sequence: 0, plannedStart: at(15, 15, date) },
      { appointmentId: fixture.south, technicianId: first.id, sequence: 1, plannedStart: at(17, 15, date) }];
    const stop = (appointmentId: string, sequence: number, hour: number, minute: number) =>
      ({ appointmentId, sequence, plannedStart: at(hour, minute, date), plannedEnd: new Date(Date.parse(at(hour, minute, date)) + 45 * 60_000).toISOString() });
    const routes = moved
      ? [{ technicianId: first.id, serviceDate: date, stops: [stop(fixture.north, 0, 15, 15)] }, { technicianId: second.id, serviceDate: date, stops: [stop(fixture.south, 0, 17, 5)] }]
      : [{ technicianId: first.id, serviceDate: date, stops: [stop(fixture.north, 0, 15, 15), stop(fixture.south, 1, 17, 15)] }];
    const proposal = { proposalId: id, inputRevision: "a".repeat(64), decision, reason: moved ? "Lower modeled cost" : "No lower-cost plan found",
      routes, unresolvedAppointmentIds: [], skippedTechnicianDays: [], costCents: 150000, overtimeMinutes: 0 };
    await prisma.portalApiDailyProposal.create({ data: { id, clientId: DEFAULT_CLIENT_ID, metroId: fixture.metroId, serviceDate: new Date(`${date}T00:00:00Z`),
      requestId: randomUUID(), kind: "DAILY", decision, proposal, technicianDays: [{ technicianId: first.id, serviceDate: date }, { technicianId: second.id, serviceDate: date }], baseline } });
    return id;
  };
  const ids = { waiting: await plan(dates.waiting, "IMPROVED"), none: await plan(dates.none, "NO_IMPROVEMENT"), later: await plan(dates.later, "IMPROVED"),
    stale: await plan(dates.stale, "IMPROVED") };
  // The first technician's day changes a minute after the plans were made.
  await prisma.technicianDayChange.upsert({ where: { technicianId_serviceDate: { technicianId: first.id, serviceDate: new Date(`${dates.stale}T00:00:00Z`) } },
    create: { technicianId: first.id, serviceDate: new Date(`${dates.stale}T00:00:00Z`), changedAt: new Date(Date.now() + 60_000) },
    update: { changedAt: new Date(Date.now() + 60_000) } });
  const runId = randomUUID();
  const stamp = (date: string) => new Date(`${date}T00:00:00Z`);
  await prisma.portalOvernightRun.create({ data: { id: runId, clientId: DEFAULT_CLIENT_ID, trigger: "MANUAL", status: "FINISHED", startedAt: new Date(), heartbeatAt: new Date(), finishedAt: new Date(),
    days: { create: [
      { metroId: fixture.metroId, serviceDate: stamp(dates.waiting), outcome: "PROPOSED", proposalId: ids.waiting },
      { metroId: fixture.metroId, serviceDate: stamp(dates.none), outcome: "PROPOSED", proposalId: ids.none },
      { metroId: fixture.metroId, serviceDate: stamp(dates.later), outcome: "PROPOSED", proposalId: ids.later },
      { metroId: fixture.metroId, serviceDate: stamp(dates.skipped), outcome: "SKIPPED", message: "The day is frozen after 6 a.m." },
      { metroId: fixture.metroId, serviceDate: stamp(dates.stale), outcome: "PROPOSED", proposalId: ids.stale },
    ] } } });
  return { dates, ids, runId, cleanup: async () => {
    await prisma.portalOvernightRun.delete({ where: { id: runId } });
    await prisma.portalApiDailyProposal.deleteMany({ where: { id: { in: Object.values(ids) } } });
  } };
}

/** Removes every overnight run and plan stored for the fixture's metro, which no other test uses. */
async function clearOvernight(fixture: Fixture) {
  await prisma.portalOvernightRun.deleteMany({ where: { days: { some: { metroId: fixture.metroId } } } });
  await prisma.portalApiDailyProposal.deleteMany({ where: { metroId: fixture.metroId } });
}

/** The board's scheduler calls for an overnight day: the drawn days, and commits that answer with the plan applied. */
async function mockOvernightApis(page: Page, fixture: Fixture, runId: string) {
  const committed: string[] = [];
  await page.route("http://localhost:8083/**", route => route.fulfill({ status: 404 }));
  await page.route("**/api/dispatch/geometry?**", route => route.fulfill(json(geometry(fixture, "current", 184600))));
  await page.route(/\/api\/dispatch\/proposals\/board-night-[^/]+\/geometry$/, route => route.fulfill(json(geometry(fixture, "proposal", 150000))));
  await page.route("**/api/dispatch/proposals/commit", route => {
    const { proposalId } = commitProposalRequest.parse(route.request().postDataJSON());
    committed.push(proposalId);
    return route.fulfill(json({ ...proposal(fixture, "COMMITTED"), proposalId, serviceDate: fixture.date, overnightRunId: runId }));
  });
  return committed;
}

test("the overnight plans are listed beside the panel, and a denied plan is decided for good and the next day is offered", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  try {
    await mockOvernightApis(page, fixture, night.runId);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${fixture.date}`);
    const days = page.getByRole("navigation", { name: "Overnight Plans" });
    const link = (date: string) => days.getByRole("link", { name: new RegExp(shortDate(date)) });
    // One line says when the last run completed, with no count line; Approve all names how many plans wait.
    await expect(days.getByRole("button", { name: "Approve all 2" })).toBeVisible();
    await expect(days.locator("p")).toHaveCount(1);
    await expect(days.locator("p")).toHaveText(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s[AP]M$/);
    // A week's heading is its label alone, with no count of its days.
    await expect(days.getByRole("heading", { level: 3 }).first()).not.toHaveText(/\d+$/);
    await expect(link(night.dates.waiting)).toHaveAttribute("aria-current", "date");
    await expect(link(night.dates.waiting)).toContainText("1 change to review");
    await expect(link(night.dates.none)).toContainText("No Better Plan");
    await expect(link(night.dates.later)).toContainText("1 change to review");
    await expect(link(night.dates.skipped)).toContainText("Skipped");
    await expect(link(night.dates.skipped)).toHaveAttribute("title", "The day is frozen after 6 a.m.");
    await expect(link(night.dates.stale)).toContainText("Out of Date");

    await expect(page.getByRole("heading", { name: "Overnight Plan Ready to Review" })).toBeVisible();
    await expect(page.getByText(`Day 1 of 2 to review. Next is ${shortDate(night.dates.later)}.`)).toBeVisible();
    await expect(page.getByRole("complementary", { name: "What Changed" })).not.toContainText("saves new versions");
    // What Changed scrolls with no bar beside its cards, and the column says when the last run completed on one line.
    await expect(page.locator("[data-changes-scroll]")).toHaveCSS("scrollbar-width", "none");
    const made = days.locator("p").first();
    await expect(made).toBeVisible();
    const lineHeight = await made.evaluate(element => parseFloat(getComputedStyle(element).lineHeight));
    expect((await made.boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(lineHeight + 1);
    // ...and inside the column, not running past its edge.
    const column = await days.boundingBox(), madeBox = await made.boundingBox();
    if (column === null || madeBox === null) throw new Error("Expected the overnight column on screen");
    expect(madeBox.x + madeBox.width).toBeLessThanOrEqual(column.x + column.width);

    await page.getByRole("button", { name: "Deny" }).click();
    await expect(page.getByRole("heading", { name: "Overnight Plan Denied" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve Plan" })).toHaveCount(0);
    await expect(link(night.dates.waiting)).toContainText("Denied");
    await expect(days.getByRole("button", { name: "Approve all 1" })).toBeVisible();
    const stored = await prisma.portalApiDailyProposal.findUniqueOrThrow({ where: { id: night.ids.waiting }, select: { deniedAt: true, receiptId: true } });
    expect(stored.deniedAt).not.toBeNull();
    expect(stored.receiptId).toBeNull();
    // A denied plan can never be committed.
    const refused = await page.request.post("/api/dispatch/proposals/commit", { data: { proposalId: night.ids.waiting } });
    expect(refused.status()).toBe(409);

    await page.getByRole("button", { name: `Review ${shortDate(night.dates.later)}` }).click();
    await expect(page).toHaveURL(new RegExp(`date=${night.dates.later}`));
    await expect(link(night.dates.later)).toHaveAttribute("aria-current", "date");
  } finally { await night.cleanup(); await fixture.cleanup(); }
});

test("the Optimize link counts the overnight plans that wait, the Work Orders icon carries the count from another section, and it goes once every plan is decided", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  try {
    await mockOvernightApis(page, fixture, night.runId);
    const open = (date: string) => page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${date}`);
    // Each link still answers by its own name: the count is its description.
    const optimize = page.getByRole("navigation", { name: "Pages", exact: true }).getByRole("link", { name: "Optimize", exact: true });
    const workOrders = page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Work Orders", exact: true });
    const marks = page.locator("[data-plans-to-review]");

    // Two plans wait; the out-of-date plan cannot be approved, so it is not counted.
    await open(fixture.date);
    await expect(optimize.locator("[data-plans-to-review]")).toHaveText("2");
    await expect(optimize).toHaveAccessibleDescription("2 overnight plans to review");
    await expect(optimize).toHaveAttribute("aria-current", "page");
    // The open section's menu shows the count, so its icon does not repeat it.
    await expect(marks).toHaveCount(1);

    await expect(page.getByRole("heading", { name: "Overnight Plan Ready to Review" })).toBeVisible();
    await page.getByRole("button", { name: "Deny" }).click();
    await expect(page.getByRole("heading", { name: "Overnight Plan Denied" })).toBeVisible();
    await expect(optimize.locator("[data-plans-to-review]")).toHaveText("1");
    await expect(optimize).toHaveAccessibleDescription("1 overnight plan to review");

    // From another section, the Work Orders icon carries the count.
    await page.goto("/technicians");
    await expect(page.locator("[data-portal-frame]")).toHaveAttribute("data-section", "technicians");
    await expect(workOrders.locator("[data-plans-to-review]")).toHaveText("1");
    await expect(workOrders).toHaveAccessibleDescription("1 overnight plan to review");
    await expect(marks).toHaveCount(1);

    // Once the last plan is decided, nothing is shown.
    await open(night.dates.later);
    await expect(page.getByRole("heading", { name: "Overnight Plan Ready to Review" })).toBeVisible();
    await page.getByRole("button", { name: "Deny" }).click();
    await expect(page.getByRole("heading", { name: "Overnight Plan Denied" })).toBeVisible();
    await expect(marks).toHaveCount(0);
    await expect(optimize).toHaveAccessibleDescription("");
  } finally { await night.cleanup(); await fixture.cleanup(); }
});

/** Changes made elsewhere reach an open page within this long only by the live stream: without it, a page checks every twenty seconds. */
const PUSHED = { timeout: 5_000 };
/** Marks the open document, so a test can tell the page updated in place rather than being loaded again. */
const markDocument = (page: Page) => page.evaluate(() => { Reflect.set(window, "liveTestMark", true); });
const documentKept = (page: Page) => page.evaluate(() => Reflect.get(window, "liveTestMark") === true);

test("the overnight plans and the Optimize link's count follow changes made elsewhere while the page is open, with no reload", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  try {
    await mockOvernightApis(page, fixture, night.runId);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${fixture.date}`);
    const days = page.getByRole("navigation", { name: "Overnight Plans" });
    const link = (date: string) => days.getByRole("link", { name: new RegExp(shortDate(date)) });
    const optimize = page.getByRole("navigation", { name: "Pages", exact: true }).getByRole("link", { name: "Optimize", exact: true });
    await expect(optimize.locator("[data-plans-to-review]")).toHaveText("2");
    // The first test of a run may wait for the development server to build the board's routes.
    await expect(page.getByRole("heading", { name: "Overnight Plan Ready to Review" })).toBeVisible({ timeout: 20_000 });
    await markDocument(page);

    // Another dispatcher denies the later day's plan, and the run adds a day.
    const added = addCalendarDays(fixture.date, 4);
    await prisma.portalApiDailyProposal.update({ where: { id: night.ids.later }, data: { deniedAt: new Date() } });
    await prisma.portalOvernightDay.create({ data: { runId: night.runId, metroId: fixture.metroId, serviceDate: new Date(`${added}T00:00:00Z`), outcome: "SKIPPED",
      message: "Added while the page was open." } });
    await expect(optimize.locator("[data-plans-to-review]")).toHaveText("1", PUSHED);
    await expect(link(night.dates.later)).toContainText("Denied", PUSHED);
    await expect(link(added)).toContainText("Skipped", PUSHED);
    // The plan on the board stays open for review.
    await expect(page.getByRole("heading", { name: "Overnight Plan Ready to Review" })).toBeVisible();
    expect(await documentKept(page)).toBe(true);

    // From another section, the Work Orders icon's count goes once the last plan is decided elsewhere.
    await page.goto("/technicians");
    const workOrders = page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Work Orders", exact: true });
    await expect(workOrders.locator("[data-plans-to-review]")).toHaveText("1");
    await markDocument(page);
    await prisma.portalApiDailyProposal.update({ where: { id: night.ids.waiting }, data: { deniedAt: new Date() } });
    await expect(page.locator("[data-plans-to-review]")).toHaveCount(0, PUSHED);
    expect(await documentKept(page)).toBe(true);
  } finally { await night.cleanup(); await fixture.cleanup(); }
});

test("a visit moved elsewhere redraws the board's routes, and the overnight plan open for that day turns out of date", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  try {
    await mockOvernightApis(page, fixture, night.runId);
    // The scheduler draws the current routes each time it is asked, and refuses the plan's once its day has changed.
    let currentAsked = 0, changed = false;
    await page.route("**/api/dispatch/geometry?**", route => { currentAsked++; return route.fulfill(json(geometry(fixture, "current", 184600))); });
    await page.route(/\/api\/dispatch\/proposals\/board-night-[^/]+\/geometry$/, route => route.fulfill(changed
      ? json({ error: "The schedule changed since this proposal was made. Preview the day again." }, 409) : json(geometry(fixture, "proposal", 150000))));
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${fixture.date}`);
    const approve = page.getByRole("button", { name: "Approve Plan" });
    await expect(approve).toBeEnabled({ timeout: 20_000 });
    await expect.poll(() => currentAsked).toBeGreaterThan(0);
    const before = currentAsked;
    await markDocument(page);

    changed = true;
    await prisma.appointment.update({ where: { id: fixture.north }, data: { sequence: 0 } });
    await expect.poll(() => currentAsked, PUSHED).toBeGreaterThan(before);
    await expectOutOfDate(page);
    // The day has visits, so it can be optimized again at once.
    await expect(page.getByRole("button", { name: "Optimize This Day Again" })).toBeEnabled();
    expect(await documentKept(page)).toBe(true);
  } finally { await night.cleanup(); await fixture.cleanup(); }
});

test("a visit moved elsewhere updates the busiest technician, and takes away what was proven about the day before", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  try {
    await mockApis(page, fixture);
    let changed = false;
    await page.route("**/api/dispatch/geometry?**", route => { const drawn = geometry(fixture, "current", 184600);
      return route.fulfill(json(changed ? { ...drawn, totals: { ...drawn.totals, busiest: { technicianId: fixture.first.id, paidMinutes: 456, regularMinutes: 480 } } } : drawn)); });
    // The scheduler finds nothing better, because nothing better exists.
    await page.route(url => url.pathname === "/api/dispatch/proposals", route => route.fulfill(json(route.request().method() === "GET" ? { proposals: [] }
      : { ...proposal(fixture), serviceDate: fixture.date, decision: "REJECTED_BY_POLICY", state: "NOT_COMMITTABLE", reason: "NO_POLICY_IMPROVEMENT: the current routes are already as good as any plan found",
        costCents: 184600, costLowerBoundCents: 184600, changes: [] })));
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${fixture.date}`);
    await page.getByRole("button", { name: "Optimize Routes" }).click();
    await expect(page.getByRole("heading", { name: "Your current plan is already the best found" })).toBeVisible({ timeout: 20_000 });
    const busiest = page.getByRole("group", { name: "Busiest Technician" }), left = page.getByRole("group", { name: "Savings Left" });
    await expect(left).toContainText("None");
    await expect(left.getByTitle("No plan that keeps to the rules can cost less.")).toBeVisible();
    await expect(busiest).toContainText("92%");
    await markDocument(page);

    changed = true;
    await prisma.appointment.update({ where: { id: fixture.north }, data: { sequence: 0 } });
    await expect(busiest).toContainText("95%", PUSHED);
    await expect(left).toHaveCount(0);
    expect(await documentKept(page)).toBe(true);
  } finally { await fixture.cleanup(); }
});

/**
 * An overnight plan whose day changed shows as the current plan only: no changes, no optimized figures, nothing to
 * approve. A warning says so for five seconds, then goes by itself.
 */
async function expectOutOfDate(page: Page) {
  const warning = page.locator("[data-save-toast=warning]");
  await expect(warning).toHaveText("This plan is out of date. Re-run the optimization for this day.", PUSHED);
  await expect(page.getByRole("heading", { name: "Overnight Plan Out of Date" })).toBeVisible();
  await expect(page.getByText(/Optimized routes could not be drawn/)).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "What Changed" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Estimated Cost" }).locator("[class*=metricBefore]")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Savings Left" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve Plan" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Optimize This Day Again" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Deny" })).toBeEnabled();
  await expect(warning).toHaveCount(0, { timeout: 7_000 });
}

test("an overnight plan already out of date opens as the current plan, with a warning that goes by itself", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  try {
    await mockOvernightApis(page, fixture, night.runId);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${night.dates.stale}`);
    await expectOutOfDate(page);
  } finally { await night.cleanup(); await fixture.cleanup(); }
});

test("a change to another client's data reaches none of this client's pages", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  const other = await prisma.client.create({ data: { id: `live-other-${Date.now()}`, name: "Live updates other client" } });
  try {
    await mockOvernightApis(page, fixture, night.runId);
    const checks: string[] = [];
    page.on("request", request => { if (/\/api\/(overnight|schedule)\/version/.test(request.url())) checks.push(request.url()); });
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${fixture.date}`);
    // The stream checks once when it connects; wait for that, then for quiet.
    await expect.poll(() => checks.length, PUSHED).toBeGreaterThan(0);
    await page.waitForTimeout(1_000);
    checks.length = 0;

    const run = await prisma.portalOvernightRun.create({ data: { id: randomUUID(), clientId: other.id, trigger: "MANUAL", status: "QUEUED" } });
    await prisma.portalOvernightRun.delete({ where: { id: run.id } });
    await page.waitForTimeout(1_500);
    expect(checks).toEqual([]);

    // The same change for this client is heard, so the quiet above is not a stream that went silent.
    await prisma.portalApiDailyProposal.update({ where: { id: night.ids.none }, data: { deniedAt: null } });
    await expect.poll(() => checks.length, PUSHED).toBeGreaterThan(0);
  } finally {
    await prisma.portalOvernightRun.deleteMany({ where: { clientId: other.id } });
    await prisma.client.delete({ where: { id: other.id } });
    await night.cleanup(); await fixture.cleanup();
  }
});

test("stored overnight plans that cannot be read mark the Optimize link as unread, and every other page still opens", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  try {
    // A plan whose stored JSON fails its checks, as an older or damaged row would.
    const id = `board-night-unread-${randomUUID().slice(0, 8)}`;
    await prisma.portalApiDailyProposal.create({ data: { id, clientId: DEFAULT_CLIENT_ID, metroId: fixture.metroId, serviceDate: new Date(`${fixture.date}T00:00:00Z`),
      requestId: randomUUID(), kind: "DAILY", decision: "IMPROVED", proposal: { proposalId: id }, technicianDays: [], baseline: [] } });
    await prisma.portalOvernightRun.create({ data: { id: randomUUID(), clientId: DEFAULT_CLIENT_ID, trigger: "MANUAL", status: "FINISHED", startedAt: new Date(), heartbeatAt: new Date(),
      finishedAt: new Date(), days: { create: [{ metroId: fixture.metroId, serviceDate: new Date(`${fixture.date}T00:00:00Z`), outcome: "PROPOSED", proposalId: id }] } } });

    await page.goto("/technicians");
    await expect(page.locator("[data-portal-frame]")).toHaveAttribute("data-section", "technicians");
    await expect(page.getByRole("main")).toBeVisible();
    const workOrders = page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Work Orders", exact: true });
    await expect(workOrders.locator("[data-plans-to-review]")).toHaveText("!");
    await expect(workOrders).toHaveAccessibleDescription("Overnight plans could not be read.");

    await page.goto("/work-orders/schedule");
    const optimize = page.getByRole("navigation", { name: "Pages", exact: true }).getByRole("link", { name: "Optimize", exact: true });
    await expect(optimize.locator("[data-plans-to-review][data-unread]")).toHaveText("!");
    await expect(optimize).toHaveAccessibleDescription("Overnight plans could not be read.");
  } finally { await clearOvernight(fixture); await fixture.cleanup(); }
});

test("approving an overnight plan moves on to the next day, and Approve all applies every plan still waiting", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  try {
    const committed = await mockOvernightApis(page, fixture, night.runId);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${fixture.date}`);
    await expect(page.getByRole("heading", { name: "Overnight Plan Ready to Review" })).toBeVisible();
    page.once("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "Approve Plan" }).click();
    await expect(page.getByRole("heading", { name: "Overnight Plan Approved" })).toBeVisible();
    await expect(page.getByRole("button", { name: `Review ${shortDate(night.dates.later)}` })).toBeVisible();
    await expect(page.getByText("1 day left to review")).toBeVisible();
    expect(committed).toEqual([night.ids.waiting]);

    // The commit was answered without the scheduler, so both plans still wait in the database: Approve all sends each.
    page.once("dialog", dialog => void dialog.accept());
    await page.getByRole("navigation", { name: "Overnight Plans" }).getByRole("button", { name: "Approve all 2" }).click();
    await expect.poll(() => committed.length).toBe(3);
    expect(committed.slice(1).sort()).toEqual([night.ids.waiting, night.ids.later].sort());
    // Scoped to the page body: Next's route announcer is also an alert.
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  } finally { await night.cleanup(); await fixture.cleanup(); }
});

test("a newer overnight run that is still waiting can be cancelled from the column, and the plans already made stay for review", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  // The one run a client may have waiting: no worker is running in the browser suite, so it would never start.
  await prisma.portalOvernightRun.deleteMany({ where: { clientId: DEFAULT_CLIENT_ID, status: { in: ["QUEUED", "RUNNING"] } } });
  const waitingId = randomUUID();
  await prisma.portalOvernightRun.create({ data: { id: waitingId, clientId: DEFAULT_CLIENT_ID, trigger: "MANUAL", status: "QUEUED" } });
  try {
    await mockOvernightApis(page, fixture, night.runId);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${fixture.date}`);
    const days = page.getByRole("navigation", { name: "Overnight Plans" });
    await expect(days.getByRole("button", { name: "Approve all 2" })).toBeVisible();
    // The column says only when the last run completed: nothing about the run waiting.
    await expect(days.locator("p")).toHaveCount(1);
    await expect(days.getByTitle("When the last run completed")).toBeVisible();
    await expect(days).not.toContainText("Run waiting");

    await days.getByRole("button", { name: "Cancel Run" }).click();
    const question = days.getByRole("group", { name: "Cancel the overnight run" });
    await expect(question).toContainText("Days already proposed stay for review.");
    await question.getByRole("button", { name: "Cancel Run" }).click();
    await expect(page.getByText("Run cancelled. Days already proposed stay for review.")).toBeVisible();
    await expect(days.getByRole("button", { name: "Cancel Run" })).toHaveCount(0);
    await expect(days).not.toContainText("Run waiting");
    await expect(days.getByRole("button", { name: "Approve all 2" })).toBeVisible();
    const stored = await prisma.portalOvernightRun.findUniqueOrThrow({ where: { id: waitingId } });
    expect(stored.status).toBe("CANCELLED");
    expect(stored.startedAt).toBeNull();
    expect(stored.finishedAt).not.toBeNull();
  } finally {
    await prisma.portalOvernightRun.deleteMany({ where: { id: waitingId } });
    await night.cleanup(); await fixture.cleanup();
  }
});

test("a newer overnight run that is running shows only Cancel Run, and the line says when the last run completed", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  await prisma.portalOvernightRun.deleteMany({ where: { clientId: DEFAULT_CLIENT_ID, status: { in: ["QUEUED", "RUNNING"] } } });
  const runningId = randomUUID();
  try {
    const now = new Date();
    await prisma.portalOvernightRun.create({ data: { id: runningId, clientId: DEFAULT_CLIENT_ID, trigger: "MANUAL", status: "RUNNING", startedAt: now, heartbeatAt: now } });
    await mockOvernightApis(page, fixture, night.runId);
    await page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${fixture.date}`);
    const days = page.getByRole("navigation", { name: "Overnight Plans" });
    await expect(days.getByRole("button", { name: "Cancel Run" })).toBeVisible();
    await expect(days.getByRole("button", { name: "Approve all 2" })).toBeVisible();
    await expect(days).not.toContainText("Running since");
    await expect(days.locator("p")).toHaveCount(1);
    await expect(days.getByTitle("When the last run completed")).toBeVisible();
  } finally {
    await prisma.portalOvernightRun.deleteMany({ where: { id: runningId } });
    await night.cleanup(); await fixture.cleanup();
  }
});

test("the overnight plans stay open while a plan waits and fold by themselves once every plan is decided; a fold by hand lasts for the run", async ({ page }) => {
  const fixture = await seed(addCalendarDays(todayInTz("America/Chicago"), 1));
  const night = await seedOvernight(fixture).catch(async (error: unknown) => { await clearOvernight(fixture); await fixture.cleanup(); throw error; });
  try {
    await mockOvernightApis(page, fixture, night.runId);
    const open = (date: string) => page.goto(`/work-orders/optimize?metroId=${fixture.metroId}&date=${date}`);
    await open(fixture.date);
    const days = page.getByRole("navigation", { name: "Overnight Plans" });
    const hide = days.getByRole("button", { name: "Hide overnight plans" }), show = days.getByRole("button", { name: "Show overnight plans" });
    const mapCard = page.locator("section[aria-labelledby='map-heading']");
    // Two plans wait, so the column opens by itself.
    await expect(hide).toHaveAttribute("aria-expanded", "true");
    const openWidth = (await mapCard.boundingBox())?.width ?? null;
    expect(openWidth).not.toBeNull();

    // Folded by hand, it gives the map its width and stays folded on another day of the same run.
    await hide.click();
    await expect(show).toHaveAttribute("aria-expanded", "false");
    await expect(days.getByRole("link")).toHaveCount(0);
    await expect.poll(async () => (await mapCard.boundingBox())?.width ?? 0).toBeGreaterThan((openWidth ?? 0) + 100);
    await open(night.dates.later);
    await expect(show).toBeVisible();
    await expect(days.getByRole("link")).toHaveCount(0);
    await show.click();
    await expect(hide).toHaveAttribute("aria-expanded", "true");
    await expect(days.getByRole("link", { name: new RegExp(shortDate(night.dates.later)) })).toHaveAttribute("aria-current", "date");

    // Denying one plan leaves the other waiting, so the column stays open; denying the last folds it at once.
    await expect(page.getByRole("heading", { name: "Overnight Plan Ready to Review" })).toBeVisible();
    await page.getByRole("button", { name: "Deny" }).click();
    await expect(page.getByRole("heading", { name: "Overnight Plan Denied" })).toBeVisible();
    await expect(hide).toBeVisible();
    await open(night.dates.waiting);
    await expect(page.getByRole("heading", { name: "Overnight Plan Ready to Review" })).toBeVisible();
    await page.getByRole("button", { name: "Deny" }).click();
    await expect(page.getByRole("heading", { name: "Overnight Plan Denied" })).toBeVisible();
    await expect(show).toHaveAttribute("aria-expanded", "false");
    await page.reload();
    await expect(show).toBeVisible();

    // Opened by hand once every plan is decided, it stays open for this run, and lists every day it covered.
    await show.click();
    await expect(hide).toBeVisible();
    await page.reload();
    await expect(hide).toBeVisible();
    for (const date of [night.dates.waiting, night.dates.none, night.dates.later, night.dates.skipped, night.dates.stale])
      await expect(days.getByRole("link", { name: new RegExp(shortDate(date)) })).toBeVisible();
  } finally { await night.cleanup(); await fixture.cleanup(); }
});
