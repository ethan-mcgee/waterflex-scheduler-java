/** The foldable side panels: the schedule map's Routes panel, the calendar's Unassigned column and the dispatch board's changes. */
export type FoldPanel = "routes" | "unassigned" | "changes";

/**
 * The views a fold is remembered for, each on its own: the schedule's (Dual starts both panels folded for room) and the
 * dispatch board.
 */
export type FoldView = "day" | "map" | "dual" | "board";

/** A panel's remembered state. */
export type PanelFold = "open" | "folded";

/** The browser storage key a panel's fold is remembered under, for one view. */
export function panelFoldKey(panel: FoldPanel, view: FoldView): string {
  return view === "board" ? `waterflex.dispatch.fold.${panel}` : `waterflex.schedule.fold.${panel}.${view}`;
}

/**
 * A stored fold, or null when nothing valid is stored: never stored, cleared, or written by something else. Null means
 * the view's own default applies.
 */
export function parsePanelFold(raw: string | null): PanelFold | null {
  return raw === "open" || raw === "folded" ? raw : null;
}

/** Whether the panel shows open: the user's last choice for this view, else the view's default. */
export function panelOpen(stored: PanelFold | null, openByDefault: boolean): boolean {
  return stored === null ? openByDefault : stored === "open";
}
