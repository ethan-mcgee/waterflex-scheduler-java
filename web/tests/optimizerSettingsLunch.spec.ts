import { test, expect, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { INITIAL_LUNCH_RULE, lunchRuleStateResponse } from "../lib/lunchBreak";
import { shortDay } from "../lib/dayStripCore";
import { withDefaultClientClock } from "./clientClockFixture";
import { fill, keepLunch, openOptimizer, saveLunch } from "./optimizerPage";
import { AXIS, fakeCheck, weekdays, withoutRoom } from "./lunchCheckFake";

/**
 * The Lunch Break tab. A change is checked against every booked day before it can start: at once when every day has room
 * for it, otherwise after the last day that has none. The browser suite has no scheduler, so the round trip below changes
 * a client without booked days, and the checks that find a day in the way are answered line by line from the test.
 */

// Lunch dates turn over at the client's midnight, so the client needs a branch to have a clock.
withDefaultClientClock("Lunch break");
const prisma = createPrismaClient();
let restore: () => Promise<void>;
test.beforeEach(async () => { restore = await keepLunch(prisma); });
test.afterEach(async () => { await restore(); });
test.afterAll(async () => { await prisma.$disconnect(); });

const verify = (page: Page) => page.getByRole("button", { name: "Verify Changes" });
const dialog = (page: Page) => page.getByRole("dialog");
const bar = (page: Page) => page.locator("[data-save-bar]");
const note = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const DATES = weekdays("2026-12-24", 10), START = { kind: "start" as const, today: "2026-12-23", immediateDate: "2026-12-24", dates: DATES, axis: AXIS };
const day = (index: number, blocked = 0) => { const serviceDate = DATES[index]; if (serviceDate === undefined) throw new Error("Expected a booked day"); return { kind: "day" as const, serviceDate, blocked: withoutRoom(blocked) }; };
const days = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => day(from + index));

test("lunch is turned on, checked, started and taken back, all with the portal's own check", async ({ page }) => {
  await saveLunch(prisma, INITIAL_LUNCH_RULE);
  const state = lunchRuleStateResponse.parse(await (await page.request.get("/api/clients/lunch-rule")).json());
  // Before the 6 a.m. freeze a change starts today and is in effect at once; after it, it waits for tomorrow.
  const pending = state.immediateDate > state.today, starts = shortDay(state.immediateDate);
  await openOptimizer(page, "lunch");
  const lunch = page.getByRole("switch", { name: "Lunch Break" });
  await expect(lunch).not.toBeChecked();
  await expect(page.getByText("Off. No lunch is planned.")).toBeVisible();
  for (const label of ["Lunch Length", "Earliest Start", "Latest End"]) await expect(page.getByLabel(label)).toBeDisabled();
  for (const order of ["Lunch, Then Drive", "Drive, Then Lunch"]) await expect(page.getByRole("radio", { name: order })).toBeDisabled();
  await expect(verify(page)).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save Changes" })).toHaveCount(0);

  await lunch.click();
  await expect(bar(page)).toContainText("1 Unsaved Change");
  await fill(page, "Lunch Length", "45");
  await page.getByRole("radio", { name: "Drive, Then Lunch" }).check();
  await expect(bar(page)).toContainText("3 Unsaved Changes");
  await expect(page.getByText("Was 60 min")).toBeVisible();
  await verify(page).click();
  await expect(dialog(page).getByRole("heading", { name: `Lunch Can Start ${starts}` })).toBeVisible();
  await expect(dialog(page)).toContainText("No days are booked, so nothing is in the way.");
  // The check has saved nothing: that takes a press of its own.
  expect(await prisma.clientLunchRule.count({ where: { enabled: true } })).toBe(0);
  await dialog(page).getByRole("button", { name: `Start ${starts}` }).click();
  await expect(note(page, `The lunch change was saved. It starts ${starts}.`)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  expect(await prisma.clientLunchRule.findMany({ where: { enabled: true } })).toMatchObject([{ durationMinutes: 45, order: "DRIVE_THEN_LUNCH", earliestStartMinute: 630, latestEndMinute: 810 }]);

  await page.reload();
  await expect(lunch).toBeChecked();
  await expect(page.getByLabel("Lunch Length")).toHaveValue("45");
  await expect(verify(page)).toBeDisabled();
  if (!pending) { await expect(bar(page)).toContainText("In effect since "); return; }
  await expect(bar(page)).toContainText(`Lunch starts ${starts}. Until then, lunch is off.`);
  await page.getByRole("button", { name: "Cancel Change" }).click();
  await expect(dialog(page).getByRole("heading", { name: "The Change Can Be Cancelled" })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Cancel the Change" }).click();
  await expect(note(page, "The lunch change was cancelled.")).toBeVisible();
  await expect(lunch).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Cancel Change" })).toHaveCount(0);
  expect(await prisma.clientLunchRule.count({ where: { enabled: true } })).toBe(0);
});

test("the bar says since when a lunch is in effect, what is wrong with a new one, and Discard Changes brings the saved one back", async ({ page }) => {
  await saveLunch(prisma);
  await saveLunch(prisma, { durationMinutes: 45 }, "2026-01-14");
  await openOptimizer(page, "lunch");
  await expect(bar(page)).toContainText("In effect since 01/14/26");
  for (const [label, text, wrong] of [["Lunch Length", "10", "Lunch Length must be 15 to 180."], ["Lunch Length", "", "Lunch Length must be 15 to 180."], ["Earliest Start", "soon", "Enter times like 11:00 AM."],
    ["Latest End", "11:30 AM", "The lunch window must be at least as long as lunch."]] as const) {
    await fill(page, label, text);
    await expect(bar(page)).toContainText(wrong);
    await expect(verify(page)).toBeDisabled();
    await page.getByRole("button", { name: "Discard Changes" }).click();
    await expect(bar(page)).toContainText("In effect since 01/14/26");
  }
  await expect(page.getByLabel("Lunch Length")).toHaveValue("45");
  // The same time typed another way is no change, and what is typed before lunch is turned off is not one either.
  await fill(page, "Earliest Start", "11am");
  await expect(verify(page)).toBeDisabled();
  await fill(page, "Lunch Length", "50");
  await page.getByRole("switch", { name: "Lunch Break" }).click();
  await expect(bar(page)).toContainText("1 Unsaved Change");
  await expect(page.getByLabel("Lunch Length")).toHaveValue("45");
});

test("a check goes day by day, names who has no room, and starts the change after them", async ({ page }) => {
  await saveLunch(prisma, INITIAL_LUNCH_RULE);
  const check = await fakeCheck(page), saved: unknown[] = [];
  await page.route(url => url.pathname === "/api/clients/lunch-rule", route => {
    if (route.request().method() !== "PUT") return route.fallback();
    saved.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ today: "2026-12-23", current: { effectiveDate: "1900-01-01", rule: INITIAL_LUNCH_RULE },
      upcoming: [{ effectiveDate: "2026-12-30", rule: { ...INITIAL_LUNCH_RULE, enabled: true } }], immediateDate: "2026-12-24" }) });
  });
  await openOptimizer(page, "lunch");
  await page.getByRole("switch", { name: "Lunch Break" }).click();
  await verify(page).click();
  const progress = dialog(page).getByRole("progressbar", { name: "Booked days checked" }), list = dialog(page).getByRole("table");
  await expect(dialog(page)).toContainText("Looking up the booked days.");
  await check.say(START);
  await expect(dialog(page)).toContainText("Fitting a 60 min lunch into Thursday the 24th.");
  await check.say(day(0), day(1), day(2, 1), day(3, 2));
  await expect(dialog(page)).toContainText("Fitting a 60 min lunch into Wednesday the 30th.");
  await expect(progress).toHaveAttribute("aria-valuenow", "4");
  await expect(progress).toHaveAttribute("aria-valuemax", "10");
  await expect(list.getByRole("row", { name: "Mon, Dec 28" })).toContainText("15 of 60 min");
  await expect(list.locator("[data-technician]")).toHaveCount(3);
  await expect(dialog(page).getByRole("button", { name: /^Start/ })).toHaveCount(0);

  await check.say(...days(4, 10), { kind: "done", startDate: "2026-12-30" });
  await expect(dialog(page).getByRole("heading", { name: "Lunch Can Start Wed, Dec 30" })).toBeVisible();
  await expect(dialog(page)).toContainText("Monday the 28th and Tuesday the 29th have no room for a 60 min lunch. Booked appointments keep their times, so lunch can start after them.");
  // The lunch comes to rest on the day it can start, and the road is blue from there to the end.
  const box = async (selector: string) => { const place = await dialog(page).locator(selector).boundingBox(); if (place === null) throw new Error(`Expected ${selector} in the check`); return place; };
  await expect.poll(async () => {
    const fork = await box("svg.lucide-utensils"), start = await box("[data-state] >> nth=4"), road = await box('[role="progressbar"] > i'), lane = await box('[role="progressbar"]'), middle = start.x + start.width / 2;
    return [fork.x + fork.width / 2 - middle, road.x - middle, road.x + road.width - lane.x - lane.width].map(apart => Math.abs(Math.round(apart)));
  }).toEqual([0, 0, 0]);
  expect(saved).toEqual([]);
  await dialog(page).getByRole("button", { name: "Start Wed, Dec 30" }).click();
  await expect(note(page, "The lunch change was saved. It starts Wed, Dec 30.")).toBeVisible();
  // The page sends the date it showed and the rule as it showed it, so the server refuses a save when either has moved.
  expect(saved).toEqual([{ rule: { ...INITIAL_LUNCH_RULE, enabled: true }, when: "SOONEST", date: "2026-12-30", seen: [{ effectiveDate: "1900-01-01", rule: INITIAL_LUNCH_RULE }] }]);
  expect(await check.asked()).toEqual([{ change: "RULE", rule: { ...INITIAL_LUNCH_RULE, enabled: true }, seen: [{ effectiveDate: "1900-01-01", rule: INITIAL_LUNCH_RULE }] }]);
});

test("a check that is stopped, by its button, its X or Escape, ends there and keeps what was typed", async ({ page }) => {
  await saveLunch(prisma);
  const check = await fakeCheck(page);
  await openOptimizer(page, "lunch");
  await fill(page, "Lunch Length", "45");
  for (const stop of [() => dialog(page).getByRole("button", { name: "Stop Checking" }).click(), () => dialog(page).getByRole("button", { name: "Close" }).click(), () => page.keyboard.press("Escape")]) {
    await verify(page).click();
    await check.say(START, ...days(0, 3));
    await expect(dialog(page).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
    await stop();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => check.stopped()).toBe(true);
    await expect(page.getByLabel("Lunch Length")).toHaveValue("45");
    // The way back in is where the keyboard is.
    await expect(verify(page)).toBeFocused();
  }
  expect(await prisma.clientLunchRule.count({ where: { durationMinutes: 45 } })).toBe(0);
});

test("a check that breaks off or finds the scheduler busy says so, offers no start, and can be tried again", async ({ page }) => {
  await saveLunch(prisma);
  const check = await fakeCheck(page);
  await openOptimizer(page, "lunch");
  await fill(page, "Lunch Length", "45");
  await verify(page).click();
  await check.say(START, ...days(0, 4));
  await expect(dialog(page).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "4");
  await check.breakOff();
  await expect(dialog(page).getByRole("heading", { name: "The Check Did Not Finish" })).toBeVisible();
  await expect(dialog(page)).toContainText("The check stopped before it was done. Nothing was saved. Try again shortly.");
  await expect(dialog(page).getByRole("button", { name: /^Start/ })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Check Again" }).click();
  await check.say(START, day(0), { kind: "refused", message: "The scheduler is busy.", busy: true });
  await expect(dialog(page)).toContainText("The scheduler is busy, so the check stopped early. Nothing was saved. Try again shortly.");
  await dialog(page).getByRole("button", { name: "Check Again" }).click();
  await check.say(START, ...days(0, 10), { kind: "done", startDate: "2026-12-24" });
  await expect(dialog(page).getByRole("heading", { name: "New Lunch Can Start Thu, Dec 24" })).toBeVisible();
  await expect(dialog(page)).toContainText("Every booked day has room for it. Today's routes were set at 6 AM, so it can start tomorrow, Thursday the 24th.");
  expect(await check.asked()).toHaveLength(3);
});

test("a start the portal refuses because the schedule moved asks for a new check; one that fails can be pressed again", async ({ page }) => {
  await saveLunch(prisma);
  const check = await fakeCheck(page);
  let status = 500;
  await page.route(url => url.pathname === "/api/clients/lunch-rule", route => route.request().method() !== "PUT" ? route.fallback()
    : route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ error: "The booked days changed." }) }));
  await openOptimizer(page, "lunch");
  await fill(page, "Lunch Length", "45");
  await verify(page).click();
  await check.say(START, ...days(0, 10), { kind: "done", startDate: "2026-12-24" });
  const start = dialog(page).getByRole("button", { name: "Start Thu, Dec 24" });
  await start.click();
  await expect(dialog(page).getByRole("alert")).toHaveText("The change could not be saved. Try again.");
  status = 409;
  await start.click();
  await expect(dialog(page).getByRole("heading", { name: "The Schedule Changed" })).toBeVisible();
  await expect(start).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Check Again" }).click();
  await check.say(START, ...days(0, 9), day(9, 1), { kind: "done", startDate: "2027-01-07" });
  await expect(dialog(page).getByRole("button", { name: "Start Thu, Jan 7" })).toBeVisible();
});

test("a lunch changed elsewhere ends an open check and never writes over what was typed", async ({ page }) => {
  await saveLunch(prisma);
  const check = await fakeCheck(page);
  await openOptimizer(page, "lunch");
  await saveLunch(prisma, { latestEndMinute: 840 });
  await expect(page.getByLabel("Latest End")).toHaveValue("2:00 PM", { timeout: 5_000 });
  await fill(page, "Lunch Length", "45");
  await verify(page).click();
  await check.say(START, ...days(0, 10), { kind: "done", startDate: "2026-12-24" });
  await expect(dialog(page).getByRole("button", { name: "Start Thu, Dec 24" })).toBeVisible();
  await saveLunch(prisma, { durationMinutes: 20 });
  await expect(dialog(page).getByRole("heading", { name: "The Lunch Break Changed" })).toBeVisible({ timeout: 5_000 });
  await expect(dialog(page).getByRole("button", { name: /^Start|^Check Again/ })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Close" }).last().click();
  await expect(bar(page)).toContainText("The lunch break changed elsewhere.");
  await expect(page.getByLabel("Lunch Length")).toHaveValue("45");
  await expect(verify(page)).toBeDisabled();
  await page.getByRole("button", { name: "Load Their Changes" }).click();
  await expect(page.getByLabel("Lunch Length")).toHaveValue("20");
});

test("a change that waits can only be cancelled once every booked day has room for the lunch before it", async ({ page }) => {
  await saveLunch(prisma);
  await saveLunch(prisma, { durationMinutes: 45 }, "2098-01-06");
  await saveLunch(prisma, { enabled: false }, "2099-01-05");
  const check = await fakeCheck(page);
  await openOptimizer(page, "lunch");
  // With several changes waiting, the bar names the last: the one Cancel Change takes back.
  await expect(bar(page)).toContainText("Lunch stops Mon, Jan 5. Until then, today's lunch stays.");
  await page.getByRole("button", { name: "Cancel Change" }).click();
  await check.say(START, ...days(0, 9), day(9, 4), { kind: "done", startDate: "2027-01-07" });
  await expect(dialog(page).getByRole("heading", { name: "The Change Can't Be Cancelled Yet" })).toBeVisible();
  await expect(dialog(page)).toContainText("4 technicians have no room for the lunch before it on Wednesday the 6th.");
  await expect(dialog(page).getByRole("button", { name: "Cancel the Change" })).toHaveCount(0);
  expect(await check.asked()).toMatchObject([{ change: "CANCEL" }]);
  await dialog(page).getByRole("button", { name: "Close" }).last().click();
  expect(await prisma.clientLunchRule.count({ where: { enabled: false } })).toBe(1);
});

test("twenty booked days pass fifteen at a time, a red day leads to its technicians, and a day that cannot be drawn gives only its reason", async ({ page }) => {
  await saveLunch(prisma);
  const check = await fakeCheck(page), dates = weekdays("2026-12-24", 20), shown = dialog(page).locator("[data-state]:not([data-out])");
  await openOptimizer(page, "lunch");
  await fill(page, "Lunch Length", "45");
  await verify(page).click();
  await check.say({ ...START, dates });
  await expect(shown).toHaveCount(15);
  await expect(shown.first()).toContainText("24");
  const blocked = (index: number) => index === 3 || index === 12 ? withoutRoom(6) : index === 11 ? withoutRoom(1, 2).map(each => ({ ...each, line: null }))
    : index === 13 ? withoutRoom(1, 3).map(each => ({ ...each, reason: "PLANNED_STARTS_NOT_KEPT" as const, line: null })) : [];
  await check.say(...dates.map((serviceDate, index) => ({ kind: "day" as const, serviceDate, blocked: blocked(index) })), { kind: "done", startDate: "2027-01-13" });
  await expect(dialog(page).getByRole("button", { name: "Start Wed, Jan 13" })).toBeVisible();
  await expect(shown).toHaveCount(15);
  await expect(shown.first()).toContainText("31");
  const list = dialog(page).getByRole("table"), without = list.locator("[data-day='2027-01-08'] [data-technician]");
  await expect(without).toContainText("No Room for Lunch");
  await expect(without).not.toContainText("min");
  await expect(list.locator("[data-day='2027-01-11'] [data-technician]")).toHaveCount(6);
  // The list opens on its last days; a red day brings its own technicians into sight.
  const first = list.locator("[data-day='2027-01-08'] [data-technician]").first();
  await dialog(page).getByRole("button", { name: "Show Fri, Jan 8" }).click();
  await expect(first).toBeInViewport({ ratio: 1 });
});

test("the switch and the check work with the keyboard and by sliding, and the keyboard keeps its place in the window", async ({ page }) => {
  await saveLunch(prisma);
  const check = await fakeCheck(page), lunch = page.getByRole("switch", { name: "Lunch Break" });
  await openOptimizer(page, "lunch");
  await lunch.focus();
  await page.keyboard.press("Space");
  await expect(lunch).not.toBeChecked();
  await page.keyboard.press("Enter");
  await expect(lunch).toBeChecked();
  const box = await lunch.boundingBox();
  if (box === null) throw new Error("Expected the switch");
  const slide = async (from: number, to: number) => { await page.mouse.move(box.x + from, box.y + 12); await page.mouse.down(); await page.mouse.move(box.x + to, box.y + 12, { steps: 4 }); await page.mouse.up(); };
  await slide(30, 10);
  await expect(lunch).not.toBeChecked();
  // Slid less than halfway, it goes back; and a press after a slide is a press.
  await slide(10, 16);
  await expect(lunch).not.toBeChecked();
  await lunch.click();
  await expect(lunch).toBeChecked();
  await lunch.click();
  await expect(lunch).not.toBeChecked();

  await verify(page).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("button", { name: "Stop Checking" })).toBeFocused();
  await check.say(START, ...days(0, 9), day(9, 6), { kind: "done", startDate: "2027-01-07" });
  await expect(dialog(page).getByRole("heading", { name: "Lunch Can Stop Thu, Jan 7" })).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Keep Editing" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(verify(page)).toBeFocused();
});

test("nothing on the tab or in its check moves for someone who asked for less motion", async ({ page }) => {
  await saveLunch(prisma);
  const check = await fakeCheck(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openOptimizer(page, "lunch");
  const moving = () => page.evaluate(() => document.getAnimations().map(animation => animation.effect instanceof KeyframeEffect ? animation.effect.target?.className ?? "" : ""));
  await page.getByRole("switch", { name: "Lunch Break" }).click();
  expect(await moving()).toEqual([]);
  await page.getByRole("switch", { name: "Lunch Break" }).click();
  await fill(page, "Lunch Length", "45");
  expect(await moving()).toEqual([]);
  await verify(page).click();
  await check.say(START, ...days(0, 9), day(9, 2), { kind: "done", startDate: "2027-01-07" });
  await expect(dialog(page).getByRole("button", { name: "Start Thu, Jan 7" })).toBeVisible();
  expect(await moving()).toEqual([]);
});
