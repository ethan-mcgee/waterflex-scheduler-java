import { expect, type Locator, type Page } from "./portalTest";

/**
 * Where an element on the schedule's day calendar has come to rest, for a test about to press or point at it.
 *
 * The day grid draws at a default hour height on the server, fits its hours to the window once hydrated, and fits again
 * when the space it is given changes, as when a move's check opens above it. A box read before then is one the element
 * is about to leave, so pointing there lands on nothing. This waits until the grid has fitted itself, and then until two
 * reads a moment apart agree. A plain `click` needs none of this: the grid takes no press until it has fitted.
 */
export async function settledBox(page: Page, locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  await expect(page.locator('[data-schedule-view="day"]')).toHaveAttribute("data-hour-fitted", "true");
  let last = null as Awaited<ReturnType<Locator["boundingBox"]>>;
  await expect.poll(async () => {
    const box = await locator.boundingBox();
    const same = box !== null && last !== null && box.x === last.x && box.y === last.y && box.width === last.width && box.height === last.height;
    last = box;
    return same;
  }, { message: "The element's box keeps moving or is not on screen", intervals: [100] }).toBe(true);
  if (last === null) throw new Error("The element is not on screen");
  return last;
}

/** The day the test schedules draw starts with their technicians' 8 AM shifts. */
export const DAY_START_MINUTE = 8 * 60;

/** The hour height the day grid chose to fit its space. */
export async function hourPx(page: Page): Promise<number> {
  const value = Number(await page.locator('[data-schedule-view="day"]').getAttribute("data-hour-px"));
  if (!Number.isFinite(value) || value <= 0) throw new Error("The day grid gives no hour height");
  return value;
}

/** Moves the pressed pointer over a technician's timeline (`cell`) at a local minute of the day. */
export async function pointAt(page: Page, cell: Locator, localMinute: number, steps = 6) {
  const target = await settledBox(page, cell);
  await page.mouse.move(target.x + target.width / 2, target.y + ((localMinute - DAY_START_MINUTE) / 60) * await hourPx(page), { steps });
}

/** Picks something up with the mouse and holds it over a technician's timeline at a local minute of the day. */
export async function dragOver(page: Page, from: Locator, cell: Locator, localMinute: number) {
  const source = await settledBox(page, from);
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await pointAt(page, cell, localMinute, 12);
}

/** A real mouse drag onto a technician's timeline at a local minute of the day. */
export async function dragTo(page: Page, from: Locator, cell: Locator, localMinute: number) {
  await dragOver(page, from, cell, localMinute);
  await page.mouse.up();
}
