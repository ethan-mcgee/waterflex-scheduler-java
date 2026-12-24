"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "./index";
import { placePopup } from "./placePopup";
import styles from "./ui.module.css";

/**
 * A question under the button that asks it, for something that cannot be taken back. `children` draws the button, which
 * opens it by its id. Escape, a press anywhere else and `keep` close it, and the keyboard returns to the button.
 */
export function ConfirmPopup({ title, text, keep, go, going, onGo, asked, children }: {
  title: string; text: string;
  /** The two answers, and what the second says while it is carried out. */
  keep: string; go: string; going: string | null;
  /** Carries it out; the question closes when that is done, and stays when it answers false. */
  onGo: () => Promise<boolean>;
  /** Whether there is still something to ask about. */
  asked: boolean;
  children: (popup: string) => ReactNode;
}) {
  const id = useId(), popup = useRef<HTMLDivElement>(null), holder = useRef<HTMLSpanElement>(null);
  const close = () => { if (popup.current?.matches(":popover-open") === true) popup.current.hidePopover(); };
  // What it asks about ended by itself. Closed rather than taken away, so the keyboard returns to the button.
  useEffect(() => { if (!asked) close(); }, [asked]);
  return (
    <span ref={holder} className={styles.confirm}>
      {children(id)}
      <div ref={popup} id={id} popover="auto" role="dialog" aria-label={title} className={styles.confirmPopup}
        onBeforeToggle={event => { if (event.newState === "open" && holder.current !== null) placePopup(event.currentTarget, holder.current); }}
        onToggle={event => { if (event.newState === "open") event.currentTarget.querySelector("button")?.focus(); }}>
        <h3>{title}</h3>
        <p>{text}</p>
        <span>
          <Button variant="text" busy={going !== null} onClick={close}>{keep}</Button>
          <Button busy={going !== null} onClick={() => void onGo().then(done => { if (done) close(); })}>{going ?? go}</Button>
        </span>
      </div>
    </span>
  );
}
