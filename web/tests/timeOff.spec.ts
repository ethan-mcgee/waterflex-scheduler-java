import { test, expect } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { initialAvailability } from "../lib/technicianAvailability";

const prisma = createPrismaClient();
test.afterAll(async () => { await prisma.$disconnect(); });

test.describe("a request ready for review", () => {
  const name = `Time Off Filter ${Date.now()}`;
  let technicianId: string;
  test.beforeEach(async () => {
    const technician = await prisma.technician.create({ data: { clientId: DEFAULT_CLIENT_ID, name, color: "#0c59b3",
      homeLat: 41.2, homeLng: -95.9, shiftStartMin: 480, shiftEndMin: 1020, availabilityVersions: initialAvailability(480, 1020),
      timeOffRequests: { create: { category: "Other", reason: "A long weekend", status: "READY",
        intervals: { create: { serviceDate: new Date("2099-01-05T00:00:00Z"), startMin: 480, endMin: 1020 } } } } } });
    technicianId = technician.id;
  });
  test.afterEach(async () => {
    await prisma.timeOffInterval.deleteMany({ where: { request: { technicianId } } });
    await prisma.timeOffRequest.deleteMany({ where: { technicianId } });
    await prisma.technicianAvailabilityVersion.deleteMany({ where: { technicianId } });
    await prisma.technician.delete({ where: { id: technicianId } });
  });

  test("the chosen filter stands out from the others", async ({ page }) => {
    await page.goto("/technicians/time-off?status=ready");
    const filter = (label: string) => page.getByRole("button", { name: label, exact: true });
    const look = (label: string) => filter(label).evaluate(button => {
      const { backgroundColor, color } = getComputedStyle(button);
      return { backgroundColor, color };
    });
    await expect(filter("Ready for Review")).toHaveAttribute("aria-pressed", "true");
    const chosen = await look("Ready for Review"), other = await look("Approved");
    expect(chosen.backgroundColor).not.toBe(other.backgroundColor);
    expect(chosen.color).not.toBe(other.color);
    expect(await look("Pending")).toEqual(other);
  });

  test("says its status in words when it is opened", async ({ page }) => {
    await page.goto("/technicians/time-off?status=ready");
    await page.getByRole("button", { name, exact: true }).click();
    const opened = page.locator('[id^="request-"]');
    await expect(opened).toContainText("StatusReady for Review");
    await expect(opened).not.toContainText("READY");
  });
});
