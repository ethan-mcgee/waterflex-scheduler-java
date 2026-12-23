import { test, expect, type Page } from "./portalTest";
import { INITIAL_LUNCH_RULE, lunchRuleStateResponse, sameLunchRule, type LunchRule } from "../lib/lunchBreak";
import { withDefaultClientClock } from "./clientClockFixture";

// Lunch dates turn over at the client's midnight, so the client needs a branch to have a clock.
withDefaultClientClock("Lunch break");

/**
 * The client's dated lunch rule. A change is checked against every booked day before it can be saved: applied now, it
 * starts today or tomorrow, and only when no booked day that holds today would stop holding; otherwise it applies from
 * the soonest date it breaks no booked day, the day after the last one it would break. The browser suite runs without a
 * scheduler, so the round trips below change no booked day's rule (nothing to evaluate), and the cases with affected
 * days answer the check and save in the browser.
 */

const section = (page: Page) => page.getByRole("region", { name: "Lunch Break" });
const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const lunchState = async (page: Page) => lunchRuleStateResponse.parse(await (await page.request.get("/api/clients/lunch-rule")).json());

async function cancelPending(page: Page) {
  const state = await page.request.get("/api/clients/lunch-rule");
  if (!state.ok()) return;
  for (const _change of lunchRuleStateResponse.parse(await state.json()).upcoming)
    expect((await page.request.delete("/api/clients/lunch-rule")).ok()).toBe(true);
}

/**
 * Puts the rule back. A change applied before the 6 a.m. freeze starts today and cannot be cancelled, so saving the rule
 * it replaced from today removes it.
 */
async function restore(page: Page, rule: LunchRule) {
  await cancelPending(page);
  if (!sameLunchRule((await lunchState(page)).current.rule, rule))
    expect((await page.request.put("/api/clients/lunch-rule", { data: { rule, when: "NOW" } })).ok()).toBe(true);
}

test("a change that breaks no booked day applies from the immediate date, is replaced, and is undone", async ({ page }) => {
  await cancelPending(page);
  const { today, immediateDate, current } = await lunchState(page);
  // Before the 6 a.m. freeze a change starts today and is in effect at once; after it, it waits for tomorrow.
  const pending = immediateDate > today;
  await page.goto("/settings/optimizer?tab=lunch");
  const lunch = section(page);
  // Every client starts with lunch off and the owner's example rule ready: one hour between 10:30 and 13:30, eaten
  // after a job before the drive on.
  await expect(lunch.getByLabel("Lunch break")).toHaveValue("off");
  await expect(lunch.getByLabel("Lunch Length")).toHaveValue("60");
  await expect(lunch.getByLabel("Lunch earliest start")).toHaveValue("10:30");
  await expect(lunch.getByLabel("Lunch latest end")).toHaveValue("13:30");
  await expect(lunch.getByLabel("Lunch Order")).toHaveValue("LUNCH_THEN_DRIVE");
  await expect(lunch.getByLabel("Lunch Order").locator("option")).toHaveText(["Lunch, Then Drive", "Drive, Then Lunch"]);
  await expect(lunch.getByText("In Effect")).toBeVisible();
  // The settings form no longer carries the lunch: it is dated and saved on its own.
  await expect(page.locator("form").getByLabel("Lunch break")).toHaveCount(0);
  try {
    // Checking the rule in effect finds nothing to save.
    await lunch.getByRole("button", { name: "Check Change" }).click();
    await expect(lunch.getByRole("status").filter({ hasText: "already the rule" })).toBeVisible();

    await lunch.getByLabel("Lunch break").selectOption("on");
    await lunch.getByLabel("Lunch Length").fill("45");
    await lunch.getByLabel("Lunch earliest start").fill("11:00");
    await lunch.getByLabel("Lunch latest end").fill("14:00");
    await lunch.getByLabel("Lunch Order").selectOption("DRIVE_THEN_LUNCH");
    await lunch.getByRole("button", { name: "Check Change" }).click();
    await expect(lunch.getByText("No booked day would break, so it can apply now.")).toBeVisible();
    // Nothing breaks, so the soonest safe date is the immediate one and a single button applies it.
    await expect(lunch.getByRole("button", { name: /^Apply From / })).toHaveCount(1);
    await lunch.getByRole("button", { name: `Apply From ${day(immediateDate)}` }).click();
    await expect(lunch.getByRole("status").filter({ hasText: `It applies from ${day(immediateDate)}.` })).toBeVisible();
    await page.reload();
    await expect(lunch.getByText("45 minutes between 11:00 and 14:00, drive, then lunch")).toBeVisible();
    await expect(lunch.getByText(`From ${day(immediateDate)}`, { exact: true })).toHaveCount(pending ? 1 : 0);
    if (pending) await expect(lunch.locator("dd").first()).toHaveText("Off");
    // The editor opens on the latest rule, so a second change starts from it.
    await expect(lunch.getByLabel("Lunch Order")).toHaveValue("DRIVE_THEN_LUNCH");

    // Saving again from the same date replaces that change rather than adding another.
    await lunch.getByLabel("Lunch Order").selectOption("LUNCH_THEN_DRIVE");
    await lunch.getByRole("button", { name: "Check Change" }).click();
    await lunch.getByRole("button", { name: `Apply From ${day(immediateDate)}` }).click();
    await expect(lunch.getByText("45 minutes between 11:00 and 14:00, lunch, then drive")).toBeVisible();
    await expect(lunch.getByText(/^From /)).toHaveCount(pending ? 1 : 0);

    // An edit after a check needs a new check before anything can be saved.
    await lunch.getByLabel("Lunch Length").fill("30");
    await expect(lunch.getByRole("button", { name: /^Apply From / })).toHaveCount(0);
    await expect(lunch.getByRole("button", { name: "Check Change" })).toBeVisible();

    // A window shorter than the lunch is refused by the check, and nothing changes.
    await lunch.getByLabel("Lunch latest end").fill("11:15");
    await lunch.getByRole("button", { name: "Check Change" }).click();
    await expect(lunch.getByRole("alert")).toBeVisible();

    if (pending) {
      await lunch.getByRole("button", { name: "Cancel Change" }).click();
      await expect(lunch.getByRole("status").filter({ hasText: `The change from ${day(immediateDate)} is cancelled.` })).toBeVisible();
      await expect(lunch.getByText(/^From /)).toHaveCount(0);
    }
  } finally {
    await restore(page, current.rule);
  }
});

test("a change that would break booked days lists them, and applies from the day after the last", async ({ page }) => {
  const affected = { technicianId: "tech-3", technicianName: "Riley Tran", serviceDate: "2026-12-09", reason: "NO_ROOM_FOR_LUNCH" };
  const later = { ...affected, technicianId: "tech-1", technicianName: "Sam Ortiz", serviceDate: "2026-12-11" };
  await page.route(url => url.pathname === "/api/clients/lunch-rule/check", route => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ now: { date: "2026-12-09", affected: [affected, later] }, soonest: { date: "2026-12-12" }, unchanged: false }) }));
  const saved: unknown[] = [];
  await page.route(url => url.pathname === "/api/clients/lunch-rule", route => {
    if (route.request().method() !== "PUT") return route.fallback();
    saved.push(route.request().postDataJSON());
    const rule = { ...INITIAL_LUNCH_RULE, order: "DRIVE_THEN_LUNCH" };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ today: "2026-12-08",
      current: { effectiveDate: "1900-01-01", rule: INITIAL_LUNCH_RULE }, upcoming: [{ effectiveDate: "2026-12-12", rule }], immediateDate: "2026-12-09" }) });
  });
  await page.goto("/settings/optimizer?tab=lunch");
  const lunch = section(page);
  await lunch.getByLabel("Lunch Order").selectOption("DRIVE_THEN_LUNCH");
  await lunch.getByRole("button", { name: "Check Change" }).click();
  const list = lunch.getByRole("group", { name: "Booked days that keep this change from applying before Sat, Dec 12" });
  await expect(list).toContainText("Riley Tran");
  await expect(list).toContainText("Sam Ortiz");
  await expect(list).toContainText("No Room for Lunch");
  await expect(lunch.getByRole("button", { name: "Apply From Wed, Dec 9" })).toBeDisabled();
  // From the day after the last broken day, nothing booked breaks, so it can apply from there.
  await lunch.getByRole("button", { name: "Apply From Sat, Dec 12" }).click();
  await expect(lunch.getByRole("status").filter({ hasText: "It applies from Sat, Dec 12." })).toBeVisible();
  // The page sends the date it showed, so the server refuses the save if the soonest date has moved since, and the rule
  // as it showed it, so the server refuses the save if the rule changed elsewhere.
  expect(saved).toEqual([{ rule: { ...INITIAL_LUNCH_RULE, order: "DRIVE_THEN_LUNCH" }, when: "SOONEST", date: "2026-12-12", seen: expect.any(Array) }]);
});

test("a save the server refuses for a day booked meanwhile names that day", async ({ page }) => {
  await page.route(url => url.pathname === "/api/clients/lunch-rule/check", route => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ now: { date: "2026-12-09", affected: [] }, soonest: { date: "2026-12-09" }, unchanged: false }) }));
  await page.route(url => url.pathname === "/api/clients/lunch-rule", route => route.request().method() !== "PUT" ? route.fallback()
    : route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "1 booked technician-day would not hold under this lunch rule.",
      affected: [{ technicianId: "tech-1", technicianName: "Sam Ortiz", serviceDate: "2026-12-09", reason: "NO_ROOM_FOR_LUNCH" }] }) }));
  await page.goto("/settings/optimizer?tab=lunch");
  const lunch = section(page);
  await lunch.getByLabel("Lunch Order").selectOption("DRIVE_THEN_LUNCH");
  await lunch.getByRole("button", { name: "Check Change" }).click();
  await lunch.getByRole("button", { name: "Apply From Wed, Dec 9" }).click();
  await expect(lunch.getByRole("alert")).toHaveText("1 booked technician-day would not hold under this lunch rule.");
  await expect(lunch.getByRole("group", { name: "Booked Days This Change Would Break" })).toContainText("Sam Ortiz");
  // The refusal clears the check, so the next try checks again.
  await expect(lunch.getByRole("button", { name: "Check Change" })).toBeVisible();
});
