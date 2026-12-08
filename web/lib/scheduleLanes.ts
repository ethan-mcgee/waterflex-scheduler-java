/** A shape drawn in a technician's column: its id and where it starts and ends, in the column's pixels. */
export interface LaneItem { id: string; top: number; bottom: number }

/** Which lane a shape takes, counted from 0, and how many lanes its group of overlapping shapes shares. */
export interface LanePlace { lane: number; lanes: number }

/**
 * Lays overlapping shapes side by side the way a calendar does: shapes that overlap, directly or through a chain of
 * others, form one group that shares the column in lanes, and each shape takes the first lane that is free at its
 * top. Back-to-back shapes therefore alternate lanes. Shapes that only touch (one ends where the next starts) do not
 * overlap. A shape that overlaps nothing gets lane 0 of 1, so it is drawn full width.
 */
export function laneLayout(items: ReadonlyArray<LaneItem>): Map<string, LanePlace> {
  const placed = new Map<string, LanePlace>();
  const ordered = [...items].sort((a, b) => a.top - b.top || b.bottom - a.bottom || a.id.localeCompare(b.id));
  let group: Array<{ id: string; lane: number }> = [];
  let laneEnds: number[] = [];
  let groupBottom = Number.NEGATIVE_INFINITY;
  const close = () => {
    for (const member of group) placed.set(member.id, { lane: member.lane, lanes: laneEnds.length });
    group = [];
    laneEnds = [];
  };
  for (const item of ordered) {
    if (item.top >= groupBottom) close();
    const free = laneEnds.findIndex(end => end <= item.top);
    const lane = free === -1 ? laneEnds.length : free;
    laneEnds[lane] = item.bottom;
    group.push({ id: item.id, lane });
    groupBottom = group.length === 1 ? item.bottom : Math.max(groupBottom, item.bottom);
  }
  close();
  return placed;
}
