"use client";

import { useId, useRef, type ReactNode } from "react";
import { Info } from "lucide-react";
import { CloseButton } from "./index";
import styles from "./ui.module.css";

/** One thing explained: its name, what it may be ("1 to 4"), and what it does. */
export interface InfoItem { name: string; range?: string; text: string }

const GAP = 6, EDGE = 8;

/**
 * A circled i that opens a small window about what it stands beside. The browser's own popover does the rest: Escape, a
 * press anywhere else and the i itself close it, and the keyboard returns to the i.
 */
export function InfoPopup({ about, lead, items }: { about: string; lead?: ReactNode; items: readonly InfoItem[] }) {
  const id = useId(), button = useRef<HTMLButtonElement>(null);

  /** Under the heading the i belongs to; where that does not fit the window, beside the i, so neither is covered. */
  function place(popup: HTMLElement) {
    const from = button.current;
    if (from === null) return;
    // It is measured before it shows, so it never appears in one place and jumps to another.
    popup.style.display = "block";
    const { width, height } = popup.getBoundingClientRect(), beside = from.getBoundingClientRect(), heading = (from.parentElement ?? from).getBoundingClientRect();
    popup.style.removeProperty("display");
    const under = beside.bottom + GAP, fits = under + height + EDGE <= window.innerHeight;
    const left = fits ? heading.left : beside.right + GAP;
    popup.style.top = `${fits ? under : Math.max(EDGE, window.innerHeight - height - EDGE)}px`;
    popup.style.left = `${Math.max(EDGE, Math.min(left, document.documentElement.clientWidth - width - EDGE))}px`;
  }

  return <>
    <button ref={button} type="button" className={styles.info} aria-label={`About ${about}`} aria-haspopup="dialog" popoverTarget={id}><Info size={16} aria-hidden /></button>
    <div id={id} popover="auto" role="dialog" aria-label={`About ${about}`} className={styles.infoPopup}
      onBeforeToggle={event => { if (event.newState === "open") place(event.currentTarget); }}
      onToggle={event => { if (event.newState === "open") event.currentTarget.querySelector("button")?.focus(); }}>
      <header><h3>{about}</h3><CloseButton label="Close" onClick={() => document.getElementById(id)?.hidePopover()} /></header>
      {lead !== undefined && <p>{lead}</p>}
      <dl>{items.map(({ name, range, text }) => <div key={name}><dt>{name}{range !== undefined && <span>{range}</span>}</dt><dd>{text}</dd></div>)}</dl>
    </div>
  </>;
}
