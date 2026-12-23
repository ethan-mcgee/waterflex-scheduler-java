"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import styles from "./ui.module.css";

export interface TabItem<K extends string> { key: K; label: string; /** It has changes nobody saved yet: a dot beside its name. */ unsaved?: boolean }

const tabId = (id: string, key: string) => `${id}-${key}-tab`, panelId = (id: string, key: string) => `${id}-${key}`;

/**
 * The parts of a page that share it, one open at a time. The arrow keys, Home and End move between them, as in any tab
 * strip, and Tab goes on to the open one's page.
 */
export function Tabs<K extends string>({ id, label, items, selected, onSelect }: { id: string; label: string; items: readonly TabItem<K>[]; selected: K; onSelect: (key: K) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  function move(event: KeyboardEvent) {
    const at = items.findIndex(item => item.key === selected), last = items.length - 1;
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[event.key];
    const next = to === undefined ? undefined : items[to];
    if (next === undefined) return;
    event.preventDefault();
    onSelect(next.key);
    strip.current?.querySelector<HTMLElement>(`#${CSS.escape(tabId(id, next.key))}`)?.focus();
  }
  return (
    <div ref={strip} role="tablist" aria-label={label} className={styles.tabs} onKeyDown={move}>
      {items.map(({ key, label: name, unsaved = false }) => <button key={key} type="button" role="tab" id={tabId(id, key)} aria-controls={panelId(id, key)} aria-selected={key === selected}
        tabIndex={key === selected ? 0 : -1} onClick={() => onSelect(key)}>{name}{unsaved && <><span className={styles.tabDot} aria-hidden /><span className="sr-only"> (unsaved changes)</span></>}</button>)}
    </div>
  );
}

/** A tab's page. It stays while another tab is open, only hidden, so what its parts hold is kept. */
export function TabPanel<K extends string>({ id, tab, selected, className, children }: { id: string; tab: K; selected: K; className?: string; children: ReactNode }) {
  return <div role="tabpanel" id={panelId(id, tab)} aria-labelledby={tabId(id, tab)} hidden={tab !== selected} className={`${styles.tabPanel} ${className ?? ""}`}>{children}</div>;
}
