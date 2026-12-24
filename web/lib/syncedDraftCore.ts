/**
 * How an open form follows data changed elsewhere (owner's rule, 2026-12-21): a form never overwrites what the user is
 * typing. `base` is the data the draft was opened from, `latest` what the page now shows (null once the record is gone).
 *
 * - `same`: nothing the form shows changed.
 * - `follow`: the form takes `latest`, because the draft is untouched, or already equals `latest` (the user's own save
 *   coming back, or the same edit made elsewhere).
 * - `conflict`: the draft was edited and `latest` differs; the draft stays and the form says the values changed.
 * - `removed`: the record is gone; the editor closes and says so.
 */
export type DraftSync = "same" | "follow" | "conflict" | "removed";

/** Drafts are plain values built by one function, so equal drafts serialize alike. */
export function sameDraft<D>(a: D, b: D): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The part of a draft that decides whether it was edited: all of it, unless the form says otherwise, as one does whose
 * choices hide fields ("32" and "32.00" may be the same value too).
 */
export type CountedDraft<D> = (draft: D) => unknown;
export const wholeDraft: CountedDraft<unknown> = draft => draft;

export function syncDraft<D>(base: D, draft: D, latest: D | null, counted: CountedDraft<D> = wholeDraft): DraftSync {
  if (latest === null) return "removed";
  if (sameDraft(latest, base)) return "same";
  const typed = counted(draft);
  if (sameDraft(typed, counted(latest)) || sameDraft(typed, counted(base))) return "follow";
  return "conflict";
}

/** Values after their own save: what was typed since the save was sent stays typed, and the rest is as it was stored. */
export function keepTyped<V extends object>(sent: V, draft: V, saved: V): V {
  const kept = { ...saved };
  for (const key in draft) if (!sameDraft(draft[key], sent[key])) kept[key] = draft[key];
  return kept;
}
