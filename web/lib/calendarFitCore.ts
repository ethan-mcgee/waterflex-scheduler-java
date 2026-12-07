/** The hour height the day calendar draws before it has measured its space. */
export const DEFAULT_HOUR_PX = 64;

/** The shortest readable hour: below it the grid keeps this height and scrolls inside itself, never the page. */
export const MIN_HOUR_PX = 36;

/** The tallest hour, so a short day on a tall screen does not draw visits as towers. */
export const MAX_HOUR_PX = 160;

/**
 * The whole-pixel hour height that fits `hourSpan` hours into `availablePx` of grid under the column heads, within the
 * readable range. Null when the grid has not been laid out (hidden, or not measured yet), so the caller keeps what it
 * has rather than drawing from a made-up size.
 */
export function fittedHourPx(availablePx: number, hourSpan: number): number | null {
  if (!Number.isFinite(availablePx) || !Number.isFinite(hourSpan) || availablePx <= 0 || hourSpan <= 0) return null;
  return Math.min(MAX_HOUR_PX, Math.max(MIN_HOUR_PX, Math.floor(availablePx / hourSpan)));
}

/** The shortest a visit card is drawn, so a short visit stays legible: 40 px at the default hour, less on short hours. */
export function minCardPx(hourPx: number): number {
  return Math.min(40, Math.round(hourPx * 0.625));
}
