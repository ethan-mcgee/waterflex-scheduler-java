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

export function syncDraft<D>(base: D, draft: D, latest: D | null): DraftSync {
  if (latest === null) return "removed";
  if (sameDraft(latest, base)) return "same";
  if (sameDraft(draft, latest) || sameDraft(draft, base)) return "follow";
  return "conflict";
}
