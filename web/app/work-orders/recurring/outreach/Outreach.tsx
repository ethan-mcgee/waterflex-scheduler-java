"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { CircleCheck, EllipsisVertical, Repeat, SearchX } from "lucide-react";
import { errorMessage, readResponse } from "@/lib/contracts";
import { csvText, dueText } from "@/lib/customerDataCore";
import { customerHref } from "@/lib/customerSections";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import type { OutreachData, OutreachRow } from "@/lib/outreach";
import { DONE_WINDOWS, DUE_WINDOWS, groupRows, OUTREACH_STATUSES, OUTREACH_TABS, reminderText, tabOf, type OutreachTab, type RowGroup } from "@/lib/outreachCore";
import { visitStart, type VisitStart } from "@/lib/outreachContracts";
import { formatStoredPhone } from "@/lib/phone";
import { pastelOf, typePastels } from "@/lib/workOrdersDayCore";
import { Button, FilterBar, Panel, TypeTag } from "@/app/portal/ui";
import { SelectField } from "@/app/portal/ui/fields";
import { useLiveRefresh } from "@/app/portal/LiveChanges";
import { WorkOrderDialog } from "@/app/customers/AddWorkOrder";
import { ChoiceField } from "@/app/customers/fields";
import { PanelEmpty } from "@/app/customers/PanelEmpty";
import { useNotice } from "@/app/customers/useNotice";
import NotifyPanel from "./NotifyPanel";
import { CallWindow, ContactWindow, HistoryDrawer, SkipWindow, StopWindow } from "./OutreachWindows";
import styles from "./outreach.module.css";

/** A group shows this many rows until it is opened. */
const SHOWN_ROWS = 8;
const NO_FILTERS = { type: "", technician: "", branch: "", city: "", status: "" };
type Filters = typeof NO_FILTERS;

const ABOUT: Record<OutreachTab, { title: (days: number) => string; note: string; nothing: string }> = {
  "not-notified": { title: days => `Due in the Next ${days} Days`, note: "Select customers to notify together, or call them and log it.", nothing: "" },
  waiting: { title: () => "Waiting for Reply", note: "These customers were contacted and have not booked yet.", nothing: "Nobody is waiting to reply. A customer comes here once they were really contacted, such as by a call you log." },
  "no-response": { title: () => "No Response", note: "Contacted, with no booking since. Call them, book the visit for them, or skip it.", nothing: "Every customer who was contacted has booked or still has time to reply." },
  booked: { title: () => "Booked", note: "Due visits that have a work order.", nothing: "No due visit is booked. Book one for a customer from Not Notified, or reserve a time on the Demand calendar." },
  completed: { title: () => "Completed", note: "Due visits that were done, skipped, or ended with their plan.", nothing: "No due visit was completed in this time." },
};

const tabHref = (tab: OutreachTab, days?: number) => `/work-orders/recurring/outreach?${new URLSearchParams({ tab, ...(days === undefined ? {} : { days: String(days) }) }).toString()}`;
const distinct = (values: readonly (string | null | undefined)[]) => [...new Set(values.flatMap(value => value === null || value === undefined ? [] : [value]))].sort((a, b) => a.localeCompare(b)).map(value => ({ value, label: value }));
const isOpen = (tab: OutreachTab) => tab !== "booked" && tab !== "completed";

/** Saves the rows as a list to call from, for a spreadsheet. */
function exportCallList(rows: readonly OutreachRow[], today: string) {
  const text = csvText([["Account", "Customer", "Phone", "Email", "Address", "City", "Service", "Type", "Due", "Last Contact", "Outreach"],
    ...rows.map(row => [row.accountNumber, row.customer, phoneOf(row), row.contact.profile.email ?? row.contact.email, row.address, row.city, serviceOf(row), row.workOrderType, row.dueDate, row.lastContact, OUTREACH_STATUSES[row.status].label])]);
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })), link = document.createElement("a");
  link.href = url; link.download = `call-list-${today}.csv`; link.click();
  URL.revokeObjectURL(url);
}
const serviceOf = (row: OutreachRow) => row.codes[0]?.name ?? "";
function phoneOf({ contact }: OutreachRow): string | null { const phone = contact.profile.phone ?? contact.phone; return phone === null ? null : formatStoredPhone(phone); }

/** Where a customer stands: the status, what is behind it, and the one thing to do about it. */
function Standing({ row, onContact }: { row: OutreachRow; onContact: () => void }) {
  const phone = phoneOf(row), reminders = reminderText(row, row.reminders), { status, visit } = row;
  const line = status === "NOT_SENT" ? "Sending was off, so nobody was contacted" : status === "PROBLEM" ? row.problem : status === "SCHEDULED" ? row.sendsAt === null ? null : `For ${row.sendsAt}`
    : status === "WAITING" && reminders !== null ? reminders : status === "WAITING" || status === "NO_RESPONSE" ? [reminders, row.lastContact === null ? null : `Last contact ${shortDate(row.lastContact)}`].filter(Boolean).join(", ")
    : status === "SKIPPED" || status === "ENDED" ? row.closed?.reason ?? null : null;
  const action: ReactNode = status === "PROBLEM" ? <button type="button" onClick={onContact}>Edit Contact</button> : status === "NO_RESPONSE" ? phone === null ? <small>No phone on file</small> : <a href={`tel:${phone.replace(/[^0-9+]/g, "")}`}>Call {phone}</a>
    : status === "TO_REVIEW" ? <Link href="/work-orders/outstanding">Review the Visit</Link> : status === "TO_LOCATE" ? <Link href="/work-orders/follow-up">Open Follow-Up</Link>
      : status === "TO_PLACE" && visit !== null ? <Link href={`/work-orders/schedule?${new URLSearchParams({ placeJob: visit.jobId }).toString()}`}>Place on the Schedule</Link> : null;
  return <div className={styles.standing}><span className={styles.pill} data-status={status}>{OUTREACH_STATUSES[status].label}</span>
    {line !== null && <small data-problem={status === "PROBLEM" || undefined}>{line}</small>}{action}
    {row.reserved !== null && <small>Time reserved {row.reserved}</small>}</div>;
}

type Opened = { kind: "call" | "contact" | "history" | "stop"; row: OutreachRow } | { kind: "skip"; rows: OutreachRow[] } | { kind: "book"; start: VisitStart };

/** The outreach page: due recurring visits by how far each customer is, with what staff can do about them. */
export default function Outreach({ data, types }: { data: OutreachData; types: readonly string[] }) {
  const { tab, days, today, counts, sending } = data, router = useRouter(), refresh = useLiveRefresh(), about = ABOUT[tab], open = isOpen(tab);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** Who the notify panel is for. Once done it only shows what it did, until others are selected. */
  const [notifying, setNotifying] = useState<{ id: number; keys: ReadonlySet<string>; done: boolean } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<Opened | null>(null);
  const [menu, setMenu] = useState<{ row: OutreachRow; top: number; right: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const { tell, note } = useNotice();

  const pastels = typePastels(types), filtering = Object.values(filters).some(value => value !== "");
  const shown = data.rows.filter(row => (filters.type === "" || row.workOrderType === filters.type) && (filters.technician === "" || row.technician?.name === filters.technician) && (filters.branch === "" || row.branch === filters.branch)
    && (filters.city === "" || row.city === filters.city) && (filters.status === "" || OUTREACH_STATUSES[row.status].label === filters.status));
  const picked = shown.filter(row => selected.has(row.key)), groups = groupRows(tab, shown, today);
  const batch = notifying === null ? [] : shown.filter(row => notifying.keys.has(row.key));
  // A window goes on showing the row as it is now; once the row has left the tab, as it was.
  const current = (row: OutreachRow) => data.rows.find(item => item.key === row.key) ?? row;
  const set = (field: keyof Filters) => (value: string) => { setFilters(was => ({ ...was, [field]: value })); };
  const select = (rows: readonly OutreachRow[], on: boolean) => { const next = new Set(selected); for (const row of rows) if (on) next.add(row.key); else next.delete(row.key); setSelected(next); setNotifying(was => was === null || was.done || next.size === 0 ? null : { ...was, keys: next }); };
  const notify = (rows: readonly OutreachRow[]) => { const keys = new Set(rows.map(row => row.key)); setSelected(keys); setNotifying(was => ({ id: (was?.id ?? 0) + 1, keys, done: false })); setError(null); };
  const done = (message: string) => { setOpened(null); setSelected(new Set()); tell(message); refresh(); };

  function openMenu(row: OutreachRow, button: HTMLElement) {
    const box = button.getBoundingClientRect(), panel = popover.current;
    if (panel === null) return;
    setMenu({ row, top: box.bottom + 4, right: document.documentElement.clientWidth - box.right });
    panel.showPopover();
  }
  /** Drawn first, so a menu near the bottom of the window can be moved up to fit, and takes the keyboard. */
  const placed = () => { const panel = popover.current; if (panel === null) return; const over = panel.getBoundingClientRect().bottom - window.innerHeight + 8; if (over > 0) setMenu(was => was === null ? null : { ...was, top: was.top - over }); panel.querySelector("button")?.focus(); };
  const choose = (then: (row: OutreachRow) => void) => () => { const row = menu?.row; popover.current?.hidePopover(); if (row !== undefined) then(current(row)); };
  async function book(row: OutreachRow) {
    setError(null);
    try { setOpened({ kind: "book", start: await readResponse(await fetch(`/api/recurring/outreach/visit?${new URLSearchParams({ seriesId: row.seriesId, dueDate: row.dueDate }).toString()}`), visitStart) }); }
    catch (cause) { setError(errorMessage(cause, "The visit could not be opened. Try again.")); }
  }

  const check = (rows: readonly OutreachRow[], label: string) => { const on = rows.filter(row => selected.has(row.key)).length;
    return <input type="checkbox" aria-label={label} checked={rows.length > 0 && on === rows.length} ref={element => { if (element !== null) element.indeterminate = on > 0 && on < rows.length; }} onChange={event => select(rows, event.target.checked)} />; };
  const columns = open ? 7 : 6;
  const line = (row: OutreachRow) => { const due = dueText(row.dueDate, today);
    return <tr key={row.key} data-cycle={row.key} data-selected={selected.has(row.key) || undefined}>
      {open && <td>{check([row], `Select ${row.customer}`)}</td>}
      <td><Link href={customerHref(row.accountNumber)}>{row.customer}</Link>{row.demo && <span className={styles.demo}>Demo Data</span>}<small>Acct {row.accountNumber}, {row.city}</small></td>
      <td>{row.workOrderType !== null && <TypeTag label={row.workOrderType} background={pastelOf(pastels, row.workOrderType)} />}<span className={styles.service}>{serviceOf(row)}</span><small>{row.repeats}</small></td>
      <td>{shortDate(row.dueDate)}{open && <small data-problem={due.late || undefined}>{due.text}</small>}</td>
      {open ? <td><span data-problem={(row.reach.text === null && row.reach.email === null) || undefined}>{row.reach.label}</span></td>
        : <td>{row.visit === null ? <span className={styles.quiet}>No visit</span> : <><Link href={customerHref(row.accountNumber, "work-orders", row.visit.orderNumber)}>Order {row.visit.orderNumber}</Link><small>{row.visit.when ?? "No day yet"}</small></>}</td>}
      <td>{row.technician?.name ?? <span className={styles.quiet}>{open ? "No preference" : "Not assigned"}</span>}</td>
      <td><div className={styles.outreachCell}><Standing row={row} onContact={() => setOpened({ kind: "contact", row })} />
        <button type="button" className={styles.more} aria-label={`More for ${row.customer}, ${serviceOf(row)}`} aria-haspopup="true" onClick={event => openMenu(row, event.currentTarget)}><EllipsisVertical size={16} aria-hidden /></button></div></td>
    </tr>; };
  const section = (group: RowGroup<OutreachRow>) => { const all = expanded.has(group.key), hidden = all ? 0 : Math.max(0, group.rows.length - SHOWN_ROWS), on = group.rows.filter(row => selected.has(row.key)).length;
    return <tbody key={group.key} data-group={group.key}>
      <tr className={styles.group}>{open && <td>{check(group.rows, `Select ${group.label}`)}</td>}<th colSpan={open ? columns - 1 : columns} scope="rowgroup" data-tone={group.tone ?? undefined}>{group.label}<span>{on > 0 ? `${on} of ${group.rows.length} selected` : group.rows.length}</span></th></tr>
      {(all ? group.rows : group.rows.slice(0, SHOWN_ROWS)).map(line)}
      {hidden > 0 && <tr className={styles.showMore}><td colSpan={columns}><button type="button" onClick={() => setExpanded(new Set([...expanded, group.key]))}>Show {hidden} More</button></td></tr>}
    </tbody>; };

  const next = DUE_WINDOWS.find(item => item > days);
  const empty = filtering ? <PanelEmpty icon={SearchX} title="No Visits Match These Filters" actions={<Button variant="outlined" onClick={() => setFilters(NO_FILTERS)}>Clear Filters</Button>}>None of the {data.rows.length} visits here match.</PanelEmpty>
    : !data.plans ? <PanelEmpty icon={Repeat} title="No Recurring Work Orders Yet" actions={<Button variant="outlined" href="/customers">Find a Customer</Button>}>Create one from a customer&apos;s Work Orders page, and its due visits come here.</PanelEmpty>
    : tab !== "not-notified" ? <PanelEmpty icon={CircleCheck} title="Nothing Here">{about.nothing}</PanelEmpty>
      : <PanelEmpty icon={CircleCheck} title="You're All Caught Up" actions={<>{counts.waiting > 0 && <Button variant="outlined" href={tabHref("waiting")}>View Waiting for Reply</Button>}{next !== undefined && <Button variant="outlined" href={tabHref(tab, next)}>Show Next {next} Days</Button>}</>}>
        No recurring visit due in the next {days} days waits to be notified.</PanelEmpty>;
  const windows = tab === "not-notified" ? DUE_WINDOWS : tab === "completed" ? DONE_WINDOWS : null, target = menu?.row ?? null;

  return <>
    <nav className={styles.tabs} aria-label="Outreach">{OUTREACH_TABS.map(item => <Link key={item.key} href={tabHref(item.key)} aria-current={item.key === tab ? "page" : undefined}>{item.label}<span>{counts[item.key]}</span></Link>)}</nav>
    {!sending && <p className={styles.banner} role="note"><strong>Sending is off.</strong> No text or email provider is set up, so a notice is only recorded and nobody is contacted. Call customers, and log each call from its row.</p>}
    <FilterBar canClear={filtering} onClear={() => setFilters(NO_FILTERS)}>
      <SelectField label="Work Order Type" value={filters.type} options={distinct(data.rows.map(row => row.workOrderType))} onChange={set("type")} />
      <SelectField label="Technician" value={filters.technician} options={distinct(data.rows.map(row => row.technician?.name))} onChange={set("technician")} />
      <SelectField label="Branch" value={filters.branch} options={distinct(data.rows.map(row => row.branch))} onChange={set("branch")} />
      <SelectField label="City / ZIP" value={filters.city} options={distinct(data.rows.map(row => row.city))} onChange={set("city")} />
      <SelectField label="Outreach Status" value={filters.status} options={distinct(data.rows.map(row => OUTREACH_STATUSES[row.status].label))} onChange={set("status")} />
    </FilterBar>
    {error !== null && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.layout} data-panel={notifying !== null || undefined}>
      <Panel className={styles.list} label={about.title(days)}>
        <div className={styles.head}><div><h2>{about.title(days)}<span>{shown.length}</span></h2><p>{about.note}</p></div>
          {windows !== null && <div className={styles.window}><ChoiceField label={tab === "completed" ? "Completed" : "Due Window"} value={String(days)} options={windows.map(item => ({ value: String(item), label: tab === "completed" ? `Last ${item} Days` : `Next ${item} Days` }))} onChange={value => router.push(tabHref(tab, Number(value)))} /></div>}</div>
        {open && shown.length > 0 && <div className={styles.bulk}>{check(shown, "Select all")}<span><strong>{picked.length === 0 ? `Select All ${shown.length}` : `${picked.length} Selected`}</strong>{picked.length > 0 && <> of {shown.length} <button type="button" onClick={() => select(data.rows, false)}>Clear</button></>}</span>
          <div><Button variant="outlined" onClick={() => exportCallList(picked.length === 0 ? shown : picked, today)}>Export Call List</Button>
            <Button variant="outlined" disabled={picked.length === 0} onClick={() => setOpened({ kind: "skip", rows: picked })}>Skip</Button>
            <Button disabled={picked.length === 0 || notifying?.done === false} onClick={() => notify(picked)}>{picked.length === 0 ? "Notify Customers" : `Notify ${picked.length} ${picked.length === 1 ? "Customer" : "Customers"}`}</Button></div></div>}
        {shown.length === 0 ? empty : <div className={styles.scroll}><table className={styles.table}>
          <thead><tr>{open && <th><span className="sr-only">Selected</span></th>}<th>Customer</th><th>Service</th><th>Due</th><th>{open ? "Reach Via" : "Visit"}</th><th>Technician</th><th>Customer Outreach</th></tr></thead>
          {groups.map(section)}
        </table></div>}
      </Panel>
      {notifying !== null && <NotifyPanel key={notifying.id} data={data} rows={batch} onContact={row => setOpened({ kind: "contact", row })} onClose={() => { setNotifying(null); }} onNotified={() => { setSelected(new Set()); setNotifying(was => was === null ? null : { ...was, done: true }); refresh(); }} />}
    </div>
    <div ref={popover} popover="auto" className={styles.menu} style={menu === null ? undefined : { top: menu.top, right: menu.right }} onToggle={event => { if (event.newState === "open") placed(); }} aria-label={target === null ? undefined : `More for ${target.customer}`} role="group">
      {target !== null && <>{open && <><button type="button" onClick={choose(row => notify([row]))}>Notify Customer</button><button type="button" onClick={choose(row => setOpened({ kind: "call", row }))}>Log a Call</button>
        <button type="button" onClick={choose(row => void book(row))}>Book Visit for Customer</button></>}
        <button type="button" onClick={choose(row => setOpened({ kind: "contact", row }))}>Edit Contact</button><button type="button" onClick={choose(row => setOpened({ kind: "history", row }))}>View Outreach History</button>
        {open && <><hr />{target.reminders?.stopped === false && target.nextReminder !== null && <button type="button" onClick={choose(row => setOpened({ kind: "stop", row }))}>Stop Reminders</button>}
          <button type="button" onClick={choose(row => setOpened({ kind: "skip", rows: [row] }))}>Skip This Visit</button></>}</>}
    </div>
    {opened?.kind === "call" && <CallWindow row={opened.row} onClose={() => setOpened(null)} onDone={done} />}
    {opened?.kind === "contact" && <ContactWindow row={current(opened.row)} onClose={() => setOpened(null)} />}
    {opened?.kind === "stop" && <StopWindow row={opened.row} onClose={() => setOpened(null)} onDone={done} />}
    {opened?.kind === "skip" && <SkipWindow rows={opened.rows} onClose={() => setOpened(null)} onDone={done} />}
    {opened?.kind === "history" && <HistoryDrawer row={current(opened.row)} open={isOpen(tabOf(current(opened.row).status))} onClose={() => setOpened(null)} onContact={() => setOpened({ kind: "contact", row: opened.row })} onStop={() => setOpened({ kind: "stop", row: opened.row })} />}
    {opened?.kind === "book" && <WorkOrderDialog {...opened.start.order} visit={opened.start.visit} onClose={() => { setOpened(null); refresh(); }} onDone={done} />}
    {note}
  </>;
}
