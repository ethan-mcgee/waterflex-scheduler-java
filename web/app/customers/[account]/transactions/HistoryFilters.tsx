"use client";

import { historyQuery, type HistoryFilter } from "@/lib/customerDataCore";
import { ChoiceField, InputField } from "@/app/portal/ui/fields";
import { useAddressFilters } from "../../useAddressFilters";
import styles from "../../customers.module.css";

const OPEN: HistoryFilter = { statement: null, description: null, from: null, to: null };

/** Narrows the history by statement, description and day. */
export default function HistoryFilters({ here, filter, statements, descriptions }: { here: string; filter: HistoryFilter; statements: { value: string; label: string }[]; descriptions: string[] }) {
  const { shown, days, backwards, filtered, choose, setDay, clear } = useAddressFilters({ filter, open: OPEN, address: next => `${here}${historyQuery(next)}` });
  return <div className={styles.filters} role="group" aria-label="Filters">
    <ChoiceField label="Statement Date" value={shown.statement ?? ""} onChange={value => choose({ statement: value === "" ? null : value })} options={[{ value: "", label: "All" }, ...statements]} />
    <ChoiceField label="Transaction Description" value={shown.description ?? ""} onChange={value => choose({ description: value === "" ? null : value })} options={[{ value: "", label: "All Transactions" }, ...descriptions.map(value => ({ value, label: value }))]} />
    {filtered && <button type="button" className={styles.moreLink} onClick={clear}>Clear Filters</button>}
    <div className={styles.filterDates}><InputField label="From" type="date" value={days.from} onChange={value => setDay("from", value)} />
    <InputField label="To" type="date" value={days.to} onChange={value => setDay("to", value)} /></div>
    {backwards && <p className={styles.error} role="alert">The first date must not be after the last.</p>}
  </div>;
}
