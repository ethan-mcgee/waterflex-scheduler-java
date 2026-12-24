import { MAX_LUNCH_MINUTES, MIN_LUNCH_MINUTES, type LunchOrder, type LunchRule } from "./lunchBreak";
import { formatTime12, parseTimeText } from "./timeText";

/**
 * The Lunch Break tab's settings as they are typed. While lunch is off its other settings cannot be typed in, so turning
 * it off changes that alone: the length, the window and the order stay as they were saved, ready to turn on again.
 */

export interface LunchDraft { enabled: boolean; order: LunchOrder; durationMinutes: string; earliestStart: string; latestEnd: string }
export type LunchKey = keyof LunchDraft;
const KEYS: readonly LunchKey[] = ["enabled", "durationMinutes", "earliestStart", "latestEnd", "order"];
const DAY_END = 1440;

export const ORDER_LABELS: Readonly<Record<LunchOrder, string>> = { LUNCH_THEN_DRIVE: "Lunch, Then Drive", DRIVE_THEN_LUNCH: "Drive, Then Lunch" };

export function lunchDraftOf(rule: LunchRule): LunchDraft {
  return { enabled: rule.enabled, order: rule.order, durationMinutes: String(rule.durationMinutes), earliestStart: formatTime12(rule.earliestStartMinute), latestEnd: formatTime12(rule.latestEndMinute) };
}

/** What the tab shows and saves: the draft, or the saved settings turned off. */
export function lunchInEffect(draft: LunchDraft, saved: LunchDraft): LunchDraft {
  return draft.enabled ? draft : { ...saved, enabled: false };
}

const minutesIn = (text: string) => /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
/** Midnight at the end of a window is the end of the day, not its start. */
const endMinute = (text: string) => { const minute = parseTimeText(text); return minute === 0 ? DAY_END : minute; };

/** What a setting's text counts as when drafts are compared: "11am" and "11:00 AM" are the same time. */
function counted(key: LunchKey, draft: LunchDraft): string | number | boolean {
  if (key === "durationMinutes") return minutesIn(draft.durationMinutes) ?? draft.durationMinutes.trim();
  if (key === "earliestStart") return parseTimeText(draft.earliestStart) ?? draft.earliestStart.trim();
  if (key === "latestEnd") return endMinute(draft.latestEnd) ?? draft.latestEnd.trim();
  return draft[key];
}
/** The part of a draft that counts: what was typed before lunch was turned off is never an unsaved change. */
export function countedLunch(draft: LunchDraft) {
  return (draft.enabled ? KEYS : KEYS.slice(0, 1)).map(key => [key, counted(key, draft)]);
}
export function changedLunch(draft: LunchDraft, saved: LunchDraft): LunchKey[] {
  const shown = lunchInEffect(draft, saved);
  return KEYS.filter(key => counted(key, shown) !== counted(key, saved));
}

/** The first thing wrong with the settings, and the field it is about. Lunch that is off has nothing to get wrong. */
export function lunchProblem(draft: LunchDraft): { key: LunchKey; text: string } | null {
  if (!draft.enabled) return null;
  const length = minutesIn(draft.durationMinutes), from = parseTimeText(draft.earliestStart), to = endMinute(draft.latestEnd);
  if (length === null || length < MIN_LUNCH_MINUTES || length > MAX_LUNCH_MINUTES) return { key: "durationMinutes", text: `Lunch Length must be ${MIN_LUNCH_MINUTES} to ${MAX_LUNCH_MINUTES}.` };
  if (from === null) return { key: "earliestStart", text: "Enter times like 11:00 AM." };
  if (to === null) return { key: "latestEnd", text: "Enter times like 11:00 AM." };
  if (from + length > to) return { key: "latestEnd", text: "The lunch window must be at least as long as lunch." };
  return null;
}

/** The rule the settings make, or null while something in them is wrong. */
export function lunchRuleOf(draft: LunchDraft, saved: LunchDraft): LunchRule | null {
  const shown = lunchInEffect(draft, saved), length = minutesIn(shown.durationMinutes), from = parseTimeText(shown.earliestStart), to = endMinute(shown.latestEnd);
  if (lunchProblem({ ...shown, enabled: true }) !== null || length === null || from === null || to === null) return null;
  return { enabled: shown.enabled, order: shown.order, durationMinutes: length, earliestStartMinute: from, latestEndMinute: to };
}

/** The saved value as the note under its changed field names it. */
export function lunchWasText(key: Exclude<LunchKey, "enabled">, saved: LunchDraft): string {
  return `Was ${key === "order" ? ORDER_LABELS[saved.order] : key === "durationMinutes" ? `${saved.durationMinutes} min` : saved[key]}`;
}
