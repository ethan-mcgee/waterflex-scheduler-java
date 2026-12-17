import { expect, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { initialAvailability } from "../lib/technicianAvailability";
import { DEFAULT_CLIENT_ID } from "../lib/clients";

// Shared by the photo specs: the camera one runs in its own file, since a fake camera is a browser launch option.

export const DATE = "2026-10-07"; // a Wednesday
export const NAME = "Photo Fixture Tech";

export type Fixture = { metroId: string; technicianId: string; cleanup: () => Promise<void> };

/** One technician in its own metro, on the calendar every weekday, with no photo yet. */
export async function seed(prisma: PrismaClient): Promise<Fixture> {
  const metro = await prisma.metro.create({ data: { name: "Photo metro", timezone: "America/Chicago" } });
  const dealership = await prisma.dealership.create({ data: { clientId: DEFAULT_CLIENT_ID, name: "Photo dealership" } });
  const depot = await prisma.depot.create({ data: { metroId: metro.id, dealershipId: dealership.id, name: "Photo depot", lat: 41.25, lng: -95.93,
    endpointPolicies: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"), departure: "DEPOT", returnTo: "HOME" } } } });
  const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name: NAME, color: "#7c3aed",
    homeLat: 41.3, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } } } });
  return { metroId: metro.id, technicianId: technician.id, cleanup: async () => {
    // The photo goes with its technician (ON DELETE CASCADE).
    await prisma.technician.delete({ where: { id: technician.id } });
    await prisma.depot.delete({ where: { id: depot.id } }); await prisma.dealership.delete({ where: { id: dealership.id } });
    await prisma.metro.delete({ where: { id: metro.id } });
  } };
}

/** A JPEG whose left half is red and right half blue, so where the crop landed shows in the saved photo. */
export async function halvesJpeg(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800; canvas.height = 400;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("No 2D canvas");
    context.fillStyle = "#ff0000"; context.fillRect(0, 0, 400, 400);
    context.fillStyle = "#0000ff"; context.fillRect(400, 0, 400, 400);
    return canvas.toDataURL("image/jpeg", 0.95);
  });
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

/** The saved photo's size and its pixel colors at the left edge, the center and the right edge, read in the page. */
export async function photoPixels(page: Page, url: string) {
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("No 2D canvas");
    context.drawImage(image, 0, 0);
    const at = (x: number) => Array.from(context.getImageData(x, Math.floor(canvas.height / 2), 1, 1).data.slice(0, 3));
    return { width: canvas.width, height: canvas.height, left: at(8), center: at(Math.floor(canvas.width / 2)), right: at(canvas.width - 8) };
  }, url);
}

export const red = (rgb: number[]) => (rgb[0] ?? 0) > 200 && (rgb[1] ?? 255) < 60 && (rgb[2] ?? 255) < 60;
export const blue = (rgb: number[]) => (rgb[2] ?? 0) > 200 && (rgb[0] ?? 255) < 60 && (rgb[1] ?? 255) < 60;

export async function openEditProfile(page: Page) {
  await page.goto("/technicians");
  await page.getByRole("button", { name: NAME }).click();
  await expect(page.getByRole("heading", { level: 2, name: NAME })).toBeVisible();
  await page.getByRole("button", { name: "Edit profile" }).click();
  const profile = page.getByRole("dialog", { name: "Edit profile" });
  await expect(profile).toBeVisible();
  return profile;
}
