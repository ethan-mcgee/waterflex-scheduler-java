import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Where an element on the schedule's day calendar has come to rest, for a test about to press or point at it.
 *
 * The day grid draws at a default hour height on the server, then fits its hours to the window once hydrated, and fits
 * again when anything above it changes height (such as a notice that arrives after a fetch). A box read straight after
 * `page.goto` can be one the element has already left, so a press there lands on nothing. This waits until the grid
 * has fitted itself, which also means its handlers are attached, then until the day's drive times have been answered,
 * since a notice that they are unavailable pushes the grid down, and then until two reads a moment apart agree.
 */
export async function settledBox(page: Page, locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  await expect(page.locator('[data-schedule-view="day"]')).toHaveAttribute("data-hour-fitted", "true");
  await expect(page.locator('[data-drive="loading"]')).toHaveCount(0);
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
