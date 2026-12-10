/**
 * The day calendar's time axis: one label on each hour's line, with a tick joining the two. Pure, so it is unit tested.
 */

/** Where one hour's label sits on the axis. */
export interface HourMark {
  /** Minutes after local midnight: the hour the label names. */
  minute: number;
  /** The hour's line, in px from the top of the timeline. */
  top: number;
  /**
   * How the label sits on its line. `line` centres it there. The first and last lines are the timeline's own edges, so
   * their labels sit just inside instead of half under the column heads or past the bottom: `below` and `above`.
   */
  placement: "line" | "below" | "above";
  /** Whether a tick joins the label to its line; the edges need none, since the grid's own border is there. */
  tick: boolean;
}

/** The label's line height, in px; it decides where an edge label's middle is. Kept in step with `.timeLabel`. */
export const HOUR_LABEL_PX = 14;
/** The gap between an edge label and the edge, in px. */
export const EDGE_INSET_PX = 2;
/** How near, in px, the current time tag's middle may come to a label's before the label gives way to it. */
export const TAG_CLEARANCE_PX = 15;

/**
 * One mark per hour line from `timelineStart` to `timelineEnd`, both on the hour, leaving out a label the current time
 * tag at `nowTop` would cover. A null `nowTop` means no tag is drawn, and every label shows.
 */
export function hourMarks(timelineStart: number, timelineEnd: number, hourPx: number, nowTop: number | null): HourMark[] {
  if (timelineStart % 60 !== 0 || timelineEnd % 60 !== 0) throw new Error("The timeline starts and ends on the hour");
  if (timelineEnd <= timelineStart) throw new Error("The timeline ends after it starts");
  if (!(hourPx > 0)) throw new Error("An hour is taller than nothing");
  const count = (timelineEnd - timelineStart) / 60;
  const marks: HourMark[] = [];
  for (let index = 0; index <= count; index += 1) {
    const top = index * hourPx;
    const placement = index === 0 ? "below" : index === count ? "above" : "line";
    const middle = placement === "below" ? top + EDGE_INSET_PX + HOUR_LABEL_PX / 2
      : placement === "above" ? top - EDGE_INSET_PX - HOUR_LABEL_PX / 2
        : top;
    if (nowTop !== null && Math.abs(middle - nowTop) < TAG_CLEARANCE_PX) continue;
    marks.push({ minute: timelineStart + index * 60, top, placement, tick: placement === "line" });
  }
  return marks;
}
