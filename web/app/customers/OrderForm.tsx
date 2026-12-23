"use client";

import { Minus, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { AccountContact } from "@/lib/accountName";
import { formatTenDigitPhone, tenDigitPhone } from "@/lib/phone";
import { codeMinutes, MAX_DURATION_MIN, type ReasonCodeTime } from "@/lib/reasonCodesCore";
import { FieldFrame, InputField, NoteField } from "@/app/portal/ui/fields";
import ReasonCodePicker, { type ReasonCodeOption } from "@/app/work-orders/schedule/ReasonCodePicker";
import type { Allotted, WorkOrderDraft } from "@/app/work-orders/schedule/WorkOrderColumns";
import styles from "./customers.module.css";

export type OrderDraft = WorkOrderDraft & AccountContact & { showBalance: boolean };

/** What a contact still needs, or null when the work order can be taken in for them. */
export const contactProblem = (contact: AccountContact): string | null =>
  contact.firstName.trim() === "" || contact.lastName.trim() === "" ? "Enter the contact's first and last name."
    : tenDigitPhone(contact.phone) === null ? "Enter the contact's 10-digit phone number." : contact.email.trim() === "" ? "Enter the contact's email." : null;

/** How far a press of less or more moves the time: to the next quarter hour. */
const STEP_MIN = 15;

/** The minutes allotted: the reason codes' own until others are typed or stepped to. The buffer planned with them is never said. */
function TimeAllotted({ typed, codes, allotted, locked, onChange }: {
  typed: string | null; codes: readonly ReasonCodeTime[]; allotted: Allotted; locked: boolean; onChange: (typed: string | null) => void;
}) {
  const id = useId(), own = codeMinutes(codes);
  const shown = typed ?? (own === null ? "" : String(own));
  const now = /^\d+$/.test(shown.trim()) ? Number(shown.trim()) : null;
  /** Back at the codes' own minutes, the time follows the codes again. */
  const give = (minutes: number) => onChange(minutes === own ? null : String(minutes));
  const less = now === null ? null : (Math.ceil(now / STEP_MIN) - 1) * STEP_MIN, more = now === null ? null : (Math.floor(now / STEP_MIN) + 1) * STEP_MIN;
  const problem = allotted !== null && "problem" in allotted ? allotted.problem : null;
  return <>
    <FieldFrame id={id} label="Time Allotted" empty={shown === ""} prompt>
      <div className={styles.minutes}>
        <input id={id} inputMode="numeric" autoComplete="off" maxLength={4} value={shown} placeholder="Add" aria-describedby={`${id}-unit`} aria-invalid={problem !== null || undefined}
          style={{ width: `${shown === "" ? 4 : shown.length}ch` }} onChange={event => onChange(event.target.value)} />
        <label htmlFor={id} id={`${id}-unit`}>{shown === "" ? null : "min"}</label>
        <button type="button" aria-label="Less time" disabled={locked || less === null || less < STEP_MIN} onClick={() => { if (less !== null) give(less); }}><Minus size={13} aria-hidden /></button>
        <button type="button" aria-label="More time" disabled={locked || more === null || more > MAX_DURATION_MIN} onClick={() => { if (more !== null) give(more); }}><Plus size={13} aria-hidden /></button>
      </div>
    </FieldFrame>
    {typed !== null && own !== null && now !== own && <button type="button" className={styles.underRow} disabled={locked} onClick={() => onChange(null)}>Reset to {own} min</button>}
    {problem !== null && <p className={styles.error} role="alert">{problem}</p>}
  </>;
}

/** A checkbox as a row of the form: its name at the left, and what ticking it does beside the box when that needs saying. */
function CheckRow({ label, checked, disabled, onChange, title, children }: { label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void; title?: string; children?: ReactNode }) {
  return <label className={styles.tickRow} title={title}><span>{label}</span><span><input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />{children}</span></label>;
}

/** Who the visit is for: said in three lines while it is complete, and typed in once it is asked to be changed. */
function Contact({ contact, locked, open, onOpen, onChange }: {
  contact: AccountContact; locked: boolean; open: boolean; onOpen: (open: boolean) => void; onChange: (changed: Partial<AccountContact>) => void;
}) {
  const fields = useRef<HTMLFieldSetElement>(null), asked = useRef(false);
  // Opened from Edit, the first name is what is typed next.
  useEffect(() => { if (open && asked.current) fields.current?.querySelector("input")?.focus(); asked.current = false; }, [open]);
  if (!open) return <div className={styles.contactRow} role="group" aria-label="Contact">
    <span>Contact</span>
    <div><strong>{contact.firstName.trim()} {contact.lastName.trim()}</strong><span>{contact.phone}</span><span>{contact.email.trim()}</span></div>
    {!locked && <button type="button" onClick={() => { asked.current = true; onOpen(true); }}>Edit<span className="sr-only"> Contact</span></button>}
  </div>;
  return <fieldset ref={fields} className={styles.rows} data-fields="rows" disabled={locked} aria-label="Contact">
    <InputField label="First Name" required value={contact.firstName} onChange={firstName => onChange({ firstName })} />
    <InputField label="Last Name" required value={contact.lastName} onChange={lastName => onChange({ lastName })} />
    <InputField label="Phone" required type="tel" value={contact.phone} onChange={value => onChange({ phone: formatTenDigitPhone(value) })} />
    <InputField label="Email" required type="email" value={contact.email} onChange={email => onChange({ email })} />
    {contactProblem(contact) === null && <button type="button" className={styles.underRow} onClick={() => onOpen(false)}>Done<span className="sr-only"> Editing Contact</span></button>}
  </fieldset>;
}

/**
 * The work order as it is typed, in rows from who it is for to the ticket. The contact is kept as it was once the work
 * order is saved (`saved`); the rest can be changed until it is booked.
 */
export function OrderForm({ draft, services, codes, allotted, balance, locked, saved, onChange }: {
  draft: OrderDraft; services: ReasonCodeOption[]; /** The reason codes chosen so far. */ codes: readonly ReasonCodeTime[]; allotted: Allotted;
  /** What the customer owes, as the ticket would show it; null when it was not imported. */
  balance: string | null; locked: boolean; saved: boolean; onChange: (changed: Partial<OrderDraft>) => void;
}) {
  const [open, setOpen] = useState(() => contactProblem(draft) !== null);
  return <>
    <Contact contact={draft} locked={locked || saved} open={open && !saved} onOpen={setOpen} onChange={onChange} />
    <fieldset className={styles.rows} data-fields="rows" disabled={locked} aria-label="Work Order">
      <ReasonCodePicker options={services} value={draft.reasonCodes} disabled={locked} brief onChange={reasonCodes => onChange({ reasonCodes })} />
      <TimeAllotted typed={draft.allotted} codes={codes} allotted={allotted} locked={locked} onChange={value => onChange({ allotted: value })} />
      <InputField label="Work Order Type" prompt="Add" maxLength={80} value={draft.workOrderType} onChange={workOrderType => onChange({ workOrderType })} />
      <InputField label="Purchase Order" prompt="Add" maxLength={80} value={draft.purchaseOrder} onChange={purchaseOrder => onChange({ purchaseOrder })} />
      <CheckRow label="Call First" checked={draft.callFirst === true} disabled={locked} onChange={callFirst => onChange({ callFirst })} />
    </fieldset>
    <fieldset className={styles.orderRequest} disabled={locked} aria-label="Notes">
      <NoteField label="Customer Request" prompt="What the customer asked for, and anything the technician should know" compact maxLength={1000} value={draft.customerRequest} onChange={customerRequest => onChange({ customerRequest })} />
    </fieldset>
    <CheckRow label="Balance" checked={draft.showBalance} disabled={locked} onChange={showBalance => onChange({ showBalance })}
      title={balance === null ? "No balance has been imported for this customer, so the ticket will say it is not given." : "The ticket shows the balance as of the day it is printed."}>
      Show on the Ticket<small>{balance ?? "Not Imported"}</small></CheckRow>
  </>;
}
