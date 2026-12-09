/**
 * The schedule's keyboard shortcuts, kept free of the DOM so they can be tested without a browser: Enter saves the
 * move being placed, Ctrl+Z (Cmd+Z on a Mac) undoes the last save.
 */

/** The parts of a key press the shortcuts read; a DOM `KeyboardEvent` has every one. */
export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
}

/** The parts of the focused element the shortcuts read; a DOM `Element` has every one. */
export interface FocusLike {
  tagName: string;
  isContentEditable: boolean;
  getAttribute(name: string): string | null;
  closest(selector: string): unknown;
}

/**
 * Where the keyboard focus is, as the shortcuts see it:
 * - `none`: nothing that takes keys itself (the page, the grid, a panel).
 * - `place`: a place or card on the schedule, or a start chip: the things clicked to stage a move.
 * - `typing`: a text field, a list box or editable text, which keep Enter and Ctrl+Z for themselves.
 * - `control`: any other button, link, checkbox or field, whose Enter is its own.
 */
export type FocusKind = "none" | "place" | "typing" | "control";

/** Elements clicked to stage a move: Enter on one of them saves rather than clicking it again. */
const PLACE = "[data-place-window], [data-option], [data-appointment-id], [data-placement-ghost]";
/** Input types whose keys are text editing; every other input (checkbox, radio, button) is a control. */
const TEXT_INPUTS = new Set(["text", "search", "email", "tel", "url", "password", "number", "date", "time", "datetime-local", "month", "week"]);

export function focusKind(focus: FocusLike | null): FocusKind {
  if (focus === null) return "none";
  const tag = focus.tagName.toLowerCase();
  if (focus.isContentEditable || tag === "textarea" || tag === "select") return "typing";
  if (tag === "input") {
    const type = (focus.getAttribute("type") ?? "text").toLowerCase();
    if (TEXT_INPUTS.has(type)) return "typing";
    // The start chips are radios under the chosen place: Enter there saves that start.
    return type === "radio" && focus.getAttribute("name") === "placement-start" ? "place" : "control";
  }
  if (focus.closest(PLACE) !== null) return "place";
  if (tag === "button" || tag === "a" || tag === "summary" || focus.closest("button, a, label, summary, [role='button']") !== null) return "control";
  return "none";
}

/** Enter, pressed once, with no modifier, not mid-composition, and not taken by a control or a text field. */
export function enterConfirms(press: KeyPress, focus: FocusKind): boolean {
  if (press.key !== "Enter" || press.repeat || press.isComposing || press.defaultPrevented) return false;
  if (press.ctrlKey || press.metaKey || press.shiftKey || press.altKey) return false;
  return focus === "none" || focus === "place";
}

/** Ctrl+Z or Cmd+Z, pressed once, outside a text field, which keeps its own undo. Shift (redo) and Alt are left alone. */
export function undoPressed(press: KeyPress, focus: FocusKind): boolean {
  if (press.key.toLowerCase() !== "z" || press.repeat || press.isComposing || press.defaultPrevented) return false;
  if (!(press.ctrlKey || press.metaKey) || press.shiftKey || press.altKey) return false;
  return focus !== "typing";
}
