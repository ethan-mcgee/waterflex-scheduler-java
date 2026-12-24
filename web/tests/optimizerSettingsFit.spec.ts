import { test, expect, type Page } from "./portalTest";
import { createPrismaClient } from "../lib/portalDatabase";
import { withDefaultClientClock } from "./clientClockFixture";
import { covered, cutOff, fill, keepLunch, keepSettings, NO_SCROLL, openOptimizer, saveBooking, saveLunch, saveRouting, scrolls, widerText } from "./optimizerPage";
import { AXIS, fakeCheck, weekdays, withoutRoom } from "./lunchCheckFake";
import { nights, NO_ONE_WORKS, WAS_BUSY } from "./overnightRuns";

// Booking, Routing and Costs and Lunch Break fit the window at every common size (owner's rule, 2026-12-23): no choice on them adds a
// scroll bar, cuts a text off or moves anything, and the calendar takes the height that is left.

// Lunch dates turn over at the client's midnight, so the client needs a branch to have a clock.
withDefaultClientClock("Optimizer fit");
const prisma = createPrismaClient();
let restore: () => Promise<void>, restoreLunch: () => Promise<void>;
test.beforeEach(async () => { restore = await keepSettings(prisma); restoreLunch = await keepLunch(prisma); });
test.afterEach(async () => { await restoreLunch(); await restore(); });
test.afterAll(async () => { await prisma.$disconnect(); });

// The first is the smallest window the page fits.
const SIZES = [[1280, 720], [1366, 768], [1440, 900], [1512, 792], [1920, 1080], [2560, 1440]] as const;

/**
 * Where everything on the Booking tab stands, to a hundredth of a pixel. A fixed horizon has one field of its own and a
 * dynamic one three, so of the fields in that row only the first is in both.
 */
const places = (page: Page) => page.evaluate(() => {
  const boxes = (selector: string) => [...document.querySelectorAll(`main ${selector}`)].filter(part => part.checkVisibility()).map(part => {
    const { x, y, width, height } = part.getBoundingClientRect();
    return [x, y, width, height].map(value => Math.round(value * 100) / 100);
  });
  // Discard Changes comes and goes beside it, so only the last button's place is compared.
  return { tabs: boxes("[role=tab]"), sections: boxes("section"), heads: boxes("h2"), info: boxes("button[popovertarget]"), frames: boxes("[role=group]"), titles: boxes("h3"),
    leads: boxes("[role=group] p"), cards: boxes("[role=radiogroup] > label"), names: boxes("[role=radiogroup] strong"), key: boxes("ul > li"), fields: boxes("[data-field]").slice(0, 4),
    offers: boxes("[data-offers]"), calendar: boxes("[data-example-calendar]"), weeks: boxes("[data-example-calendar] [role=row]"), days: boxes("[data-example-calendar] [role=cell]"),
    bar: boxes("[data-save-bar]"), save: boxes("[data-save-bar] button").slice(-1) };
});

const horizon = (page: Page, mode: "Fixed" | "Dynamic") => page.getByRole("radio", { name: mode }).check();

test("choosing 1 to 4 offers and going from fixed to dynamic moves nothing and never scrolls, at any common window size", async ({ page }) => {
  for (const bookingHorizonWeekdays of [10, 15]) {
    await saveBooking(prisma, { bookingHorizonWeekdays });
    for (const [width, height] of SIZES) {
      const at = `${width}x${height}, ${bookingHorizonWeekdays} weekdays`;
      await page.setViewportSize({ width, height });
      await openOptimizer(page);
      await expect(page.locator("[data-example-calendar]")).toBeVisible();
      const saved = await places(page), savedWider = await widerText(page, () => places(page));
      expect(saved.weeks.length, at).toBeGreaterThan(3);
      for (const offers of ["1", "2", "3", "4"]) {
        await page.getByLabel("Offers per Search").selectOption(offers);
        for (const mode of ["Dynamic", "Fixed"] as const) {
          await horizon(page, mode);
          const state = `${at}, ${offers} offers, ${mode}`;
          expect(await scrolls(page), state).toEqual(NO_SCROLL);
          expect(await cutOff(page), state).toEqual([]);
          expect(await widerText(page, () => scrolls(page)), `${state}, wider text`).toEqual(NO_SCROLL);
          expect(await places(page), state).toEqual(saved);
          expect(await widerText(page, () => places(page)), `${state}, wider text`).toEqual(savedWider);
        }
      }
      await horizon(page, "Dynamic");
      await page.screenshot({ path: test.info().outputPath(`booking-${width}x${height}-${bookingHorizonWeekdays}.png`) });
      // On a laptop the bar ends the page 16 px above the window's foot, and the calendar has what is left: a week is never too short to read.
      const bar = await page.locator("[data-save-bar]").boundingBox(), week = await page.locator("[data-example-calendar] [role=row]").nth(1).boundingBox();
      if (bar === null || week === null) throw new Error("Expected the save bar and a week");
      if (height <= 1080) expect(Math.abs(bar.y + bar.height + 16 - height), at).toBeLessThanOrEqual(1);
      expect(week.height, at).toBeGreaterThanOrEqual(bookingHorizonWeekdays === 15 ? 42 : 60);
    }
  }
});

test("the notes on changed fields, a problem and a change made elsewhere take no room either", async ({ page }) => {
  await saveBooking(prisma, { horizonMode: "DYNAMIC" });
  for (const [width, height] of [[1280, 720], [1512, 792]] as const) {
    await page.setViewportSize({ width, height });
    await openOptimizer(page);
    const saved = await places(page), savedWider = await widerText(page, () => places(page)), at = `${width}x${height}`;
    const still = async () => {
      expect(await places(page), at).toEqual(saved);
      expect(await widerText(page, () => places(page)), `${at}, wider text`).toEqual(savedWider);
    };
    await page.getByLabel("Arrival Window").selectOption("8");
    await page.getByLabel("Window Threshold").fill("1000");
    await page.getByLabel("Weekdays Added").fill("1");
    await page.getByLabel("Booked Out At").fill("100");
    await expect(page.getByText("Was 2 weekdays")).toBeVisible();
    expect(await cutOff(page), at).toEqual([]);
    expect(await covered(page), at).toEqual([]);
    await still();
    await page.getByLabel("Booked Out At").fill("5");
    await expect(page.getByText("Booked Out At must be 50 to 100.")).toBeVisible();
    await still();
    await saveBooking(prisma, { horizonMode: "DYNAMIC", offerLimit: 2 });
    await expect(page.getByRole("button", { name: "Load Their Changes" })).toBeVisible({ timeout: 5_000 });
    expect(await cutOff(page), at).toEqual([]);
    expect(await scrolls(page), at).toEqual(NO_SCROLL);
    await still();
    await saveBooking(prisma, { horizonMode: "DYNAMIC" });
  }
});

test("the sentence over the calendar keeps to one line whatever day it names", async ({ page }) => {
  await saveBooking(prisma);
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await openOptimizer(page);
    const line = page.getByText(/^In this example, customers can book through /);
    await expect(line).toBeVisible();
    const tall = await widerText(page, () => line.evaluate(sentence => {
      const named = sentence.textContent ?? "", tallest: string[] = [];
      for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]) for (const date of ["1st", "22nd", "23rd", "28th", "30th"]) {
        sentence.textContent = named.replace(/through .*$/, `through ${day} the ${date}.`);
        if (sentence.getBoundingClientRect().height > 18) tallest.push(sentence.textContent);
      }
      sentence.textContent = named;
      return tallest;
    }));
    expect(tall, `${width}x${height}`).toEqual([]);
  }
});

test("every arrival window is written out in full beside or on its bar", async ({ page }) => {
  await saveBooking(prisma);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openOptimizer(page);
  for (const hours of ["1", "2", "3", "4", "5", "6", "7", "8"]) {
    await page.getByLabel("Arrival Window").selectOption(hours);
    expect(await cutOff(page), `${hours} hours`).toEqual([]);
    expect(await scrolls(page), `${hours} hours`).toEqual(NO_SCROLL);
  }
});

test("Routing and Costs shows its three sections without a scroll bar at any common window size, whatever they hold", async ({ page }) => {
  await saveBooking(prisma, { windowHours: 8 });
  await saveRouting(prisma);
  for (const [width, height] of SIZES) {
    const at = `${width}x${height}`;
    await page.setViewportSize({ width, height });
    await openOptimizer(page, "routing");
    expect(await cutOff(page), at).toEqual([]);
    expect(await scrolls(page), at).toEqual(NO_SCROLL);
    // Every field changed, to values as long as a client would set.
    for (const [label, text] of [["Regular Pay", "499.99"], ["Overtime Pay", "500"], ["Mileage", "0.6725"], ["Fairness Budget", "12.25"], ["Travel Buffer", "12.25"], ["Plus per Drive", "120"],
      ["Arrival Buffer", "50"], ["At Least", "240"], ["At Most", "240"], ["Optimization Time", "200"], ["Fairness Time", "40"], ["Early Stopping", "200"]] as const) await fill(page, label, text);
    await page.getByLabel("Search Method").selectOption("TABU_KOPT_SIZE_3");
    await expect(page.getByText("13 Unsaved Changes")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`routing-${at}.png`) });
    expect(await cutOff(page), `${at}, changed`).toEqual([]);
    expect(await covered(page), `${at}, changed`).toEqual([]);
    expect(await scrolls(page), `${at}, changed`).toEqual(NO_SCROLL);
    expect(await widerText(page, () => scrolls(page)), `${at}, changed, wider text`).toEqual(NO_SCROLL);
  }
});

/** Where everything on the Lunch Break tab stands. The lines inside its two examples move with the settings; their frames do not. */
const lunchPlaces = (page: Page) => page.evaluate(() => {
  const boxes = (selector: string) => [...document.querySelectorAll(`main ${selector}`)].filter(part => part.checkVisibility()).map(part => {
    const { x, y, width, height } = part.getBoundingClientRect();
    return [x, y, width, height].map(value => Math.round(value * 100) / 100);
  });
  return { tabs: boxes("[role=tab]"), sections: boxes("section"), heads: boxes("h2"), info: boxes("button[popovertarget]"), toggle: boxes("[role=switch]"), fields: boxes("[data-field]"), cards: boxes("[role=radiogroup] > label"),
    names: boxes("[role=radiogroup] strong"), frames: boxes("[role=group]"), titles: boxes("h3"), leads: boxes("[role=group] p"), days: boxes("[data-lunch-day]"), bar: boxes("[data-save-bar]"), verify: boxes("[data-save-bar] button").slice(-1) };
});

test("Lunch Break fits every common window size, and turning lunch on, changing it and getting it wrong move nothing", async ({ page }) => {
  await saveLunch(prisma, { enabled: false, durationMinutes: 60, earliestStartMinute: 630 });
  for (const [width, height] of SIZES) {
    const at = `${width}x${height}`;
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openOptimizer(page, "lunch");
    const saved = await lunchPlaces(page), savedWider = await widerText(page, () => lunchPlaces(page));
    expect(saved.days, at).toHaveLength(2);
    const still = async (state: string) => {
      expect(await scrolls(page), `${at}, ${state}`).toEqual(NO_SCROLL);
      expect(await widerText(page, () => scrolls(page)), `${at}, ${state}, wider text`).toEqual(NO_SCROLL);
      expect(await cutOff(page), `${at}, ${state}`).toEqual([]);
      expect(await covered(page), `${at}, ${state}`).toEqual([]);
      expect(await lunchPlaces(page), `${at}, ${state}`).toEqual(saved);
      expect(await widerText(page, () => lunchPlaces(page)), `${at}, ${state}, wider text`).toEqual(savedWider);
    };
    await still("off");
    await page.getByRole("switch", { name: "Lunch Break" }).click();
    await still("on");
    await page.getByRole("radio", { name: "Drive, Then Lunch" }).check();
    await fill(page, "Lunch Length", "180");
    await fill(page, "Earliest Start", "10:15 AM");
    await fill(page, "Latest End", "12:45 PM");
    await expect(page.getByText("The lunch window must be at least as long as lunch.")).toBeVisible();
    await still("too short a window");
    await fill(page, "Latest End", "2:45 PM");
    await expect(page.getByText("5 Unsaved Changes")).toBeVisible();
    await still("everything changed");
    await page.screenshot({ path: test.info().outputPath(`lunch-${at}.png`) });
  }
});

test("the lunch examples can be read for any lunch that can be set", async ({ page }) => {
  await saveLunch(prisma);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of [[1280, 720], [1512, 792]] as const) {
    await page.setViewportSize({ width, height });
    await openOptimizer(page, "lunch");
    for (const order of ["Lunch, Then Drive", "Drive, Then Lunch"]) {
      await page.getByRole("radio", { name: order }).check();
      for (const [length, from, to] of [["15", "11:00 AM", "11:15 AM"], ["30", "11:00 AM", "11:45 AM"], ["45", "12:10 PM", "1:35 PM"], ["180", "10:00 AM", "1:00 PM"], ["60", "12:00 AM", "12:00 AM"], ["30", "6:00 AM", "8:00 PM"], ["20", "9:35 PM", "11:55 PM"]] as const) {
        await fill(page, "Lunch Length", length);
        await fill(page, "Earliest Start", from);
        await fill(page, "Latest End", to);
        const at = `${width}x${height}, ${order}, ${length} min from ${from} to ${to}`;
        await expect(page.locator("main [role=alert]"), at).toHaveCount(0);
        expect(await cutOff(page), at).toEqual([]);
        expect(await scrolls(page), at).toEqual(NO_SCROLL);
      }
    }
  }
});

test("the window that checks a lunch change fits every common window size with twenty booked days and six technicians on one of them", async ({ page }) => {
  await saveLunch(prisma);
  const check = await fakeCheck(page), dates = weekdays("2026-12-24", 20), dialog = page.getByRole("dialog");
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of SIZES) {
    const at = `${width}x${height}`;
    await page.setViewportSize({ width, height });
    await openOptimizer(page, "lunch");
    await fill(page, "Lunch Length", "180");
    await fill(page, "Latest End", "2:00 PM");
    await page.getByRole("button", { name: "Verify Changes" }).click();
    const fits = async (state: string) => {
      expect(await cutOff(page, "dialog"), `${at}, ${state}`).toEqual([]);
      const { box, hidden } = await widerText(page, () => dialog.evaluate(element => { const { left, top, right, bottom } = element.getBoundingClientRect(); return { box: { left, top, right, bottom }, hidden: element.scrollHeight - element.clientHeight }; }));
      expect(hidden, `${at}, ${state}`).toBeLessThanOrEqual(1);
      expect(box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height, `${at}, ${state}: ${JSON.stringify(box)}`).toBe(true);
    };
    await check.say({ kind: "start", today: "2026-12-23", immediateDate: "2026-12-24", dates, axis: AXIS },
      ...dates.slice(0, 13).map((serviceDate, index) => ({ kind: "day" as const, serviceDate, blocked: withoutRoom(index === 12 ? 6 : index % 5 === 3 ? 2 : 0, index) })));
    await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "13");
    await fits("checking");
    await check.say(...dates.slice(13).map(serviceDate => ({ kind: "day" as const, serviceDate, blocked: [] })), { kind: "done", startDate: "2027-01-12" });
    await expect(dialog.getByRole("button", { name: "Start Tue, Jan 12" })).toBeVisible();
    await fits("checked");
    await page.screenshot({ path: test.info().outputPath(`check-${at}.png`) });
  }
});

/** Where everything on the Overnight tab stands that is there whatever the run does. */
const nightPlaces = (page: Page) => page.evaluate(() => {
  const boxes = (selector: string) => [...document.querySelectorAll(`main ${selector}`)].filter(part => part.checkVisibility({ visibilityProperty: true })).map(part => {
    const { x, y, width, height } = part.getBoundingClientRect();
    return [x, y, width, height].map(value => Math.round(value * 100) / 100);
  });
  return { tabs: boxes("[role=tab]"), section: boxes("section"), head: boxes("h2"), frame: boxes("[role=group]"), pill: boxes("[role=switch]"), field: boxes("[data-field]"), bar: boxes("[data-save-bar]"), save: boxes("[data-save-bar] button").slice(-1) };
});

test("Overnight fits every common window size, and neither its settings nor a run that comes, goes and ends moves anything", async ({ page }) => {
  const night = await nights(prisma), days = weekdays("2026-12-24", 10), skipped = { outcome: "SKIPPED", message: NO_ONE_WORKS } as const, failed = { outcome: "FAILED", message: WAS_BUSY } as const;
  try {
    await night.worker();
    for (const [width, height] of SIZES) {
      const at = `${width}x${height}`;
      await night.clear();
      await night.schedule(120);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openOptimizer(page, "overnight");
      const saved = await nightPlaces(page), savedWider = await widerText(page, () => nightPlaces(page));
      expect(saved.frame, at).toHaveLength(1);
      const still = async (state: string) => {
        expect(await scrolls(page), `${at}, ${state}`).toEqual(NO_SCROLL);
        expect(await widerText(page, () => scrolls(page)), `${at}, ${state}, wider text`).toEqual(NO_SCROLL);
        expect(await cutOff(page), `${at}, ${state}`).toEqual([]);
        expect(await covered(page), `${at}, ${state}`).toEqual([]);
        expect(await nightPlaces(page), `${at}, ${state}`).toEqual(saved);
        expect(await widerText(page, () => nightPlaces(page)), `${at}, ${state}, wider text`).toEqual(savedWider);
      };
      await still("on");
      await fill(page, "Run Time", "25:00");
      await still("not a time");
      await page.getByRole("switch", { name: "Run Every Night" }).click();
      await still("off");
      const run = await night.run({ status: "QUEUED" });
      await expect(page.getByRole("group", { name: "Waiting to Start" })).toBeVisible();
      await still("waiting");
      await night.begin(run, days);
      await expect(page.getByText("0 of 10 days optimized")).toBeVisible();
      await night.make(run, days[0] ?? "", "IMPROVED");
      await night.make(run, days[1] ?? "", failed);
      await night.make(run, days[2] ?? "", skipped);
      await expect(page.getByText(/could not be optimized/)).toBeVisible();
      await expect(page.getByText(/was skipped/)).toBeVisible();
      await still("in progress with a day skipped and one failed");
      await night.end(run, "ABANDONED");
      await expect(page.getByRole("group", { name: "The Run Stopped Early" })).toBeVisible();
      await still("stopped early");
      await page.screenshot({ path: test.info().outputPath(`overnight-${at}.png`) });
    }
  } finally { await night.cleanup(); }
});

test("a window too small to fit scrolls down, never sideways, and still cuts nothing off", async ({ page }) => {
  await saveBooking(prisma, { horizonMode: "DYNAMIC", bookingHorizonWeekdays: 15 });
  for (const [width, height] of [[1280, 600], [1279, 800], [1000, 800], [768, 1024], [640, 900]] as const) {
    await page.setViewportSize({ width, height });
    for (const tab of ["booking", "routing", "lunch", "overnight"] as const) {
      await openOptimizer(page, tab);
      const { across, down, inside } = await scrolls(page), at = `${tab} at ${width}x${height}`;
      await page.screenshot({ path: test.info().outputPath(`${tab}-${width}x${height}.png`), fullPage: true });
      expect({ across, inside }, at).toEqual({ across: 0, inside: [] });
      // The overnight run is short enough for some of these.
      if (tab !== "overnight") expect(down, at).toBeGreaterThan(0);
      expect(await cutOff(page), at).toEqual([]);
    }
  }
});

test.describe("today's number stands in the middle of its circle", () => {
  for (const deviceScaleFactor of [1, 1.6, 2]) test(`at ${deviceScaleFactor}x`, async ({ browser }) => {
    const context = await browser.newContext({ deviceScaleFactor, viewport: { width: 1512, height: 792 } });
    try {
      const page = await context.newPage();
      await saveBooking(prisma);
      await openOptimizer(page);
      const box = await page.locator("[data-today]").boundingBox();
      if (box === null) throw new Error("Expected today on the calendar");
      const clip = { x: Math.floor(box.x) - 2, y: Math.floor(box.y) - 2, width: 27, height: 27 };
      for (const day of [1, 4, 7, 9, 10, 11, 13, 21, 24, 27, 30]) {
        // The page draws the real date, so the other days' numbers are put in the same drawing.
        await page.locator("[data-today] text").evaluate((text, number) => { text.textContent = String(number); }, day);
        const png = (await page.screenshot({ clip, animations: "disabled" })).toString("base64");
        const { across, down } = await page.evaluate(offCenter, png);
        expect(Math.abs(across / deviceScaleFactor), `${day}, sideways`).toBeLessThan(0.5);
        expect(Math.abs(down / deviceScaleFactor), `${day}, up and down`).toBeLessThan(0.5);
      }
    } finally { await context.close(); }
  });
});

/** How far the white number in a picture is from the middle of the blue circle around it, in the picture's pixels. */
async function offCenter(png: string): Promise<{ across: number; down: number }> {
  const image = new Image();
  image.src = `data:image/png;base64,${png}`;
  await image.decode();
  const canvas = document.createElement("canvas"), drawing = canvas.getContext("2d");
  if (drawing === null) throw new Error("Expected a canvas to read the picture with");
  const size = canvas.width = canvas.height = image.width;
  drawing.drawImage(image, 0, 0);
  const { data } = drawing.getImageData(0, 0, size, size), along = Array.from({ length: size }, (_, index) => index);
  // How much of a pixel the circle covers, by its red: 249 in the cell around it, 12 in the circle.
  const blue = (x: number, y: number) => Math.min(1, Math.max(0, (249 - (data[(y * size + x) * 4] ?? 249)) / 237));
  // The edges of what is drawn, to a part of a pixel by how much of the outermost ones it covers.
  const middle = (covered: number[]) => {
    const first = covered.findIndex(share => share > 0.02), last = covered.findLastIndex(share => share > 0.02);
    if (first === -1) throw new Error("Expected something drawn");
    return { at: (first + 1 - (covered[first] ?? 0) + last + (covered[last] ?? 0)) / 2, half: (last - first) / 2 };
  };
  const most = (of: (x: number, y: number) => number, column: boolean) => along.map(a => Math.max(...along.map(b => column ? of(a, b) : of(b, a))));
  const x = middle(most(blue, true)), y = middle(most(blue, false));
  const white = (px: number, py: number) => Math.hypot(px + 0.5 - x.at, py + 0.5 - y.at) > x.half - 2 ? 0 : 1 - blue(px, py);
  return { across: middle(most(white, true)).at - x.at, down: middle(most(white, false)).at - y.at };
}
