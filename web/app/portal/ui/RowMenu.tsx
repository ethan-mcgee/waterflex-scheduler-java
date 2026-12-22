"use client";

import { Fragment, useEffect, useId, useRef, useState } from "react";
import { EllipsisVertical } from "lucide-react";
import styles from "./ui.module.css";

export interface MenuItem { label: string; /** What it does, under its name. */ hint?: string; disabled?: boolean; onChoose: () => void }

/** The three dots at the end of a row: what can be done with it, in groups with a line between them. */
export function RowMenu({ label, groups }: { label: string; groups: readonly (readonly MenuItem[])[] }) {
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const panel = useRef<HTMLDivElement>(null), id = useId(), open = at !== null;
  useEffect(() => {
    const element = panel.current;
    if (!open || element === null) return;
    element.showPopover();
    // Near the bottom of the window it is moved up to fit; then it takes the keyboard.
    const over = element.getBoundingClientRect().bottom - window.innerHeight + 8;
    if (over > 0) setAt(was => was === null ? null : { ...was, top: was.top - over });
    element.querySelector("button")?.focus();
  }, [open]);
  function show(button: HTMLElement) {
    const box = button.getBoundingClientRect();
    setAt({ top: box.bottom + 4, right: document.documentElement.clientWidth - box.right });
  }
  const shown = groups.filter(group => group.length > 0);
  return <>
    <button type="button" className={styles.more} aria-label={label} aria-haspopup="true" aria-expanded={open} onClick={event => show(event.currentTarget)}><EllipsisVertical size={16} aria-hidden /></button>
    {at !== null && <div ref={panel} popover="auto" className={styles.menu} style={at} role="group" aria-label={label} onToggle={event => { if (event.newState === "closed") setAt(null); }}>
      {shown.map((group, index) => <Fragment key={group[0]?.label}>{index > 0 && <hr />}{group.map(item => { const hint = `${id}-${item.label}`;
        return <button key={item.label} type="button" disabled={item.disabled} aria-label={item.label} aria-describedby={item.hint === undefined ? undefined : hint} onClick={() => { panel.current?.hidePopover(); item.onChoose(); }}>
          {item.label}{item.hint !== undefined && <small id={hint}>{item.hint}</small>}</button>; })}</Fragment>)}
    </div>}
  </>;
}
