"use client";

import { useId, useLayoutEffect, useRef, type FormEvent, type ReactNode } from "react";
import { Button } from "@/app/portal/ui";
import styles from "./customers.module.css";

/**
 * A window over the page. It is the browser's own modal dialog, which keeps the keyboard inside it, makes the page
 * behind it inert and gives focus back when it goes. Escape asks `onClose`, which may keep it open to ask first.
 */
export function Modal({ title, note, onClose, narrow = false, children }: { title: string; note?: ReactNode; onClose: () => void; narrow?: boolean; children: ReactNode }) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog ref={dialog} className={narrow ? `${styles.dialog} ${styles.dialogNarrow}` : styles.dialog} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <h2 id={titleId}>{title}</h2>
      {note !== undefined && <p className={styles.dialogNote}>{note}</p>}
      {children}
    </dialog>
  );
}

/** A form in a window: its fields, what went wrong, and Cancel beside its one action. */
export function ModalForm({ onSubmit, onCancel, busy, error, action, children }: {
  onSubmit: () => void; onCancel: () => void; busy: boolean; error: string | null; action: string; children: ReactNode;
}) {
  const submit = (event: FormEvent) => { event.preventDefault(); if (!busy) onSubmit(); };
  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      {children}
      {error !== null && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.formActions}>
        <Button variant="text" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? "Saving..." : action}</Button>
      </div>
    </form>
  );
}

/** Asks before a window's typed details are thrown away. */
export function QuitConfirm({ title, onStay, onQuit, stay }: { title: string; stay: string; onStay: () => void; onQuit: () => void }) {
  return (
    <Modal title={title} note="After quitting, everything you entered will be lost." onClose={onStay} narrow>
      <div className={styles.formActions}>
        <Button variant="text" onClick={onStay}>{stay}</Button>
        <Button variant="text" onClick={onQuit}>Quit</Button>
      </div>
    </Modal>
  );
}
