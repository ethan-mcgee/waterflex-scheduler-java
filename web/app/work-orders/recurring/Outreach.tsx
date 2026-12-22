"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { CircleCheck, Repeat, SearchX, TriangleAlert } from "lucide-react";
import { errorMessage, readResponse } from "@/lib/contracts";
import { csvText } from "@/lib/customerDataCore";
import type { OutreachData, OutreachRow } from "@/lib/outreach";
import { groupRows, OUTREACH_STATUSES, OUTREACH_TABS, TAB_WINDOWS, tabOf, windowKey, windowOf, windowText, type OutreachTab, type RowGroup } from "@/lib/outreachCore";
import { visitStart, type VisitStart } from "@/lib/outreachContracts";
import { Button, CloseButton, FilterBar, Panel } from "@/app/portal/ui";
import { ChoiceField, SelectField } from "@/app/portal/ui/fields";
import { RowMenu, type MenuItem } from "@/app/portal/ui/RowMenu";
import { useLiveRefresh } from "@/app/portal/LiveChanges";
import { WorkOrderDialog } from "@/app/customers/AddWorkOrder";
import { PanelEmpty } from "@/app/customers/PanelEmpty";
import { useNotice } from "@/app/customers/useNotice";
import NotifyPanel from "./NotifyPanel";
import OutreachTable, { phoneOf, serviceOf } from "./OutreachTable";
import { CallWindow, CancelSendWindow, ContactWindow, HistoryDrawer, SkipWindow, StopWindow } from "./OutreachWindows";
import { BookReservedWindow, ReleaseWindow, ReservedTime } from "./ReservedTime";
import styles from "./outreach.module.css";

const NO_FILTERS = { type: "", technician: "", branch: "", city: "", status: "" };
type Filters = typeof NO_FILTERS;

const ABOUT: Record<OutreachTab, { title: (days: number | null) => string; note: string; nothing: string }> = {
  "not-notified": { title: days => `Due in the ${windowText("not-notified", days)}`, note: "Select customers to notify them in one batch, or call them and log it.", nothing: "" },
  waiting: { title: () => "Waiting for Reply", note: "Customers were contacted and haven't booked yet. Reminders stop on their own as soon as a visit is booked.", nothing: "Nobody is waiting to reply. A customer comes here once they were really contacted, such as by a call you log." },
  "no-response": { title: () => "No Response", note: "Contacted, with no booking since. Call them, book the visit for them, or skip it.", nothing: "Every customer who was contacted has booked or still has time to reply." },
  booked: { title: () => "Booked", note: "Visits have a work order and reminders have stopped. A visit moves to Completed when it is finalized under Outstanding.", nothing: "No due visit is booked. Book one for a customer from its row under Not Notified." },
  completed: { title: () => "Completed", note: "Visits done or skipped, and plans that ended. The plan's next visit shows up in Not Notified when it's due.", nothing: "No visit was completed in this time." },
};

const PAGE = "/work-orders/recurring";
const tabHref = (tab: OutreachTab, days?: number | null) => `${PAGE}?${new URLSearchParams({ tab, ...(days === undefined ? {} : { days: windowKey(days) }) }).toString()}`;
const distinct = (values: readonly (string | null | undefined)[]) => [...new Set(values.flatMap(value => value === null || value === undefined ? [] : [value]))].sort((a, b) => a.localeCompare(b)).map(value => ({ value, label: value }));
const isOpen = (tab: OutreachTab) => tab !== "booked" && tab !== "completed";
const customers = (count: number) => `${count} ${count === 1 ? "Customer" : "Customers"}`;
/** Whether a row still has reminders to come. */
const reminding = (row: OutreachRow) => row.reminders?.stopped === false && row.nextReminder !== null;

/** Saves the rows as a list to call from, for a spreadsheet. */
function exportCallList(rows: readonly OutreachRow[], today: string) {
  const text = csvText([["Account", "Customer", "Phone", "Email", "Address", "City", "Service", "Type", "Due", "Last Contact", "Outreach"],
    ...rows.map(row => [row.accountNumber, row.customer, phoneOf(row), row.contact.profile.email ?? row.contact.email, row.address, row.city, serviceOf(row), row.workOrderType, row.dueDate, row.lastContact, OUTREACH_STATUSES[row.status].label])]);
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })), link = document.createElement("a");
  link.href = url; link.download = `call-list-${today}.csv`; link.click();
  URL.revokeObjectURL(url);
}

type Opened = { kind: "call" | "contact" | "history" | "reserved" | "release"; row: OutreachRow } | { kind: "skip" | "stop" | "cancel-send"; rows: OutreachRow[] } | { kind: "book"; start: VisitStart };

/** The Recurring page: due visits by how far each customer is with booking theirs, and what staff can do about them. */
export default function Outreach({ data }: { data: OutreachData }) {
  const { tab, days, today, counts, sending } = data, router = useRouter(), refresh = useLiveRefresh(), about = ABOUT[tab], open = isOpen(tab);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** Who the notify panel is for. Once done it only shows what it did, until others are selected. */
  const [notifying, setNotifying] = useState<{ id: number; keys: ReadonlySet<string>; done: boolean } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState<{ title: string; text: string; retry: () => void } | null>(null);
  const { tell, note } = useNotice();

  const filtering = Object.values(filters).some(value => value !== "");
  const shown = data.rows.filter(row => (filters.type === "" || row.workOrderType === filters.type) && (filters.technician === "" || row.technician?.name === filters.technician) && (filters.branch === "" || row.branch === filters.branch)
    && (filters.city === "" || row.city === filters.city) && (filters.status === "" || OUTREACH_STATUSES[row.status].label === filters.status));
  const picked = shown.filter(row => selected.has(row.key)), groups = groupRows(tab, shown, today);
  const batch = notifying === null ? [] : shown.filter(row => notifying.keys.has(row.key));
  // A window goes on showing the row as it is now; once the row has left the tab, as it was.
  const current = (row: OutreachRow) => data.rows.find(item => item.key === row.key) ?? row;
  const set = (field: keyof Filters) => (value: string) => { setFilters(was => ({ ...was, [field]: value })); };
  const select = (rows: readonly OutreachRow[], on: boolean) => { const next = new Set(selected); for (const row of rows) if (on) next.add(row.key); else next.delete(row.key); setSelected(next); setNotifying(was => was === null || was.done || next.size === 0 ? null : { ...was, keys: next }); };
  const notify = (rows: readonly OutreachRow[]) => { const keys = new Set(rows.map(row => row.key)); setSelected(keys); setNotifying(was => ({ id: (was?.id ?? 0) + 1, keys, done: false })); setError(null); };
  const close = () => setOpened(null);
  const done = (message: string) => { close(); setSelected(new Set()); tell(message); refresh(); };

  async function book(row: OutreachRow) {
    setError(null);
    try { setOpened({ kind: "book", start: await readResponse(await fetch(`/api/recurring/outreach/visit?${new URLSearchParams({ seriesId: row.seriesId, dueDate: row.dueDate }).toString()}`), visitStart) }); }
    catch (cause) { setError({ title: "The visit could not be opened", text: errorMessage(cause, "The portal did not answer."), retry: () => void book(row) }); }
  }

  const check = (rows: readonly OutreachRow[], label: string) => { const on = rows.filter(row => selected.has(row.key)).length;
    return <input type="checkbox" aria-label={label} checked={rows.length > 0 && on === rows.length} ref={element => { if (element !== null) element.indeterminate = on > 0 && on < rows.length; }} onChange={event => select(rows, event.target.checked)} />; };
  const menuOf = (row: OutreachRow): MenuItem[][] => [
    open ? [{ label: "Notify Customer", hint: sending ? row.noticesSent === 0 ? `By ${row.reach.label.toLowerCase()}` : `Sends notice ${row.noticesSent + 1} today` : "Only recorded while sending is off", onChoose: () => notify([row]) },
      { label: "Log a Call", onChoose: () => setOpened({ kind: "call", row }) }, { label: "Book Visit for Customer", onChoose: () => void book(row) }] : [],
    [{ label: "Edit Contact", onChoose: () => setOpened({ kind: "contact", row }) }, { label: "View Outreach History", onChoose: () => setOpened({ kind: "history", row }) }],
    open ? [...(row.status === "SCHEDULED" ? [{ label: "Cancel Scheduled Send", hint: "Nothing goes out to this customer", onChoose: () => setOpened({ kind: "cancel-send", rows: [row] }) }] : []),
      ...(reminding(row) ? [{ label: "Stop Reminders", hint: "Keeps the visit in Waiting for Reply", onChoose: () => setOpened({ kind: "stop", rows: [row] }) }] : []),
      { label: "Skip This Visit", hint: "Moves it to Completed", onChoose: () => setOpened({ kind: "skip", rows: [row] }) }] : [],
  ];
  const reserved = (row: OutreachRow): ReactNode => !open || row.reserved === null ? null : <ReservedTime row={row} onBook={() => setOpened({ kind: "reserved", row })} onRelease={() => setOpened({ kind: "release", row })} />;
  const cancelSend = (group: RowGroup<OutreachRow>): ReactNode => !group.key.startsWith("scheduled") ? null : <button type="button" onClick={() => setOpened({ kind: "cancel-send", rows: group.rows })}>Cancel Scheduled Send</button>;

  const { label: windowLabel, days: choices } = TAB_WINDOWS[tab], next = choices.find(item => item !== null && days !== null && item > days) ?? null;
  const within = days === null ? "" : tab === "completed" ? ` completed in the last ${days} days` : tab === "booked" ? ` booked for the next ${days} days` : ` due in the next ${days} days`;
  const empty = filtering ? <PanelEmpty search icon={SearchX} title="No Visits Match These Filters" actions={<Button variant="outlined" onClick={() => setFilters(NO_FILTERS)}>Clear Filters</Button>}>
      {data.rows.length === 0 ? `There are no visits${within}.` : `None of the ${data.rows.length} visits${within} ${data.rows.length === 1 ? "matches" : "match"}. Try a longer window, or clear the filters.`}</PanelEmpty>
    : !data.plans ? <PanelEmpty icon={Repeat} title="No Recurring Work Orders Yet" actions={<Button variant="outlined" href="/customers">Find a Customer</Button>}>Create one from a customer&apos;s Work Orders page, and its due visits come here.</PanelEmpty>
    : tab !== "not-notified" ? <PanelEmpty icon={CircleCheck} title="Nothing Here" actions={next === null ? undefined : <Button variant="outlined" href={tabHref(tab, next)}>Show {windowText(tab, next)}</Button>}>{about.nothing}</PanelEmpty>
      : <PanelEmpty icon={CircleCheck} title="You're All Caught Up" actions={<>{counts.waiting > 0 && <Button variant="text" href={tabHref("waiting")}>View Waiting for Reply</Button>}{next !== null && <Button variant="outlined" href={tabHref(tab, next)}>Show {windowText(tab, next)}</Button>}</>}>
        Every visit{within} has been followed up. New visits appear here as their due date gets closer.</PanelEmpty>;

  const stoppable = picked.filter(reminding), panel = notifying !== null;
  const actions = <div>{!panel && <>
    {tab !== "waiting" && <Button variant="outlined" onClick={() => exportCallList(picked.length === 0 ? shown : picked, today)}>Export Call List</Button>}
    {tab === "waiting" && <Button variant="outlined" disabled={stoppable.length === 0} onClick={() => setOpened({ kind: "stop", rows: stoppable })}>Stop Reminders</Button>}
    <Button variant="outlined" disabled={picked.length === 0} onClick={() => setOpened({ kind: "skip", rows: picked })}>Skip This Visit</Button></>}
    <Button disabled={picked.length === 0 || notifying?.done === false} onClick={() => notify(picked)}>{picked.length === 0 ? "Notify Customers" : `Notify ${customers(picked.length)}`}</Button></div>;

  return <>
    <nav className={styles.tabs} aria-label="Outreach">{OUTREACH_TABS.map(item => <Link key={item.key} href={tabHref(item.key)} aria-current={item.key === tab ? "page" : undefined}>{item.label} · {counts[item.key]}</Link>)}</nav>
    {!sending && <p className={styles.banner} role="note"><strong>Sending is off.</strong> No text or email provider is set up, so a notice is only recorded and nobody is contacted. Call customers, and log each call from its row.</p>}
    <FilterBar canClear={filtering} onClear={() => setFilters(NO_FILTERS)}>
      <SelectField label="Work Order Type" value={filters.type} options={distinct(data.rows.map(row => row.workOrderType))} onChange={set("type")} />
      <SelectField label="Technician" value={filters.technician} options={distinct(data.rows.map(row => row.technician?.name))} onChange={set("technician")} />
      <SelectField label="Branch" value={filters.branch} options={distinct(data.rows.map(row => row.branch))} onChange={set("branch")} />
      <SelectField label="City / ZIP" value={filters.city} options={distinct(data.rows.map(row => row.city))} onChange={set("city")} />
      <SelectField label="Outreach Status" value={filters.status} options={distinct(data.rows.map(row => OUTREACH_STATUSES[row.status].label))} onChange={set("status")} />
    </FilterBar>
    <div className={styles.layout} data-panel={panel || undefined}>
      <Panel className={styles.list} label={about.title(days)}>
        <div className={styles.head}><div><h2>{about.title(days)}<span>{shown.length}</span></h2><p>{about.note}</p></div>
          <div className={styles.window}><ChoiceField label={windowLabel} value={windowKey(days)} options={choices.map(item => ({ value: windowKey(item), label: windowText(tab, item) }))} onChange={value => router.push(tabHref(tab, windowOf(tab, value)))} /></div></div>
        {open && shown.length > 0 && <div className={styles.bulk} data-picked={picked.length > 0 || undefined}>{check(shown, "Select all")}<span><strong>{picked.length === 0 ? `Select All ${shown.length}` : `${picked.length} selected`}</strong>{picked.length > 0 && <> of {shown.length} · <button type="button" onClick={() => select(data.rows, false)}>Clear</button></>}</span>{actions}</div>}
        {shown.length === 0 ? empty : <OutreachTable tab={tab} groups={groups} narrow={panel} today={today} selected={selected} expanded={expanded} onExpand={key => setExpanded(new Set([...expanded, key]))} check={open ? check : null} action={cancelSend} reserved={reserved}
          menu={row => <RowMenu label={`More for ${row.customer}, ${serviceOf(row)}`} groups={menuOf(row)} />} onContact={row => setOpened({ kind: "contact", row })} onHistory={row => setOpened({ kind: "history", row })} />}
      </Panel>
      {notifying !== null && <NotifyPanel key={notifying.id} data={data} rows={batch} onContact={row => setOpened({ kind: "contact", row })} onClose={() => { setNotifying(null); setError(null); }} onFailed={setError}
        onNotified={() => { setSelected(new Set()); setNotifying(was => was === null ? null : { ...was, done: true }); refresh(); }} />}
    </div>
    {error !== null && <div className={styles.failed} role="alert"><TriangleAlert size={18} aria-hidden /><p><strong>{error.title}</strong>{error.text}</p><button type="button" onClick={() => { setError(null); error.retry(); }}>Try Again</button><CloseButton label="Close the message" onClick={() => setError(null)} /></div>}
    {opened?.kind === "call" && <CallWindow row={opened.row} onClose={close} onDone={done} />}
    {opened?.kind === "contact" && <ContactWindow row={current(opened.row)} onClose={close} />}
    {opened?.kind === "reserved" && <BookReservedWindow row={current(opened.row)} onClose={close} onDone={done} />}
    {opened?.kind === "release" && <ReleaseWindow row={current(opened.row)} onClose={close} onDone={done} />}
    {opened?.kind === "stop" && <StopWindow rows={opened.rows} onClose={close} onDone={done} />}
    {opened?.kind === "cancel-send" && <CancelSendWindow rows={opened.rows} onClose={close} onDone={done} />}
    {opened?.kind === "skip" && <SkipWindow rows={opened.rows} onClose={close} onDone={done} />}
    {opened?.kind === "history" && <HistoryDrawer row={current(opened.row)} today={today} open={isOpen(tabOf(current(opened.row).status))} onClose={close} onContact={() => setOpened({ kind: "contact", row: opened.row })} onStop={() => setOpened({ kind: "stop", rows: [opened.row] })}
      onSkip={() => setOpened({ kind: "skip", rows: [current(opened.row)] })} onBook={() => { close(); void book(current(opened.row)); }} />}
    {opened?.kind === "book" && <WorkOrderDialog {...opened.start.order} visit={opened.start.visit} onClose={() => { close(); refresh(); }} onDone={done} />}
    {note}
  </>;
}
