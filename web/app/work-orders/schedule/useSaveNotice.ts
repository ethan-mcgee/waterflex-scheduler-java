"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { placementUndone, type PlacementSaved } from "@/lib/contracts";
import { postJson, RequestError, type PlacementSubject } from "./usePlacement";

/** How long the note after a save stays in the corner, with its countdown bar. Ctrl+Z still undoes after it goes. */
export const TOAST_MS = 5_000;
/** The portal refuses an undo after ten minutes, so Ctrl+Z stops offering one then too. */
const UNDO_KEPT_MS = 10 * 60_000;

/**
 * The note in the corner. `undoId` is the save it can undo, or null for a note with nothing to undo (a booking, a
 * follow-up, an undo's own result). An error stays until it is closed; every other note, a warning too, goes after
 * `TOAST_MS`.
 */
export interface SaveToastState { id: number; message: string; tone: "saved" | "warning" | "error"; undoId: string | null }

/** The last save that can still be undone, and what to say once it is. */
interface LastSave { undoId: string; undone: string; undoing: boolean }

/*
 * Every note is one short line: who it is about and what happened. The panel already said the detail before the save.
 */

/** "Maria Lopez's appointment", as the note names the visit. */
const appointmentOf = (customerName: string) => `${customerName}'s appointment`;

/** What the note says after a save, by what the save did to the customer's promise. */
export function savedMessage(kind: PlacementSaved["kind"], customerName: string): { message: string; undone: string } {
  const visit = appointmentOf(customerName);
  if (kind === "NEW") return { message: `${visit} has been scheduled.`, undone: `${visit} has been unscheduled.` };
  const undone = `${visit} has been moved back.`;
  // The promise changed: the dispatcher acknowledged it before saving, and the customer still has to hear about it.
  if (kind === "CHANGES_PROMISE") return { message: `${visit} has been moved. Notify the customer.`, undone };
  return { message: `${visit} has been moved.`, undone };
}

/** Why an undo was refused, in one short line, by the portal's status for it. */
export function undoRefusal(error: unknown): string {
  if (error instanceof RequestError) {
    if (error.status === 409) return "Can't undo: the schedule changed. Move it back by hand.";
    if (error.status === 410 || error.status === 404) return "This move can no longer be undone.";
  }
  return "Couldn't undo. Try again.";
}

/**
 * The note after a save and the undo it offers. The note shows for five seconds; the undo stays for as long as the
 * portal allows it, by the note's button while it shows and by Ctrl+Z after. `onChanged` runs after a save or undo
 * changed the schedule, so the page reloads its visits and knows the change was its own.
 */
export function useSaveNotice(metroId: string, onChanged: () => void) {
  const [toast, setToast] = useState<SaveToastState | null>(null);
  const [lastSave, setLastSave] = useState<LastSave | null>(null);
  const nextId = useRef(0);
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; }, [onChanged]);

  const show = useCallback((message: string, tone: SaveToastState["tone"], undoId: string | null) => {
    nextId.current += 1;
    setToast({ id: nextId.current, message, tone, undoId });
  }, []);

  // Every note but an error goes after five seconds; a newer note starts its own five.
  const shownId = toast !== null && toast.tone !== "error" ? toast.id : null;
  useEffect(() => {
    if (shownId === null) return;
    const timer = setTimeout(() => setToast(current => current !== null && current.id === shownId ? null : current), TOAST_MS);
    return () => clearTimeout(timer);
  }, [shownId]);

  // The undo goes when the portal would refuse it anyway.
  const keptId = lastSave?.undoId ?? null;
  useEffect(() => {
    if (keptId === null) return;
    const timer = setTimeout(() => setLastSave(current => current !== null && current.undoId === keptId ? null : current), UNDO_KEPT_MS);
    return () => clearTimeout(timer);
  }, [keptId]);

  /** A save went through: say so, and keep its undo. */
  const saved = useCallback((result: PlacementSaved, subject: PlacementSubject) => {
    const { message, undone } = savedMessage(result.kind, subject.customerName);
    setLastSave({ undoId: result.undoId, undone, undoing: false });
    show(message, "saved", result.undoId);
    changed.current();
  }, [show]);

  /** A note with nothing to undo, such as a booking. The last save's undo stays. */
  const announce = useCallback((message: string) => show(message, "saved", null), [show]);

  /** Puts back what the last save replaced. The portal refuses if anything on those days changed since. */
  const undo = useCallback(() => {
    if (lastSave === null || lastSave.undoing) return;
    const { undoId, undone } = lastSave;
    setLastSave({ ...lastSave, undoing: true });
    postJson("/api/schedule/placement/undo", { metroId, undoId }, placementUndone)
      .then(() => {
        setLastSave(current => current !== null && current.undoId === undoId ? null : current);
        show(undone, "saved", null);
        changed.current();
      })
      .catch((error: unknown) => {
        setLastSave(current => current !== null && current.undoId === undoId ? { ...current, undoing: false } : current);
        show(undoRefusal(error), "error", null);
      });
  }, [lastSave, metroId, show]);

  /** Closes the note. The last save can still be undone with Ctrl+Z. */
  const dismiss = useCallback(() => setToast(null), []);

  return {
    toast, undo, saved, announce, dismiss,
    /** The note's Undo button shows only while the note is about the save that can still be undone. */
    toastUndoable: toast !== null && toast.undoId !== null && lastSave !== null && lastSave.undoId === toast.undoId,
    /** True while Ctrl+Z has a save to undo. */
    canUndo: lastSave !== null && !lastSave.undoing,
    undoing: lastSave !== null && lastSave.undoing,
  };
}
