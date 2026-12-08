import { test, expect, type Page } from "@playwright/test";
import { lunchRuleStateResponse } from "../lib/lunchBreak";

/**
 * The client's dated lunch rule. A change is checked against every booked day before it can be saved: scheduled, it
 * starts the day after the booking horizon; applied now, it starts today or tomorrow, and only when no booked day that
 * holds today would stop holding. The browser suite runs without a scheduler, so the round trips below change no booked
 * day's rule (nothing to evaluate), and the cases with affected days answer the check and save in the browser.
 */

const section = (page: Page) => page.getByRole("region", { name: "Lunch break" });
const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

async function cancelPending(page: Page) {
  const state = await page.request.get("/api/clients/lunch-rule");
  if (!state.ok()) return;
  for (const _change of lunchRuleStateResponse.parse(await state.json()).upcoming)
    expect((await page.request.delete("/api/clients/lunch-rule")).ok()).toBe(true);
}

test("a lunch rule change is checked, then scheduled after the booking horizon, replaced, and cancelled", async ({ page }) => {
  await cancelPending(page);
  await page.goto("/settings/solver");
  const lunch = section(page);
  // Every client starts with lunch off and the owner's example rule ready: one hour between 10:30 and 13:30, eaten
  // after a job before the drive on.
  await expect(lunch.getByLabel("Lunch break")).toHaveValue("off");
  await expect(lunch.getByLabel("Lunch length")).toHaveValue("60");
  await expect(lunch.getByLabel("Lunch earliest start")).toHaveValue("10:30");
  await expect(lunch.getByLabel("Lunch latest end")).toHaveValue("13:30");
  await expect(lunch.getByLabel("Lunch order")).toHaveValue("LUNCH_THEN_DRIVE");
  await expect(lunch.getByLabel("Lunch order").locator("option")).toHaveText(["Lunch, then drive", "Drive, then lunch"]);
  await expect(lunch.getByText("In effect")).toBeVisible();
  // The settings form no longer carries the lunch: it is dated and saved on its own.
  await expect(page.locator("form").getByLabel("Lunch break")).toHaveCount(0);
  const { scheduledDate } = lunchRuleStateResponse.parse(await (await page.request.get("/api/clients/lunch-rule")).json());
  try {
    // Checking the rule in effect finds nothing to save.
    await lunch.getByRole("button", { name: "Check change" }).click();
    await expect(lunch.getByRole("status").filter({ hasText: "already the rule" })).toBeVisible();

    await lunch.getByLabel("Lunch break").selectOption("on");
    await lunch.getByLabel("Lunch length").fill("45");
    await lunch.getByLabel("Lunch earliest start").fill("11:00");
    await lunch.getByLabel("Lunch latest end").fill("14:00");
    await lunch.getByLabel("Lunch order").selectOption("DRIVE_THEN_LUNCH");
    await lunch.getByRole("button", { name: "Check change" }).click();
    await expect(lunch.getByText("No booked day would break, so it can apply now.")).toBeVisible();
    await expect(lunch.getByRole("button", { name: /^Apply from / })).toBeEnabled();
    await lunch.getByRole("button", { name: `Schedule for ${day(scheduledDate)}` }).click();
    await expect(lunch.getByRole("status").filter({ hasText: `It applies from ${day(scheduledDate)}.` })).toBeVisible();
    await page.reload();
    await expect(lunch.locator("dd").first()).toHaveText("Off");
    await expect(lunch.getByText(`From ${day(scheduledDate)}`)).toBeVisible();
    await expect(lunch.getByText("45 minutes between 11:00 and 14:00, drive, then lunch")).toBeVisible();
    // The editor opens on the pending rule, so a second change starts from it.
    await expect(lunch.getByLabel("Lunch order")).toHaveValue("DRIVE_THEN_LUNCH");

    // Saving again from the same date replaces that change rather than adding another.
    await lunch.getByLabel("Lunch order").selectOption("LUNCH_THEN_DRIVE");
    await lunch.getByRole("button", { name: "Check change" }).click();
    await lunch.getByRole("button", { name: `Schedule for ${day(scheduledDate)}` }).click();
    await expect(lunch.getByText("45 minutes between 11:00 and 14:00, lunch, then drive")).toBeVisible();
    await expect(lunch.getByText(/^From /)).toHaveCount(1);

    // An edit after a check needs a new check before anything can be saved.
    await lunch.getByLabel("Lunch length").fill("30");
    await expect(lunch.getByRole("button", { name: /^Schedule for / })).toHaveCount(0);
    await expect(lunch.getByRole("button", { name: "Check change" })).toBeVisible();

    // A window shorter than the lunch is refused by the check, and nothing changes.
    await lunch.getByLabel("Lunch latest end").fill("11:15");
    await lunch.getByRole("button", { name: "Check change" }).click();
    await expect(lunch.getByRole("alert")).toBeVisible();

    await lunch.getByRole("button", { name: "Cancel change" }).click();
    await expect(lunch.getByRole("status").filter({ hasText: `The change from ${day(scheduledDate)} is cancelled.` })).toBeVisible();
    await expect(lunch.getByText(/^From /)).toHaveCount(0);
  } finally {
    await cancelPending(page);
  }
});

test("a change that would break booked days lists them, and cannot apply now", async ({ page }) => {
  const affected = { technicianId: "tech-3", technicianName: "Riley Tran", serviceDate: "2026-12-09", reason: "NO_ROOM_FOR_LUNCH" };
  let scheduledAffected: typeof affected[] = [];
  await page.route(url => url.pathname === "/api/clients/lunch-rule/check", route => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ scheduled: { date: "2026-12-23", affected: scheduledAffected }, now: { date: "2026-12-09", affected: [affected] }, unchanged: false }) }));
  await page.goto("/settings/solver");
  const lunch = section(page);
  await lunch.getByLabel("Lunch order").selectOption("DRIVE_THEN_LUNCH");
  await lunch.getByRole("button", { name: "Check change" }).click();
  const list = lunch.getByRole("group", { name: "Booked days this change would break from Wed, Dec 9" });
  await expect(list).toContainText("Riley Tran");
  await expect(list).toContainText("No room for lunch");
  await expect(lunch.getByRole("button", { name: "Apply from Wed, Dec 9" })).toBeDisabled();
  // Nothing booked after the horizon breaks, so it can still be scheduled.
  await expect(lunch.getByRole("button", { name: "Schedule for Wed, Dec 23" })).toBeEnabled();

  // When a day after the horizon breaks too, it cannot be scheduled either until that day is repaired.
  scheduledAffected = [{ ...affected, serviceDate: "2026-12-28" }];
  await lunch.getByLabel("Lunch length").fill("50");
  await lunch.getByRole("button", { name: "Check change" }).click();
  await expect(lunch.getByRole("button", { name: /^Schedule for / })).toHaveCount(0);
  await expect(lunch.getByRole("group", { name: "Booked days it would break from Wed, Dec 23" })).toContainText("Mon, Dec 28");
});

test("a save the server refuses for a day booked meanwhile names that day", async ({ page }) => {
  await page.route(url => url.pathname === "/api/clients/lunch-rule/check", route => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ scheduled: { date: "2026-12-23", affected: [] }, now: { date: "2026-12-09", affected: [] }, unchanged: false }) }));
  await page.route(url => url.pathname === "/api/clients/lunch-rule", route => route.request().method() !== "PUT" ? route.fallback()
    : route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "1 booked technician-day would not hold under this lunch rule.",
      affected: [{ technicianId: "tech-1", technicianName: "Sam Ortiz", serviceDate: "2026-12-09", reason: "NO_ROOM_FOR_LUNCH" }] }) }));
  await page.goto("/settings/solver");
  const lunch = section(page);
  await lunch.getByLabel("Lunch order").selectOption("DRIVE_THEN_LUNCH");
  await lunch.getByRole("button", { name: "Check change" }).click();
  await lunch.getByRole("button", { name: "Apply from Wed, Dec 9" }).click();
  await expect(lunch.getByRole("alert")).toHaveText("1 booked technician-day would not hold under this lunch rule.");
  await expect(lunch.getByRole("group", { name: "Booked days this change would break" })).toContainText("Sam Ortiz");
  // The refusal clears the check, so the next try checks again.
  await expect(lunch.getByRole("button", { name: "Check change" })).toBeVisible();
});
