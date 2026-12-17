import { test, expect } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { initialAvailability } from "../lib/technicianAvailability";
import { PHOTO_MAX_BYTES } from "../lib/technicianPhotoCore";
import { blue, DATE, halvesJpeg, NAME, openEditProfile, photoPixels, red, seed, type Fixture } from "./technicianPhotoFixture";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

test.describe("a technician's profile photo", () => {
  let fixture: Fixture;
  test.beforeEach(async ({ page }) => {
    fixture = await seed(prisma);
    await page.setViewportSize({ width: 1440, height: 1000 });
  });
  test.afterEach(async () => { await fixture.cleanup(); });

  test("is chosen from a file, positioned in the circle, and shows on the roster, the calendar and the map", async ({ page }) => {
    const profile = await openEditProfile(page);
    await expect(profile.getByRole("button", { name: "Remove photo" })).toHaveCount(0);
    await profile.getByRole("button", { name: "Add photo" }).click();
    const editor = page.getByRole("dialog", { name: "Profile photo" });
    await expect(editor.getByRole("button", { name: "Choose a photo" })).toBeVisible();
    await editor.locator("[data-photo-file]").setInputFiles({ name: "halves.jpg", mimeType: "image/jpeg", buffer: await halvesJpeg(page) });

    // The photo opens centered, half red and half blue in the circle. Dragging it right as far as it goes keeps the red half.
    const frame = editor.locator("[data-crop-frame]");
    await expect(frame).toBeVisible();
    const zoom = editor.getByRole("slider", { name: "Zoom" });
    await expect(zoom).toHaveValue("1");
    await frame.focus();
    await page.keyboard.press("+");
    expect(Number(await zoom.inputValue())).toBeGreaterThan(1);
    await page.keyboard.press("-");
    await expect(zoom).toHaveValue("1");
    const box = await frame.boundingBox();
    if (box === null) throw new Error("Expected the crop frame on screen");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 400, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await editor.getByRole("button", { name: "Save photo" }).click();
    await expect(editor).toHaveCount(0);

    // The saved photo is the 512 px square the circle showed: all red, none of the blue half.
    const saved = await prisma.technicianPhoto.findUniqueOrThrow({ where: { technicianId: fixture.technicianId }, select: { updatedAt: true } });
    const url = `/api/technicians/${fixture.technicianId}/photo?v=${saved.updatedAt.getTime()}`;
    const served = await page.request.get(url);
    expect(served.status()).toBe(200);
    expect(served.headers()["content-type"]).toBe("image/jpeg");
    expect(served.headers()["x-content-type-options"]).toBe("nosniff");
    const pixels = await photoPixels(page, url);
    expect([pixels.width, pixels.height]).toEqual([512, 512]);
    expect(red(pixels.left) && red(pixels.center) && red(pixels.right), JSON.stringify(pixels)).toBe(true);

    // The dialog shows the photo at once, and the roster follows without a reload.
    await expect(profile.locator(`[data-avatar-photo] img[src$="${url}"]`)).toBeVisible();
    await expect(profile.getByRole("button", { name: "Change photo" })).toBeVisible();
    await profile.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: NAME }).locator(`[data-avatar-photo] img[src$="${url}"]`)).toBeVisible();

    // The calendar's column head shows the photo, ringed in the technician's color.
    await page.goto(`/work-orders/schedule?metroId=${fixture.metroId}&date=${DATE}`);
    const head = page.locator(`[data-technician-column="${fixture.technicianId}"] [data-technician-avatar]`);
    await expect(head.locator(`img[src$="${url}"]`)).toBeVisible();
    await expect(head).toHaveCSS("box-shadow", "rgb(124, 58, 237) 0px 0px 0px 1.5px");

    // So does the map's avatar rail.
    await page.getByRole("navigation", { name: "Schedule view" }).getByRole("link", { name: "Map View" }).click();
    await page.getByRole("button", { name: "Collapse routes" }).click();
    await expect(page.getByRole("button", { name: `Bring ${NAME}'s route forward` }).locator(`img[src$="${url}"]`)).toBeVisible();
    await page.getByRole("button", { name: "Expand routes" }).click();
  });

  test("can be removed, which brings the initials back", async ({ page }) => {
    const profile = await openEditProfile(page);
    await profile.getByRole("button", { name: "Add photo" }).click();
    const editor = page.getByRole("dialog", { name: "Profile photo" });
    await editor.locator("[data-photo-file]").setInputFiles({ name: "halves.jpg", mimeType: "image/jpeg", buffer: await halvesJpeg(page) });
    await editor.getByRole("button", { name: "Save photo" }).click();
    await expect(editor).toHaveCount(0);
    // Saved without moving it, the photo is the middle of the image: red on the left, blue on the right.
    const saved = await prisma.technicianPhoto.findUniqueOrThrow({ where: { technicianId: fixture.technicianId }, select: { updatedAt: true } });
    const pixels = await photoPixels(page, `/api/technicians/${fixture.technicianId}/photo?v=${saved.updatedAt.getTime()}`);
    expect(red(pixels.left) && blue(pixels.right), JSON.stringify(pixels)).toBe(true);

    await profile.getByRole("button", { name: "Remove photo" }).click();
    await expect(profile.getByRole("button", { name: "Add photo" })).toBeVisible();
    await expect(profile.locator("[data-avatar-photo]")).toHaveCount(0);
    await expect(profile.getByText("PT", { exact: true })).toBeVisible();
    expect(await prisma.technicianPhoto.count({ where: { technicianId: fixture.technicianId } })).toBe(0);
    expect((await page.request.get(`/api/technicians/${fixture.technicianId}/photo`)).status()).toBe(404);
  });

  test("an unreadable file is refused in the editor, which stays open", async ({ page }) => {
    const profile = await openEditProfile(page);
    await profile.getByRole("button", { name: "Add photo" }).click();
    const editor = page.getByRole("dialog", { name: "Profile photo" });
    await editor.locator("[data-photo-file]").setInputFiles({ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
    await expect(editor.getByRole("alert")).toHaveText("That photo could not be opened. Choose a JPEG, PNG or WebP photo.");
    await expect(editor.locator("[data-crop-frame]")).toHaveCount(0);
    await editor.getByRole("button", { name: "Cancel" }).click();
    await expect(editor).toHaveCount(0);
    expect(await prisma.technicianPhoto.count({ where: { technicianId: fixture.technicianId } })).toBe(0);
  });

  test("the API takes only a whole JPEG within the size limit, for the active client's technicians", async ({ request }) => {
    const path = `/api/technicians/${fixture.technicianId}/photo`;
    expect((await request.put(path, { headers: { "Content-Type": "image/png" }, data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) })).status()).toBe(415);
    const oversized = Buffer.alloc(PHOTO_MAX_BYTES + 1, 0xff);
    expect((await request.put(path, { headers: { "Content-Type": "image/jpeg" }, data: oversized })).status()).toBe(413);
    expect((await request.put(path, { headers: { "Content-Type": "image/jpeg" }, data: Buffer.from("plain text") })).status()).toBe(400);
    expect(await prisma.technicianPhoto.count({ where: { technicianId: fixture.technicianId } })).toBe(0);
    expect((await request.get(path)).status()).toBe(404);
    expect((await request.delete(path)).status()).toBe(204);

    const smallest = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0xff, 0xd9]);
    const put = await request.put(path, { headers: { "Content-Type": "image/jpeg" }, data: smallest });
    expect(put.status()).toBe(200);
    const body: unknown = await put.json();
    expect(body).toEqual({ photoUrl: expect.stringMatching(new RegExp(`^${path.replaceAll("/", "\\/")}\\?v=\\d+$`)) as unknown });

    const other = await prisma.client.create({ data: { id: `photo-other-${Date.now()}`, name: "Photo other client" } });
    const stranger = await prisma.technician.create({ data: { clientId: other.id, name: "Other Client Tech", color: "#059669",
      homeLat: 41.3, homeLng: -95.95, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020) } });
    try {
      await prisma.technicianPhoto.create({ data: { technicianId: stranger.id, contentType: "image/jpeg", bytes: smallest } });
      const strangerPath = `/api/technicians/${stranger.id}/photo`;
      expect((await request.get(strangerPath)).status()).toBe(404);
      expect((await request.put(strangerPath, { headers: { "Content-Type": "image/jpeg" }, data: smallest })).status()).toBe(404);
      expect((await request.delete(strangerPath)).status()).toBe(404);
      expect(await prisma.technicianPhoto.count({ where: { technicianId: stranger.id } })).toBe(1);
    } finally {
      await prisma.technician.delete({ where: { id: stranger.id } });
      await prisma.client.delete({ where: { id: other.id } });
    }
  });
});

test("without a camera, the editor offers only a file", async ({ page }) => {
  const fixture = await seed(prisma);
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, "enumerateDevices", { value: () => Promise.resolve([]) });
    });
    const profile = await openEditProfile(page);
    await profile.getByRole("button", { name: "Add photo" }).click();
    const editor = page.getByRole("dialog", { name: "Profile photo" });
    await expect(editor.getByRole("button", { name: "Choose a photo" })).toBeVisible();
    await expect(editor.getByRole("button", { name: "Use camera" })).toHaveCount(0);
  } finally {
    await fixture.cleanup();
  }
});
