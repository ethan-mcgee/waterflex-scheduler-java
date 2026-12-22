"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { z } from "zod";
import { CircleX, FileText, Hash, House, Phone, Search, UserRound } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { errorMessage, readResponse } from "@/lib/contracts";
import { customerSearchResponse, type customerMatch } from "@/lib/customerContracts";
import { markPhone, markText, MIN_CUSTOMER_QUERY, phoneTerm, type Marked, type MatchKind } from "@/lib/customerSearchCore";
import { customerHref } from "@/lib/customerSections";
import { formatStoredPhone } from "@/lib/phone";
import type { LiveTopic } from "@/lib/liveChangesCore";
import { useLiveHint } from "@/app/portal/LiveChanges";
import { useAbortOnUnmount } from "@/app/portal/useAbortOnUnmount";
import styles from "./search.module.css";

type Match = z.infer<typeof customerMatch>;
interface Found { term: string; customers: Match[]; more: boolean }

const SEARCH_DELAY_MS = 250;
const TOPICS: readonly LiveTopic[] = ["accounts", "customers"];
const KIND_ICON: Readonly<Record<MatchKind, LucideIcon>> = { ACCOUNT: Hash, NAME: UserRound, ADDRESS: House, PHONE: Phone, INVOICE: FileText };

function MarkedText({ parts }: { parts: readonly Marked[] }) {
  return <>{parts.map((part, index) => part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</>;
}

/** One customer found, with the part that matched marked in the field it matched in. */
function MatchLine({ match, term }: { match: Match; term: string }) {
  const marked = (kind: MatchKind, text: string) => match.kind === kind ? markText(text, term) : [{ text, hit: false }];
  const digits = match.kind === "PHONE" ? phoneTerm(term) : null;
  const phone = match.phone === null ? null : formatStoredPhone(match.phone);
  return <span className={styles.line}>
    <span className={styles.name}><MarkedText parts={marked("ACCOUNT", match.accountNumber)} />,{" "}
      {match.name === null ? <span className={styles.quiet}>Name not given</span> : <MarkedText parts={marked("NAME", match.name)} />}
      {match.demo && <span className={styles.demo}>Demo Data</span>}</span>
    <span className={styles.where}><span aria-hidden>- </span><MarkedText parts={marked("ADDRESS", match.address)} /></span>
    <span className={styles.contact}>{phone !== null && <> - <MarkedText parts={digits === null ? [{ text: phone, hit: false }] : markPhone(phone, digits)} /></>}
      {match.invoice !== null && <> - Invoice <MarkedText parts={markText(match.invoice, term)} /></>}</span>
  </span>;
}

/**
 * Finds a customer by account number, name, address, phone or invoice number and opens their board, or that invoice. It is the whole Customers page, and
 * sits in the top bar beside an open customer, on every Work Orders page and in the Help Center. The first match is ready to open with Enter; a change to the client's
 * accounts while the list is open runs the search again.
 */
export default function CustomerSearch({ placement }: { placement: "page" | "bar" }) {
  const router = useRouter();
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<{ term: string; message: string } | null>(null);
  const [round, setRound] = useState(0);
  const request = useRef<AbortController | null>(null);
  useAbortOnUnmount(useCallback(() => request.current?.abort(), []));
  useLiveHint(TOPICS, () => { if (open) setRound(value => value + 1); });

  const term = query.trim();
  useEffect(() => {
    request.current?.abort();
    if (term.length < MIN_CUSTOMER_QUERY) return;
    const controller = new AbortController();
    request.current = controller;
    const timer = setTimeout(() => {
      fetch(`/api/customers?q=${encodeURIComponent(term)}`, { signal: controller.signal, cache: "no-store" })
        .then(response => readResponse(response, customerSearchResponse))
        .then(answer => { if (!controller.signal.aborted) { setFound({ term, ...answer }); setError(null); } })
        .catch((cause: unknown) => { if (!controller.signal.aborted) setError({ term, message: errorMessage(cause, "Customers could not be searched. Try again.") }); });
    }, SEARCH_DELAY_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term, round]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!(event.target instanceof Node) || root.current?.contains(event.target) !== true) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  // Only the answer to what is typed now is shown, never an older one.
  const shown = found !== null && found.term === term ? found : null;
  const failure = error !== null && error.term === term ? error.message : null;
  const customers = shown?.customers ?? [];
  const selected = customers[Math.min(active, customers.length - 1)] ?? null;
  const asked = open && term.length >= MIN_CUSTOMER_QUERY, listed = asked && (shown !== null || failure !== null), searching = asked && !listed;

  const choose = (match: Match) => { setOpen(false); router.push(match.invoice === null ? customerHref(match.accountNumber) : customerHref(match.accountNumber, "billing", match.invoice)); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") { setOpen(false); return; }
    if (event.key === "Enter") { if (listed && selected !== null) { event.preventDefault(); choose(selected); } return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(true);
    if (customers.length > 0) setActive(value => (value + (event.key === "ArrowDown" ? 1 : customers.length - 1)) % customers.length);
  };

  return (
    <div ref={root} className={placement === "page" ? `${styles.search} ${styles.page}` : styles.search} data-customer-search={placement}>
      <div className={styles.box}>
        <input ref={input} type="text" role="combobox" aria-label="Search customers" aria-expanded={listed} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={listed && selected !== null ? optionId(customers.indexOf(selected)) : undefined} autoComplete="off" autoFocus={placement === "page"}
          placeholder="Search customer by account number, name, address, phone number or invoice" value={query}
          onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKeyDown} />
        {query === "" ? <Search size={16} aria-hidden />
          : <button type="button" aria-label="Clear the search" onClick={() => { setQuery(""); setOpen(false); input.current?.focus(); }}><CircleX size={16} aria-hidden /></button>}
      </div>
      <div className={styles.results} hidden={!asked}>
        {searching && <div className={styles.searching} role="status"><span className="sr-only">Searching</span><i /><i /><i /></div>}
        <ul id={listId} role="listbox" aria-label="Matching customers">
          {customers.map((match, index) => {
            const Icon = KIND_ICON[match.kind];
            return <li key={match.accountNumber} id={optionId(index)} role="option" aria-selected={match === selected}
              onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(index)} onClick={() => choose(match)}>
              <Icon size={15} aria-hidden /><MatchLine match={match} term={term} />
            </li>;
          })}
        </ul>
        {failure !== null ? <p role="alert">{failure}</p>
          : shown !== null && customers.length === 0 ? <p role="status">No customer matches &ldquo;{term}&rdquo;. Please try a different search.</p>
          : shown?.more === true && <p>More customers match. Type more to narrow the list.</p>}
      </div>
    </div>
  );
}
