import { keepTyped } from "@/lib/syncedDraftCore";
import type { SyncedDraft } from "@/app/portal/useSyncedDraft";

/** A tab's settings as they are typed, and the save they were opened from; a client that never saved them has neither. */
export interface Section<V> { values: V; version: number | null; savedAt: string | null }

export const CHANGED = "These settings changed elsewhere.";
export const NOT_SAVED = "The changes could not be saved. Try again.";
export const unsavedText = (count: number) => `${count} Unsaved Change${count === 1 ? "" : "s"}`;

/** After a save, a section is as the server stored it, but for what was typed while the save was on its way. */
export function keepSaved<V extends object>(draft: SyncedDraft<Section<V>>, sent: V, saved: Section<V>) {
  draft.markSaved(saved, typed => ({ ...saved, values: keepTyped(sent, typed.values, saved.values) }));
}
