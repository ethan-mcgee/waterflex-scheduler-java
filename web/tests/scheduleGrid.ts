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
