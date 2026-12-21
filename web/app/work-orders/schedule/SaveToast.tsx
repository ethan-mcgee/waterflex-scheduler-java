"use client";

import { X } from "lucide-react";
import styles from "./calendar.module.css";
import { TOAST_MS, type SaveToastState } from "./useSaveNotice";

/**
 * The note in the bottom right after a save: what happened, an Undo while it can still be undone, and a thin bar that
 * runs down over the five seconds the note stays. A warning stays as long, in the warning colour. An error has no bar
 * and stays until it is closed. Whoever shows the note clears it after `TOAST_MS`.
 */
export default function SaveToast({ toast, undoable, undoing, onUndo, onClose }: {
  toast: SaveToastState | null; undoable: boolean; undoing: boolean; onUndo: () => void; onClose: () => void;
}) {
  return (
    <div className={styles.toastRegion}>
      {toast !== null && <div key={toast.id} className={`${styles.toast} ${toast.tone === "error" ? styles.toastError : toast.tone === "warning" ? styles.toastWarning : ""}`}
        role={toast.tone === "error" ? undefined : "status"} data-placement-saved="true" data-save-toast={toast.tone}>
        <p className={styles.toastMessage} role={toast.tone === "error" ? "alert" : undefined} title={toast.message}>{toast.message}</p>
        {undoable && <button className={styles.toastUndo} type="button" disabled={undoing} onClick={onUndo} aria-keyshortcuts="Control+Z Meta+Z">
          {undoing ? "Undoing..." : "Undo"}</button>}
        <button className={styles.toastClose} type="button" aria-label="Close" onClick={onClose}><X size={14} aria-hidden="true" /></button>
        {toast.tone !== "error" && <span className={`${styles.toastTimer} ${toast.tone === "warning" ? styles.toastTimerWarning : ""}`}
          style={{ animationDuration: `${TOAST_MS}ms` }} aria-hidden="true" data-toast-timer />}
      </div>}
    </div>
  );
}
