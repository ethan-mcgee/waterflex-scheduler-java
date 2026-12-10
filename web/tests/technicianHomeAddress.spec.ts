import { expect, test } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

test("street result needs a working map and address edits discard its confirmation", async ({ page }) => {
  const metro = await prisma.metro.create({ data: { name: "Home pin browser metro", timezone: "America/Chicago" } });
  const dealer = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Home pin browser dealer" } });
  const depot = await prisma.depot.create({ data: { name: "Home pin browser depot", metroId: metro.id, dealershipId: dealer.id, lat: 41.16, lng: -96.01 } });
  try {
    await page.route("**/api/technicians/geocode", route => route.fulfill({ json: { candidates: [{
      lat: 41.1637462, lng: -96.0079032, precision: "APPROXIMATE",
      bounds: { south: 41.1623576, north: 41.1654397, west: -96.0109311, east: -96.0046578 },
    }] } }));
    await page.route("http://localhost:8083/omaha.json", route => route.fulfill({ status: 503 }));
    await page.goto("/technicians");
    await page.getByRole("button", { name: "+ Add technician" }).click();
    await page.getByLabel("Street address").fill("2125 Crest Ridge Dr");
    await page.getByLabel("city", { exact: true }).fill("Papillion");
    await page.getByLabel("state", { exact: true }).fill("NE");
    await page.getByLabel("Postal code").fill("68133");
    await expect(page.getByText("house number 2125 was not verified", { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm home pin" })).toBeDisabled();
    await expect(page.getByText("Home pin placement is blocked", { exact: false })).toBeVisible();
    await page.getByLabel("Street address").fill("2126 Crest Ridge Dr");
    await expect(page.getByText("house number 2125 was not verified", { exact: false })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create technician" })).toBeDisabled();
  } finally {
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealer.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});

test("a confirmed street pin is cleared by an address edit", async ({ page }) => {
  const metro = await prisma.metro.create({ data: { name: "Home confirmation browser metro", timezone: "America/Chicago" } });
  const dealer = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Home confirmation browser dealer" } });
  const depot = await prisma.depot.create({ data: { name: "Home confirmation browser depot", metroId: metro.id, dealershipId: dealer.id, lat: 41.16, lng: -96.01 } });
  try {
    await page.route("http://localhost:8083/omaha.json", route => route.fulfill({ json: { bounds: [-97.5, 40.5, -95.2, 42.1] } }));
    await page.route("http://localhost:8083/omaha/**/*.mvt", route => route.fulfill({ status: 200, contentType: "application/x-protobuf", body: "" }));
    await page.route("**/api/technicians/geocode", route => route.fulfill({ json: { candidates: [{
      lat: 41.1637462, lng: -96.0079032, precision: "APPROXIMATE",
      bounds: { south: 41.1623576, north: 41.1654397, west: -96.0109311, east: -96.0046578 },
    }] } }));
    await page.goto("/technicians");
    await page.getByRole("button", { name: "+ Add technician" }).click();
    await page.getByLabel("Street address").fill("2125 Crest Ridge Dr");
    await page.getByLabel("city", { exact: true }).fill("Papillion");
    await page.getByLabel("state", { exact: true }).fill("NE");
    await page.getByLabel("Postal code").fill("68133");
    await expect(page.getByRole("button", { name: "Confirm home pin" })).toBeEnabled();
    // The pin map's tile credit is the portal's "i", closed at the start, not MapLibre's own credit.
    const creditButton = page.getByRole("button", { name: "Map credits" });
    const credit = page.getByText("© OpenMapTiles © OpenStreetMap contributors");
    await expect(page.locator(".maplibregl-ctrl-attrib")).toHaveCount(0);
    await expect(creditButton).toHaveAttribute("aria-expanded", "false");
    await expect(credit).toHaveCSS("opacity", "0");
    await creditButton.click();
    await expect(credit).toHaveCSS("opacity", "1");
    await credit.click();
    await expect(creditButton).toHaveAttribute("aria-expanded", "false");
    await expect(credit).toHaveCSS("opacity", "0");
    await page.getByRole("button", { name: "Confirm home pin" }).click();
    await expect(page.getByText("Home pin confirmed")).toBeVisible();
    await page.getByLabel("Street address").fill("2126 Crest Ridge Dr");
    await expect(page.getByText("Home pin confirmed")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create technician" })).toBeDisabled();
  } finally {
    await prisma.depot.delete({ where: { id: depot.id } });
    await prisma.dealership.delete({ where: { id: dealer.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  }
});
