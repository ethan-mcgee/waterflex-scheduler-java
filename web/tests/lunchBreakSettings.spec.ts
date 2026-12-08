import { test, expect, type Page } from "@playwright/test";

async function save(page: Page) {
  await page.getByRole("button", { name: "Save settings" }).click();
}

test("a client turns on an unpaid lunch with its own window and order, is warned about booked days, and the page keeps it", async ({ page }) => {
  await page.goto("/settings/solver");
  // Every client starts with lunch off and the owner's example rule ready: one hour between 10:30 and 13:30, eaten
  // after a job before the drive on.
  await expect(page.getByLabel("Lunch break")).toHaveValue("off");
  await expect(page.getByLabel("Lunch length")).toHaveValue("60");
  await expect(page.getByLabel("Lunch earliest start")).toHaveValue("10:30");
  await expect(page.getByLabel("Lunch latest end")).toHaveValue("13:30");
  await expect(page.getByLabel("Lunch order")).toHaveValue("LUNCH_THEN_DRIVE");
  await expect(page.getByLabel("Lunch order").locator("option")).toHaveText(["Lunch, then drive", "Drive, then lunch"]);
  const warning = page.getByRole("status").filter({ hasText: "without room for lunch" });
  await expect(warning).toHaveCount(0);
  try {
    await page.getByLabel("Lunch break").selectOption("on");
    await expect(warning).toBeVisible();
    await page.getByLabel("Lunch length").fill("45");
    await page.getByLabel("Lunch earliest start").fill("11:00");
    await page.getByLabel("Lunch latest end").fill("14:00");
    await page.getByLabel("Lunch order").selectOption("DRIVE_THEN_LUNCH");
    await save(page);
    await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Lunch break")).toHaveValue("on");
    await expect(page.getByLabel("Lunch length")).toHaveValue("45");
    await expect(page.getByLabel("Lunch earliest start")).toHaveValue("11:00");
    await expect(page.getByLabel("Lunch latest end")).toHaveValue("14:00");
    await expect(page.getByLabel("Lunch order")).toHaveValue("DRIVE_THEN_LUNCH");
    // Once saved on, the warning about turning it on is not repeated.
    await expect(warning).toHaveCount(0);

    // A window shorter than the lunch is refused, and nothing changes.
    await page.getByLabel("Lunch latest end").fill("11:30");
    await save(page);
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Lunch latest end")).toHaveValue("14:00");
  } finally {
    await page.goto("/settings/solver");
    await page.getByLabel("Lunch break").selectOption("off");
    await page.getByLabel("Lunch length").fill("60");
    await page.getByLabel("Lunch earliest start").fill("10:30");
    await page.getByLabel("Lunch latest end").fill("13:30");
    await page.getByLabel("Lunch order").selectOption("LUNCH_THEN_DRIVE");
    await save(page);
    await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
  }
});
