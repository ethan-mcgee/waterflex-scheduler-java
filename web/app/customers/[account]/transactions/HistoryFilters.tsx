"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { historyQuery, type HistoryFilter } from "@/lib/customerDataCore";
import { ChoiceField, InputField } from "../../fields";
import styles from "../../customers.module.css";

/** Narrows the history. Each choice becomes the page's address, so a filtered history can be reloaded, exported or shared. */
export default function HistoryFilters({ here, filter, statements, descriptions }: { here: string; filter: HistoryFilter; statements: { value: string; label: string }[]; descriptions: string[] }) {
  const router = useRouter();
  const [days, setDays] = useState({ from: filter.from ?? "", to: filter.to ?? "" });
  const go = (change: Partial<HistoryFilter>) => router.replace(`${here}${historyQuery({ ...filter, ...change })}`, { scroll: false });
  const backwards = days.from !== "" && days.to !== "" && days.from > days.to;
  /** A date is applied once it is whole and in order; while one is being typed the list stays as it is. */
  const setDay = (name: "from" | "to", value: string) => {
    const next = { ...days, [name]: value };
    setDays(next);
    if (next.from === "" || next.to === "" || next.from <= next.to) go({ from: next.from === "" ? null : next.from, to: next.to === "" ? null : next.to });
  };
  const filtered = Object.values(filter).some(value => value !== null);
  return <div className={styles.filters} role="group" aria-label="Filters">
    <ChoiceField label="Statement Date" value={filter.statement ?? ""} onChange={value => go({ statement: value === "" ? null : value })} options={[{ value: "", label: "All" }, ...statements]} />
    <ChoiceField label="Transaction Description" value={filter.description ?? ""} onChange={value => go({ description: value === "" ? null : value })} options={[{ value: "", label: "All Transactions" }, ...descriptions.map(value => ({ value, label: value }))]} />
    <InputField label="From" type="date" value={days.from} onChange={value => setDay("from", value)} />
    <InputField label="To" type="date" value={days.to} onChange={value => setDay("to", value)} />
    {filtered && <button type="button" className={styles.moreLink} onClick={() => { setDays({ from: "", to: "" }); router.replace(here, { scroll: false }); }}>Clear Filters</button>}
    {backwards && <p className={styles.error} role="alert">The first date must not be after the last.</p>}
  </div>;
}
