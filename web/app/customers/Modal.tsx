"use client";

import { useId, useLayoutEffect, useRef, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, X } from "lucide-react";
import { Button } from "@/app/portal/ui";
import styles from "./customers.module.css";

/**
 * The design's windows. `form` is a customer's form, under a large light title. `work` is a work order's or a setting's
 * window, under a small bold title and a gray sentence. `confirm` asks one question. `drawer` stands at the page's right.
 */
const LAYOUTS = { form: undefined, work: styles.windowWork, confirm: styles.windowConfirm, drawer: styles.windowDrawer };
const SIZES = { small: styles.windowSmall, medium: styles.windowMedium, wide: styles.windowWide, full: styles.windowFull };

/**
 * A window over the page. It is the browser's own modal dialog, which keeps the keyboard inside it, makes the page
 * behind it inert and gives focus back when it goes. Escape asks `onClose`, which may keep it open to ask first.
 * It is drawn on the portal's frame, which has the colors, so it looks the same from whichever header or card opened it.
 */
export function Modal({ title, note, onClose, layout = "form", size, step, onBack, corner, children }: {
  title: ReactNode; note?: ReactNode; onClose: () => void; layout?: keyof typeof LAYOUTS; size?: keyof typeof SIZES;
  /** Where a window of several steps is, such as "2/2", and the way back to the step before. */
  step?: string; onBack?: () => void;
  /** An X at the window's top right, which asks `onClose` as Escape does; for a window without a Cancel. */
  corner?: { disabled: boolean }; children: ReactNode;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className={[styles.window, LAYOUTS[layout], size === undefined ? undefined : SIZES[size]].filter(Boolean).join(" ")} data-layout={layout} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <header className={styles.windowHead}>
        {onBack !== undefined && <button type="button" className={styles.windowBack} onClick={onBack}><ChevronLeft size={15} aria-hidden />Back</button>}
        <div><h2 id={titleId}>{title}</h2>
          {step !== undefined && <span className={styles.windowStep} aria-label={`Step ${step.replace("/", " of ")}`}>{step}</span>}
          {layout === "drawer" && <button type="button" className={styles.iconButton} aria-label="Close" onClick={onClose}><X size={16} aria-hidden /></button>}</div>
        {note !== undefined && <p>{note}</p>}
      </header>
      {children}
      {/* Last, so the window opens on its first field and not on the way out of it. */}
      {corner !== undefined && <button type="button" className={`${styles.iconButton} ${styles.windowCorner}`} aria-label="Close" disabled={corner.disabled} onClick={onClose}><X size={18} aria-hidden /></button>}
    </dialog>, document.querySelector("[data-portal-frame]") ?? document.body);
}

/** A window's last line, which stays in sight when the window scrolls: its buttons at the right, and at the left what is still needed or what will be saved. */
export function WindowFoot({ summary, children }: { summary?: ReactNode; children: ReactNode }) {
  return <footer className={styles.windowFoot}>{summary !== undefined && <p className={styles.windowSummary}>{summary}</p>}{children}</footer>;
}

/**
 * A form in a window: its fields, what went wrong, and Cancel beside its one action. The action waits until `ready`, when
 * every required field is filled. `aside` is a gray panel at the fields' right, for what the form works out.
 */
export function ModalForm({ onSubmit, onCancel, busy, error, action, stay = "Cancel", danger = false, ready = true, summary, aside, children }: {
  onSubmit: () => void; onCancel: () => void; busy: boolean; error: string | null; action: string; /** What leaving it is called, where "Cancel" would be unclear. */ stay?: string; danger?: boolean; ready?: boolean; summary?: ReactNode;
  aside?: { label: string; content: ReactNode; wide?: boolean }; children: ReactNode;
}) {
  const submit = (event: FormEvent) => { event.preventDefault(); if (!busy && ready) onSubmit(); };
  const fields = <div className={styles.form}>{children}{error !== null && <p className={styles.error} role="alert">{error}</p>}</div>;
  return (
    <form onSubmit={submit} noValidate>
      {aside === undefined ? fields : <div className={styles.windowColumns} data-wide-aside={aside.wide || undefined}>{fields}<aside aria-label={aside.label}>{aside.content}</aside></div>}
      <WindowFoot summary={summary}>
        <Button variant="text" onClick={onCancel} disabled={busy}>{stay}</Button>
        <Button type="submit" variant={danger ? "danger" : "filled"} disabled={busy || !ready}>{busy ? "Saving..." : action}</Button>
      </WindowFoot>
    </form>
  );
}

/** Asks before something is lost: `stay` backs out, `go` goes ahead. */
export function Confirm({ title, note, stay, go, onStay, onGo, busy = false, error = null }: { title: string; note: ReactNode; stay: string; go: string; onStay: () => void; onGo: () => void; busy?: boolean; error?: string | null }) {
  return (
    <Modal title={title} note={note} onClose={onStay} layout="confirm">
      {error !== null && <p className={styles.error} role="alert">{error}</p>}
      <WindowFoot>
        <Button variant="text" onClick={onStay} disabled={busy}>{stay}</Button>
        <Button variant="text" onClick={onGo} disabled={busy}>{go}</Button>
      </WindowFoot>
    </Modal>
  );
}

/** Asks before a window's typed details are thrown away; `what` names the window's work, such as "adding this task". */
export function QuitConfirm({ what, onStay, onQuit, stay }: { what: string; stay: string; onStay: () => void; onQuit: () => void }) {
  return <Confirm title={`Are you sure you want to quit ${what}?`} note="After quitting, all the details you entered will be lost." stay={stay} go="Quit" onStay={onStay} onGo={onQuit} />;
}

/** Says one thing and closes: what a window was opened for is gone. */
export function Told({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return <Modal title={title} note={<span role="status">{children}</span>} onClose={onClose} layout="confirm"><WindowFoot><Button variant="text" onClick={onClose}>Close</Button></WindowFoot></Modal>;
}
