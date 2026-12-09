/** The hour height the day calendar draws before it has measured its space. */
export const DEFAULT_HOUR_PX = 52;

/** The shortest readable hour: below it the grid keeps this height and scrolls inside itself, never the page. */
export const MIN_HOUR_PX = 29;

/** The tallest hour, so a short day on a tall screen does not draw visits as towers. */
export const MAX_HOUR_PX = 128;

/**
 * The whole-pixel hour height that fits `hourSpan` hours into `availablePx` of grid under the column heads, within the
 * readable range. Null when the grid has not been laid out (hidden, or not measured yet), so the caller keeps what it
 * has rather than drawing from a made-up size.
 */
export function fittedHourPx(availablePx: number, hourSpan: number): number | null {
  if (!Number.isFinite(availablePx) || !Number.isFinite(hourSpan) || availablePx <= 0 || hourSpan <= 0) return null;
  return Math.min(MAX_HOUR_PX, Math.max(MIN_HOUR_PX, Math.floor(availablePx / hourSpan)));
}

/** The shortest a visit card is drawn, so a short visit stays legible: 32 px at the default hour, less on short hours. */
export function minCardPx(hourPx: number): number {
  return Math.min(32, Math.round(hourPx * 0.625));
}

/** The space a visit card leaves above and below itself, so neighbouring visits read as separate cards. */
export const CARD_INSET_PX = 2;

/** The visit card's chrome and line heights in px, which calendar.module.css draws its lines at. */
export const CARD_CHROME_PX = 8;
export const CARD_LINE_PX = 13;
export const CARD_NAME_LINE_PX = 14;

/** The description lines the agenda list's cards show, which have no height of their own. */
export const AGENDA_DESCRIPTION_LINES = 2;

/**
 * What a visit card has room for. `single`: the time and the customer on one line. `stacked`: the time (with the place
 * when `place`), the customer, then `thirdLine` when it fits (the account and reason codes, or in a shared lane the
 * reason codes alone), then `descriptionLines` whole lines of description.
 */
export type CardLayout =
  | { kind: "single" }
  | { kind: "stacked"; place: boolean; thirdLine: "account" | "codes" | null; descriptionLines: number };

/**
 * The layout for a card whose visit is drawn `bodyPx` tall, in a lane of `lanes` (1 when it has the column to itself).
 * `bodyPx` null is the agenda list, where a card is as tall as its lines.
 */
export function cardLayout(bodyPx: number | null, lanes: number): CardLayout {
  if (bodyPx === null) return { kind: "stacked", place: true, thirdLine: "account", descriptionLines: AGENDA_DESCRIPTION_LINES };
  if (!Number.isFinite(bodyPx) || !Number.isInteger(lanes) || lanes < 1) throw new Error(`A card cannot be laid out at ${bodyPx} px in ${lanes} lanes`);
  const twoLines = CARD_CHROME_PX + CARD_LINE_PX + CARD_NAME_LINE_PX;
  if (bodyPx < twoLines) return { kind: "single" };
  const threeFit = bodyPx >= twoLines + CARD_LINE_PX;
  if (lanes > 1) return { kind: "stacked", place: false, thirdLine: threeFit ? "codes" : null, descriptionLines: 0 };
  const descriptionLines = threeFit ? Math.floor((bodyPx - twoLines - CARD_LINE_PX) / CARD_LINE_PX) : 0;
  return { kind: "stacked", place: true, thirdLine: threeFit ? "account" : null, descriptionLines };
}
