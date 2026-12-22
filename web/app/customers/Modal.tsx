"use client";

import { useId, useLayoutEffect, useRef, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/app/portal/ui";
import styles from "./customers.module.css";

const SIZES = { narrow: styles.dialogNarrow, wide: styles.dialogWide, full: styles.dialogFull, drawer: styles.dialogDrawer };

/**
 * A window over the page. It is the browser's own modal dialog, which keeps the keyboard inside it, makes the page
 * behind it inert and gives focus back when it goes. Escape asks `onClose`, which may keep it open to ask first.
 * It is drawn on the portal's frame, which has the colors, so it looks the same from whichever header or card opened it.
 */
export function Modal({ title, note, onClose, size, children }: { title: string; note?: ReactNode; onClose: () => void; size?: keyof typeof SIZES; children: ReactNode }) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className={size === undefined ? styles.dialog : `${styles.dialog} ${SIZES[size]}`} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <h2 id={titleId}>{title}</h2>
      {note !== undefined && <p className={styles.dialogNote}>{note}</p>}
      {children}
    </dialog>, document.querySelector("[data-portal-frame]") ?? document.body);
}

/**
 * A form in a window: its fields, what went wrong, and Cancel beside its one action. The action waits until `ready`, when
 * every required field is filled; `summary` stands at its left and says what is still needed or what will be saved.
 */
export function ModalForm({ onSubmit, onCancel, busy, error, action, ready = true, summary, cancel = "Cancel", children }: {
  onSubmit: () => void; onCancel: () => void; busy: boolean; error: string | null; action: string; ready?: boolean; summary?: ReactNode; cancel?: string; children: ReactNode;
}) {
  const submit = (event: FormEvent) => { event.preventDefault(); if (!busy && ready) onSubmit(); };
  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      {children}
      {error !== null && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.formActions}>
        {summary !== undefined && <p className={styles.formSummary}>{summary}</p>}
        <Button variant="text" onClick={onCancel} disabled={busy}>{cancel}</Button>
        <Button type="submit" disabled={busy || !ready}>{busy ? "Saving..." : action}</Button>
      </div>
    </form>
  );
}

/** Asks before something is lost: `stay` backs out, `go` goes ahead. */
export function Confirm({ title, note, stay, go, onStay, onGo, busy = false, error = null }: { title: string; note: ReactNode; stay: string; go: string; onStay: () => void; onGo: () => void; busy?: boolean; error?: string | null }) {
  return (
    <Modal title={title} note={note} onClose={onStay} size="narrow">
      {error !== null && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.formActions}>
        <Button variant="text" onClick={onStay} disabled={busy}>{stay}</Button>
        <Button variant="text" onClick={onGo} disabled={busy}>{go}</Button>
      </div>
    </Modal>
  );
}

/** Asks before a window's typed details are thrown away; `what` names the window's work, such as "adding this task". */
export function QuitConfirm({ what, onStay, onQuit, stay }: { what: string; stay: string; onStay: () => void; onQuit: () => void }) {
  return <Confirm title={`Are you sure you want to quit ${what}?`} note="After quitting, all the details you entered will be lost." stay={stay} go="Quit" onStay={onStay} onGo={onQuit} />;
}
