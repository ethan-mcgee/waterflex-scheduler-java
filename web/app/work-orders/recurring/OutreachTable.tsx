import Link from "next/link";
import type { ReactNode } from "react";
import { dueText } from "@/lib/customerDataCore";
import { customerHref } from "@/lib/customerSections";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import type { OutreachRow } from "@/lib/outreach";
import { OUTREACH_STATUSES, reminderText, type OutreachTab, type RowGroup } from "@/lib/outreachCore";
import { formatStoredPhone } from "@/lib/phone";
import { OrderKind } from "@/app/portal/ui";
import { scheduleHref } from "@/app/work-orders/schedule/scheduleHref";
import styles from "./outreach.module.css";

/** A group shows this many rows until it is opened. */
const SHOWN_ROWS = 8;

export const serviceOf = (row: OutreachRow) => row.codes[0]?.name ?? "";
export function phoneOf({ contact }: OutreachRow): string | null { const phone = contact.profile.phone ?? contact.phone; return phone === null ? null : formatStoredPhone(phone); }
/** Whether nobody can be written to for a row. */
export const unreachable = (row: OutreachRow) => row.reach.text === null && row.reach.email === null;
/** The Schedule, with a visit's work order ready to place, on the day that was reserved for it if there was one. */
const placeHref = ({ jobId, schedule }: NonNullable<OutreachRow["visit"]>) => `/work-orders/schedule?${new URLSearchParams({ ...(schedule === null ? {} : schedule), placeJob: jobId }).toString()}`;

/** Where a customer stands: the status, what is behind it, and the one thing to do about it. */
function Standing({ row, onContact, onHistory }: { row: OutreachRow; onContact: () => void; onHistory: () => void }) {
  const phone = phoneOf(row), reminders = reminderText(row, row.reminders), { status, visit, booked } = row, closed = status === "DONE" || status === "SKIPPED" || status === "ENDED";
  const line = status === "NOT_SENT" ? "Sending was off, so nobody was contacted" : status === "PROBLEM" ? row.problem : status === "SCHEDULED" ? row.sendsAt?.text ?? null
    : status === "WAITING" && reminders !== null ? reminders : status === "WAITING" || status === "NO_RESPONSE" ? [reminders, row.lastContact === null ? null : `${reminders === null ? "Last" : "last"} contact ${shortDate(row.lastContact)}`].filter(Boolean).join(" · ")
    : closed ? row.nextDue === null ? "No next visit" : `Next due ${shortDate(row.nextDue)}`
    : booked !== null ? `Booked ${shortDate(booked.on)}${booked.by === null ? "" : ` by ${booked.by}`}` : null;
  const order = visit === null ? null : customerHref(row.accountNumber, "work-orders", visit.orderNumber);
  const action: ReactNode = status === "PROBLEM" ? <button type="button" onClick={onContact}>Edit Contact</button>
    : status === "NO_RESPONSE" ? phone === null ? <small>No phone on file</small> : <a href={`tel:${phone.replace(/[^0-9+]/g, "")}`}>Call {phone}</a>
    : status === "TO_REVIEW" ? <Link href="/work-orders/outstanding">Review the Visit</Link> : status === "TO_LOCATE" ? <Link href="/work-orders/follow-up">Open Follow-Up</Link>
    : status === "TO_PLACE" && visit !== null ? <Link href={placeHref(visit)}>Place on the Schedule</Link>
    : status === "BOOKED" && visit !== null && visit.schedule !== null ? <Link href={scheduleHref({ ...visit.schedule, view: "day" })}>View on Schedule</Link>
    : status === "DONE" && order !== null ? <Link href={order}>View Work Order</Link> : closed ? <button type="button" onClick={onHistory}>View History</button> : null;
  return <div className={styles.standing}><span className={styles.pill} data-status={status}>{closed ? "Completed" : OUTREACH_STATUSES[status].label}</span>
    {line !== null && line !== "" && <small data-problem={status === "PROBLEM" || undefined}>{line}</small>}{action}</div>;
}

interface Column { head: string; cell: (row: OutreachRow) => ReactNode }

/** What a tab's table shows, as the design has it. Beside the notify panel it is what decides whom to notify. */
function columnsOf(tab: OutreachTab, narrow: boolean, { today, reserved, onContact, onHistory }: { today: string; reserved: (row: OutreachRow) => ReactNode; onContact: (row: OutreachRow) => void; onHistory: (row: OutreachRow) => void }): Column[] {
  const open = tab !== "booked" && tab !== "completed", none = (text: string) => <span className={styles.quiet}>{text}</span>;
  const customer: Column = { head: "Customer", cell: row => <><Link href={customerHref(row.accountNumber)}>{row.customer}</Link>{" "}{row.demo && <span className={styles.demo}>Demo Data</span>}<small>Acct {row.accountNumber} · {row.place}</small></> };
  const type: Column = { head: "Type", cell: row => <OrderKind codes={row.codes} type={row.workOrderType} /> };
  const service: Column = { head: "Service", cell: serviceOf };
  const both: Column = { head: "Service", cell: row => <><OrderKind codes={row.codes} type={row.workOrderType} /><span className={styles.service}>{serviceOf(row)}</span></> };
  const due: Column = { head: "Due", cell: row => { const { text, late } = dueText(row.dueDate, today); return <span className={styles.short}>{shortDate(row.dueDate)}{open && <small data-problem={late || undefined}>{text}</small>}</span>; } };
  const reach: Column = { head: "Reach Via", cell: row => <span className={styles.short} data-problem={unreachable(row) || undefined}>{row.reach.label}</span> };
  const outreach: Column = { head: "Customer Outreach", cell: row => <Standing row={row} onContact={() => onContact(row)} onHistory={() => onHistory(row)} /> };
  if (open && narrow) return [customer, both, due, reach];
  if (tab === "not-notified") return [customer, both, due, reach, { head: "Customer Outreach", cell: row => <>{outreach.cell(row)}{reserved(row)}</> }];
  if (open) return [customer, type, due, { head: "Booking", cell: row => reserved(row) ?? <>Not booked{row.status === "SCHEDULED" ? <small>Not sent yet</small> : row.status === "PROBLEM" ? <small data-problem>Not delivered</small> : null}</> }, service, outreach];
  const order: Column = { head: "Order", cell: ({ visit, accountNumber }) => visit === null ? none("None") : <Link className={styles.order} href={customerHref(accountNumber, "work-orders", visit.orderNumber)}>#{visit.orderNumber}</Link> };
  const technician: Column = { head: "Technician", cell: row => row.technician?.name ?? (tab === "booked" ? <span className={styles.attention}>Not assigned</span> : none("None")) };
  if (tab === "booked") return [order, customer, type, due, { head: "Visit", cell: ({ visit }) => visit === null || visit.day === null ? <span className={styles.attention}>No day yet</span> : <span className={styles.short}>{visit.day}{visit.time !== null && <small>{visit.time}</small>}</span> }, technician, service, outreach];
  const outcome: Column = { head: "Outcome", cell: row => { const label = OUTREACH_STATUSES[row.status].label, detail = row.closed?.reason ?? (row.visit === null || row.visit.finalizedBy === null ? null : `Finalized by ${row.visit.finalizedBy}`);
    return <><span className={row.status === "DONE" ? styles.short : `${styles.short} ${styles.quiet}`}>{label}{row.closedOn !== null && ` · ${shortDate(row.closedOn)}`}</span>{detail !== null && <small>{detail}</small>}</>; } };
  return [order, customer, type, due, outcome, technician, service, outreach];
}

/** A tab's due visits in their groups. `check` draws the boxes of the tabs whose rows can be chosen, and `action` a group's own link. */
export default function OutreachTable({ tab, groups, narrow, today, selected, expanded, onExpand, check, action, reserved, menu, onContact, onHistory }: {
  tab: OutreachTab; groups: readonly RowGroup<OutreachRow>[]; narrow: boolean; today: string; selected: ReadonlySet<string>; expanded: ReadonlySet<string>; onExpand: (key: string) => void;
  check: ((rows: readonly OutreachRow[], label: string) => ReactNode) | null; action: (group: RowGroup<OutreachRow>) => ReactNode; reserved: (row: OutreachRow) => ReactNode; menu: (row: OutreachRow) => ReactNode;
  onContact: (row: OutreachRow) => void; onHistory: (row: OutreachRow) => void;
}) {
  const columns = columnsOf(tab, narrow, { today, reserved, onContact, onHistory }), width = columns.length + 1 + (check === null ? 0 : 1);
  return <div className={styles.scroll}><table className={styles.table} data-tab={tab}>
    <thead><tr>{check !== null && <th className={styles.check}><span className="sr-only">Selected</span></th>}{columns.map(column => <th key={column.head}>{column.head}</th>)}<th className={styles.menuCell}><span className="sr-only">Actions</span></th></tr></thead>
    {groups.map(group => {
      const all = expanded.has(group.key), shown = all ? group.rows : group.rows.slice(0, SHOWN_ROWS), hidden = group.rows.length - shown.length, on = group.rows.filter(row => selected.has(row.key)).length, act = action(group);
      return <tbody key={group.key} data-group={group.key}>
        <tr className={styles.group}>{check !== null && <td className={styles.check}>{check(group.rows, `Select ${group.label}`)}</td>}
          <th colSpan={check === null ? width : width - 1} scope="rowgroup" data-tone={group.tone ?? undefined}><div>{group.label}<span>· {on > 0 ? `${on} of ${group.rows.length} selected` : group.rows.length}</span>{act}</div></th></tr>
        {shown.map(row => <tr key={row.key} data-cycle={row.key} data-selected={selected.has(row.key) || undefined}>
          {check !== null && <td className={styles.check}>{check([row], `Select ${row.customer}`)}</td>}
          {columns.map(column => <td key={column.head}>{column.cell(row)}</td>)}
          <td className={styles.menuCell}>{menu(row)}</td>
        </tr>)}
        {hidden > 0 && <tr className={styles.showMore}>{check !== null && <td className={styles.check} />}<td colSpan={check === null ? width : width - 1}><button type="button" onClick={() => onExpand(group.key)}>Show {hidden} More</button></td></tr>}
      </tbody>;
    })}
  </table></div>;
}
