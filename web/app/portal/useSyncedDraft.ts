"use client";

import { useCallback, useState } from "react";
import { sameDraft, syncDraft, wholeDraft, type CountedDraft } from "@/lib/syncedDraftCore";

export interface SyncedDraft<D> {
  draft: D;
  /** The values the draft was opened from or last saved as. */
  base: D;
  /** Changes the draft from its current value. */
  setDraft: (update: (current: D) => D) => void;
  /** The user changed the draft from the values it was opened with. */
  edited: boolean;
  /** The values were changed elsewhere while the draft was edited; the draft is kept. */
  changedElsewhere: boolean;
  /** The record was removed elsewhere. */
  removed: boolean;
  /** Replaces the draft with the current values. */
  loadLatest: () => void;
  /**
   * After the user's own save, takes the values as the server stored them as both the draft and its base, so the
   * reload that follows the save matches them instead of reading as a change made elsewhere. `keep` builds the draft
   * instead, for a form that can be typed in while it saves (`keepTyped`).
   */
  markSaved: (saved: D, keep?: (draft: D) => D) => void;
}

/**
 * A form's draft that follows the page's data as it changes elsewhere (lib/syncedDraftCore.ts): untouched, it takes
 * the new values; edited, it keeps what the user typed and reports `changedElsewhere`. `latest` is the draft built from
 * the data the page now shows, or null once the record is gone; the hook is keyed by the record, so a new record
 * starts a new draft. `counted` is the part of a draft that makes it edited, for a form that can hide what was typed.
 */
export function useSyncedDraft<D>(latest: D | null, initial: D, counted: CountedDraft<D> = wholeDraft): SyncedDraft<D> {
  const [state, setState] = useState(() => ({ base: latest ?? initial, draft: latest ?? initial, seen: latest }));
  // Adjusting state while rendering, as React advises for state that follows a prop: no effect, no stale frame.
  let current = state;
  if (latest !== state.seen && (latest === null || state.seen === null || !sameDraft(latest, state.seen))) {
    const sync = syncDraft(state.base, state.draft, latest, counted);
    current = sync === "follow" && latest !== null ? { base: latest, draft: latest, seen: latest } : { ...state, seen: latest };
    setState(current);
  }
  const setDraft = useCallback((update: (value: D) => D) => {
    setState(value => ({ ...value, draft: update(value.draft) }));
  }, []);
  const loadLatest = useCallback(() => {
    setState(value => value.seen === null ? value : { base: value.seen, draft: value.seen, seen: value.seen });
  }, []);
  const markSaved = useCallback((saved: D, keep?: (draft: D) => D) => {
    setState(value => ({ ...value, base: saved, draft: keep === undefined ? saved : keep(value.draft) }));
  }, []);
  const sync = syncDraft(current.base, current.draft, current.seen, counted);
  return { draft: current.draft, base: current.base, setDraft, edited: !sameDraft(counted(current.draft), counted(current.base)), changedElsewhere: sync === "conflict",
    removed: sync === "removed", loadLatest, markSaved };
}
