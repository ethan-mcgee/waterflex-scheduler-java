"use client";

import Link from "next/link";
import { useState } from "react";
import { CircleCheck, ClipboardCheck, Info, TriangleAlert } from "lucide-react";
import { errorMessage } from "@/lib/contracts";
import { MAX_STAFF_NAME } from "@/lib/customerTasksCore";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import type { OutreachData, OutreachRow } from "@/lib/outreach";
import { notifyResult } from "@/lib/outreachContracts";
import { messageValues } from "@/lib/outreachCore";
import { Button, Panel } from "@/app/portal/ui";
import { CheckField, InputField, RadioField } from "@/app/portal/ui/fields";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { rememberStaffName, send, staffName } from "@/app/customers/browser";
import { MessageWindow } from "./OutreachWindows";
import styles from "./outreach.module.css";

const customers = (count: number) => `${count} ${count === 1 ? "Customer" : "Customers"}`;
const notices = (count: number) => `${count} ${count === 1 ? "Notice" : "Notices"}`;
/** How many of these customers are written to each way, "Text and Email" and so on. */
const waysOf = (rows: readonly OutreachRow[]) => [...new Set(rows.map(row => row.reach.label))].sort().map(label => ({ label, count: rows.filter(row => row.reach.label === label).length }));

/** What notifying the selected customers does, and then what it did. While sending is off it only records the notices, and says so. */
export default function NotifyPanel({ data, rows, onContact, onClose, onNotified, onFailed }: { data: OutreachData; rows: readonly OutreachRow[]; onContact: (row: OutreachRow) => void; onClose: () => void; onNotified: () => void; onFailed: (error: { title: string; text: string; retry: () => void }) => void }) {
  const { sending } = data;
  const [by, setBy] = useState(staffName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewed, setPreviewed] = useState<string | null>(null);
  const [result, setResult] = useState<{ at: string; sent: number; failed: number; notSent: number; skipped: number; ways: { label: string; count: number }[] } | null>(null);
  useLiveHold(busy);

  const unreachable = rows.filter(row => row.reach.text === null && row.reach.email === null), reachable = rows.length - unreachable.length;
  const ways = waysOf(rows);
  const services = data.messages.flatMap(message => { const count = rows.filter(row => row.serviceId === message.serviceId).length; return count === 0 ? [] : [{ message, count }]; });
  const dates = rows.map(row => row.dueDate).sort(), first = dates[0], last = dates.at(-1), shown = services.find(item => item.message.serviceId === previewed)?.message, sample = rows.find(row => row.serviceId === previewed);

  async function notify() {
    if (by.trim() === "") { setError("Enter your name."); return; }
    setBusy(true); setError(null);
    const reached = waysOf(rows.filter(row => row.reach.text !== null || row.reach.email !== null));
    try {
      const sent = await send("/api/recurring/outreach/notify", "POST", { items: rows.map(({ seriesId, dueDate }) => ({ seriesId, dueDate })), by }, notifyResult);
      rememberStaffName(by);
      setResult({ ...sent, ways: reached, at: new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) });
      onNotified();
    } catch (cause) { onFailed({ title: sending ? "The customers were not notified" : "The notices were not recorded", text: `${errorMessage(cause, "The portal did not answer.")} Your selection and settings are kept.`, retry: () => void notify() }); }
    finally { setBusy(false); }
  }

  if (result !== null) { const wrote = result.sent + result.failed; return <Panel className={styles.panel} label="Notify customers">
    <header>{result.sent > 0 ? <CircleCheck className={styles.sent} size={28} aria-hidden /> : wrote > 0 ? <TriangleAlert className={styles.unsent} size={28} aria-hidden /> : <ClipboardCheck className={styles.recorded} size={28} aria-hidden />}
      <h2 role="status">{result.sent > 0 ? `${customers(result.sent)} Notified` : wrote > 0 ? "No Customer Was Reached" : `${notices(result.notSent)} Recorded`}</h2><p>Today at {result.at}</p></header>
    <h3>{wrote > 0 ? "Sent To" : "Recorded For"}</h3>
    <dl className={styles.ways}>{result.ways.map(({ label, count }) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
    {wrote > 0 && result.notSent > 0 && <p>{notices(result.notSent)} for demo customers {result.notSent === 1 ? "was" : "were"} only recorded.</p>}
    {result.failed > 0 && <p className={styles.skipped}>{customers(result.failed)} could not be reached. Find them under Delivery Problem in Waiting for Reply.</p>}
    <h3>Where to Find Them</h3>
    {wrote > 0 ? <p>They moved to Waiting for Reply. Booked visits appear on the Schedule.<Link href="/work-orders/recurring?tab=waiting">View in Waiting for Reply</Link></p>
      : <p>Sending is off, so nobody was contacted. They stay in Not Notified, where you can still call them and log it.</p>}
    {result.skipped > 0 && <div className={styles.info} role="note"><Info size={17} aria-hidden /><p><strong>{customers(result.skipped)} Skipped</strong>There is no phone or email to write to, so they were not notified. They stay in Not Notified.</p></div>}
    <div className={styles.panelActions}><Button onClick={onClose}>Done</Button></div>
  </Panel>; }

  return <Panel className={styles.panel} label="Notify customers">
    <header><h2>Notify {customers(rows.length)}</h2>
      {first !== undefined && last !== undefined && <p>Due {first === last ? shortDate(first) : `${shortDate(first)} to ${shortDate(last)}`}</p>}</header>
    <h3>Who Gets It</h3>
    <dl className={styles.ways}>{ways.map(({ label, count }) => <div key={label} data-problem={label === "No Phone or Email" || label === "Opted Out" || undefined}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
    {unreachable.length > 0 && <><p>These customers are skipped and stay in Not Notified:</p>
      <ul className={styles.unreachable}>{unreachable.slice(0, 5).map(row => <li key={row.key}><span>{row.customer}<small>Acct {row.accountNumber}</small></span><button type="button" onClick={() => onContact(row)}>Edit Contact</button></li>)}</ul>
      {unreachable.length > 5 && <p>And {unreachable.length - 5} more.</p>}</>}
    <h3>Message</h3>
    <ul className={styles.unreachable}>{services.map(({ message, count }) => <li key={message.serviceId}><span>{message.name}<small>{count} {count === 1 ? "customer" : "customers"}, {message.standard ? "standard message" : "your own message"}</small></span>
      <button type="button" onClick={() => setPreviewed(message.serviceId)}>Preview<span className="sr-only"> {message.name}</span></button></li>)}</ul>
    <h3>Reminders</h3>
    <fieldset disabled className={styles.later}><CheckField label="Send Reminders Until the Customer Books" checked={false} onChange={() => undefined} /></fieldset>
    <h3>When</h3>
    <fieldset disabled className={styles.later}><RadioField name="when" label="Now" checked onChoose={() => undefined} /><RadioField name="when" label="At a Later Time" checked={false} onChoose={() => undefined} /></fieldset>
    <p>Reminders and later sends start once a provider is set up.</p>
    <InputField label="Your Name" value={by} maxLength={MAX_STAFF_NAME} required autoComplete="name" onChange={setBy} />
    {error !== null && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.panelActions}><Button variant="text" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button onClick={() => void notify()} disabled={busy || reachable === 0}>{busy ? "Saving..." : sending ? `Notify ${customers(reachable)}` : `Record ${notices(reachable)}`}</Button></div>
    {shown !== undefined && sample !== undefined && <MessageWindow message={shown} values={messageValues(data.company, { customer: sample.customer, service: shown.name, dueDate: sample.dueDate, address: sample.address })} onClose={() => setPreviewed(null)} />}
  </Panel>;
}
