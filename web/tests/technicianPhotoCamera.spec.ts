import { test, expect } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { openEditProfile, photoPixels, seed, type Fixture } from "./technicianPhotoFixture";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

// Chromium's fake camera, already allowed: a moving test pattern stands in for the technician. A launch option, so
// this file runs in its own browser.
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }, permissions: ["camera"] });

let fixture: Fixture;
test.beforeEach(async ({ page }) => {
  fixture = await seed(prisma);
  await page.setViewportSize({ width: 1440, height: 1000 });
});
test.afterEach(async () => { await fixture.cleanup(); });

test("a profile photo can be taken with the camera, then positioned like a file", async ({ page }) => {
  const profile = await openEditProfile(page);
  await profile.getByRole("button", { name: "Add photo" }).click();
  const editor = page.getByRole("dialog", { name: "Profile photo" });
  await editor.getByRole("button", { name: "Use camera" }).click();
  const video = editor.getByLabel("Camera preview");
  await expect(video).toBeVisible();
  await expect.poll(() => video.evaluate(element => element instanceof HTMLVideoElement ? element.videoWidth : 0)).toBeGreaterThan(0);
  await editor.getByRole("button", { name: "Take photo" }).click();
  await expect(editor.locator("[data-crop-frame]")).toBeVisible();
  // The camera is let go once the photo is taken.
  await expect(video).toHaveCount(0);
  await editor.getByRole("button", { name: "Save photo" }).click();
  await expect(editor).toHaveCount(0);
  const saved = await prisma.technicianPhoto.findUniqueOrThrow({ where: { technicianId: fixture.technicianId }, select: { updatedAt: true } });
  const pixels = await photoPixels(page, `/api/technicians/${fixture.technicianId}/photo?v=${saved.updatedAt.getTime()}`);
  expect([pixels.width, pixels.height]).toEqual([512, 512]);
});
