"use client";

import { archiveQuery, type ArchiveFilter } from "@/lib/workOrderReviewCore";
import { ChoiceField, InputField } from "@/app/customers/fields";
import { useAddressFilters } from "@/app/customers/useAddressFilters";
import styles from "@/app/customers/customers.module.css";

const OPEN: ArchiveFilter = { technician: null, type: null, from: null, to: null };

/** Narrows the archive by technician, type and the visit's day. */
export default function ArchiveFilters({ here, filter, technicians, types }: { here: string; filter: ArchiveFilter; technicians: { id: string; name: string }[]; types: string[] }) {
  const { shown, days, backwards, filtered, choose, setDay, clear } = useAddressFilters({ filter, open: OPEN, address: next => `${here}${archiveQuery(next)}` });
  return <div className={styles.filters} role="group" aria-label="Filters">
    <ChoiceField label="Technician" value={shown.technician ?? ""} onChange={value => choose({ technician: value === "" ? null : value })} options={[{ value: "", label: "All" }, ...technicians.map(item => ({ value: item.id, label: item.name }))]} />
    <ChoiceField label="Work Order Type" value={shown.type ?? ""} onChange={value => choose({ type: value === "" ? null : value })} options={[{ value: "", label: "All Types" }, ...types.map(value => ({ value, label: value }))]} />
    {filtered && <button type="button" className={styles.moreLink} onClick={clear}>Clear Filters</button>}
    <div className={styles.filterDates}><InputField label="Date From" type="date" value={days.from} onChange={value => setDay("from", value)} />
    <InputField label="Date To" type="date" value={days.to} onChange={value => setDay("to", value)} /></div>
    {backwards && <p className={styles.error} role="alert">The first date must not be after the last.</p>}
  </div>;
}
