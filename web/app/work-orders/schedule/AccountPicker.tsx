"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { z } from "zod";
import { accountSearchResponse, errorMessage, readResponse, type waterflexAccount } from "@/lib/contracts";
import { useAbortOnUnmount } from "@/app/portal/useAbortOnUnmount";
import styles from "./workOrderForm.module.css";

export type AccountView = z.infer<typeof waterflexAccount>;

/** How long typing pauses before the accounts are searched. */
const SEARCH_DELAY_MS = 250;
const MIN_QUERY = 2;
/** How many matching accounts the list offers; past these, the dispatcher types more of the number, name or street. */
export const SHOWN_ACCOUNTS = 5;

export function accountAddress(account: AccountView): string {
  return `${account.line1}${account.line2 === null ? "" : `, ${account.line2}`}, ${account.city}, ${account.state} ${account.postalCode}`;
}

/**
 * Finds the customer's WaterFlex account by its number, name or street, and shows the chosen one with where WaterFlex
 * placed it. An account without WaterFlex coordinates is said to be follow-up only. The matches open in a list over
 * the form, as reason codes do, so the window keeps its size: at most five, with a note when more match. Arrow keys
 * move through them, Enter or a click chooses one, and Escape closes the list.
 */
export default function AccountPicker({ account, onChoose, disabled }: {
  account: AccountView | null;
  onChoose: (account: AccountView | null) => void;
  disabled: boolean;
}) {
  const inputId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ query: string; accounts: AccountView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Whether the field has the focus, so the list closes when the dispatcher leaves it or presses Escape.
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const request = useRef<AbortController | null>(null);
  useAbortOnUnmount(useCallback(() => request.current?.abort(), []));

  useEffect(() => {
    const term = query.trim();
    request.current?.abort();
    if (term.length < MIN_QUERY) return;
    const controller = new AbortController();
    request.current = controller;
    const timer = setTimeout(() => {
      fetch(`/api/accounts?q=${encodeURIComponent(term)}`, { signal: controller.signal, cache: "no-store" })
        .then(response => readResponse(response, accountSearchResponse))
        .then(found => { if (!controller.signal.aborted) { setResults({ query: term, accounts: found.accounts }); setError(null); } })
        .catch((cause: unknown) => { if (!controller.signal.aborted) setError(errorMessage(cause, "Accounts could not be searched. Try again.")); });
    }, SEARCH_DELAY_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  if (account !== null) {
    return <div className={styles.accountCard} data-account={account.accountNumber}>
      <div>
        <strong>Account {account.accountNumber}</strong>{account.name !== null && <span> · {account.name}</span>}
        <p>{accountAddress(account)}</p>
        {account.location === null
          ? <p className={styles.accountWarning} role="status">WaterFlex has no coordinates for this account. It can only be sent to follow-up.</p>
          : <p className={styles.fieldHint}>Located by WaterFlex</p>}
      </div>
      <button type="button" className={styles.linkButton} disabled={disabled} onClick={() => onChoose(null)}>Change Account</button>
    </div>;
  }

  const term = query.trim();
  const found = results !== null && results.query === term ? results.accounts : null;
  const shown = found === null ? [] : found.slice(0, SHOWN_ACCOUNTS);
  const listId = `${inputId}-accounts`;
  const open = focused && term.length >= MIN_QUERY && (found !== null || error !== null);
  const activeAccount = shown[Math.min(active, shown.length - 1)];
  const choose = (item: AccountView) => { onChoose(item); setQuery(""); setResults(null); setActive(0); };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!open) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(current => shown.length === 0 ? 0 : (current + step + shown.length) % shown.length);
    } else if (event.key === "Enter") {
      // Enter chooses the match rather than sending the form.
      event.preventDefault();
      if (activeAccount !== undefined) choose(activeAccount);
    } else if (event.key === "Escape") {
      // The list closes; the window stays open.
      event.preventDefault();
      event.stopPropagation();
      setFocused(false);
    }
  };
  return <div className={`${styles.field} ${styles.combo}`}>
    <label className={styles.label} htmlFor={inputId}>Account</label>
    <input id={inputId} className={styles.input} type="search" role="combobox" aria-expanded={open} aria-controls={listId}
      aria-autocomplete="list" aria-activedescendant={open && activeAccount !== undefined ? `${listId}-${activeAccount.id}` : undefined}
      value={query} disabled={disabled} autoComplete="off" placeholder="Account number, name or street"
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onKeyDown={onKey}
      onChange={event => { setQuery(event.target.value); setActive(0); setFocused(true); }} />
    {open && <div className={`${styles.comboList} ${styles.accountList}`}>
      {error !== null && <div role="alert" className={styles.comboEmpty}>{error}</div>}
      {found !== null && found.length === 0 && <p className={styles.comboEmpty} role="status">No account matches “{term}”.</p>}
      {shown.length > 0 && <ul id={listId} role="listbox" aria-label="Matching accounts" className={styles.accountOptions}>
        {shown.map((item, index) => <li key={item.id} id={`${listId}-${item.id}`} role="option" aria-selected={index === active}
          aria-disabled={disabled} className={styles.comboOption} onMouseEnter={() => setActive(index)}
          // Chosen on mouse down, before the field's blur closes the list.
          onMouseDown={event => { event.preventDefault(); if (!disabled) choose(item); }}>
          <strong>{item.accountNumber}</strong>{item.name !== null && <span> · {item.name}</span>}
          <small>{accountAddress(item)}{item.location === null ? " · no WaterFlex coordinates" : ""}</small>
        </li>)}
      </ul>}
      {found !== null && found.length > SHOWN_ACCOUNTS && <p className={styles.comboMore} role="status">
        More accounts match. Type more of the number, name or street to narrow them.</p>}
    </div>}
  </div>;
}
