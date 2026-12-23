"use client";

import { Check } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import type { AccountContact } from "@/lib/accountName";
import { formatTenDigitPhone, tenDigitPhone } from "@/lib/phone";
import { InputField, NoteField } from "@/app/portal/ui/fields";
import ReasonCodePicker, { canAddCode, type ReasonCodeOption } from "@/app/work-orders/schedule/ReasonCodePicker";
import type { WorkOrderDraft } from "@/app/work-orders/schedule/WorkOrderColumns";
import WorkOrderTypeField from "@/app/work-orders/schedule/WorkOrderTypeField";
import styles from "./customers.module.css";

/** The work order as it is typed. How long it takes is not among it: the reason codes say, or the recurring plan it is for. */
export type OrderDraft = Omit<WorkOrderDraft, "allotted"> & AccountContact & { showBalance: boolean };

/** What a contact still needs, or null when the work order can be taken in for them. */
export const contactProblem = (contact: AccountContact): string | null =>
  contact.firstName.trim() === "" || contact.lastName.trim() === "" ? "Enter the contact's first and last name."
    : tenDigitPhone(contact.phone) === null ? "Enter the contact's 10-digit phone number." : contact.email.trim() === "" ? "Enter the contact's email." : null;

/** The window's three steps, in order. */
export type OrderStep = 1 | 2 | 3;

/** One step under its number, which becomes a check once the step is done. `now` is the step being worked on, and `action` what can be done from its heading. */
export function Step({ step, now, name, action, children, ref }: { step: OrderStep; now: OrderStep; name: string; action: ReactNode; children: ReactNode; ref?: Ref<HTMLElement> }) {
  const id = useId(), state = step < now ? "done" : step === now ? "now" : "later";
  return <section ref={ref} className={styles.step} data-step={state} aria-labelledby={id} aria-current={state === "now" ? "step" : undefined}>
    <span className={styles.stepMark} aria-hidden>{state === "done" ? <Check size={15} strokeWidth={2.5} /> : step}</span>
    <div><header><h3 id={id}>{name}{state === "done" && <span className="sr-only">, done</span>}</h3>{action}</header>{children}</div>
  </section>;
}

function Tick({ label, checked, onChange, title }: { label: string; checked: boolean; onChange: (checked: boolean) => void; title?: string }) {
  return <label className={styles.tick} title={title}><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{label}</label>;
}

/** Who the visit is for: said in two lines while it is complete, and typed in once it is asked to be changed. Once the work order is saved it stays as it was. */
function CustomerStep({ contact, now, locked, saved, onChange }: { contact: AccountContact; now: OrderStep; locked: boolean; saved: boolean; onChange: (changed: Partial<AccountContact>) => void }) {
  const complete = contactProblem(contact) === null;
  const [open, setOpen] = useState(!complete);
  const fields = useRef<HTMLFieldSetElement>(null), asked = useRef(false), editing = open && !saved;
  // Opened from Edit, the first name is what is typed next.
  useEffect(() => { if (editing && asked.current) fields.current?.querySelector("input")?.focus(); asked.current = false; }, [editing]);
  return <Step step={1} now={now} name="Customer" action={saved || (editing && !complete) ? null
    : <button type="button" disabled={locked} onClick={() => { asked.current = !editing; setOpen(!editing); }}>{editing ? <>Done<span className="sr-only"> Editing Customer</span></> : <>Edit<span className="sr-only"> Customer</span></>}</button>}>
    {!editing ? <p className={styles.contact}><strong>{contact.firstName.trim()} {contact.lastName.trim()}</strong><span>{contact.phone}</span><span>{contact.email.trim()}</span></p>
      : <fieldset ref={fields} className={styles.stepFields} data-fields="boxes" disabled={locked} aria-label="Contact">
        <div className={styles.stepPair}>
          <InputField label="First Name" required value={contact.firstName} onChange={firstName => onChange({ firstName })} />
          <InputField label="Last Name" required value={contact.lastName} onChange={lastName => onChange({ lastName })} />
        </div>
        <InputField label="Phone" required type="tel" value={contact.phone} onChange={value => onChange({ phone: formatTenDigitPhone(value) })} />
        <InputField label="Email" required type="email" value={contact.email} onChange={email => onChange({ email })} />
      </fieldset>}
  </Step>;
}

/** What the visit is for, which can be changed until it is booked. */
function WorkOrderStep({ draft, services, types, balance, now, locked, onChange }: {
  draft: OrderDraft; services: ReasonCodeOption[]; types: readonly string[]; balance: string | null; now: OrderStep; locked: boolean; onChange: (changed: Partial<OrderDraft>) => void;
}) {
  const fields = useRef<HTMLFieldSetElement>(null), added = useRef(false), count = draft.reasonCodes.length;
  // A reason code asked for from the heading is what is chosen next. The codes' fields come first in the step.
  useEffect(() => { if (added.current) fields.current?.querySelectorAll<HTMLInputElement>('[role="combobox"]')[count - 1]?.focus(); added.current = false; }, [count]);
  return <Step step={2} now={now} name="Work Order" action={canAddCode(draft.reasonCodes)
    && <button type="button" disabled={locked} onClick={() => { added.current = true; onChange({ reasonCodes: [...draft.reasonCodes, ""] }); }}>Add Another Reason Code</button>}>
    <fieldset ref={fields} className={styles.stepFields} data-fields="boxes" disabled={locked} aria-label="Work Order Details">
      <ReasonCodePicker options={services} value={draft.reasonCodes} disabled={locked} compact onChange={reasonCodes => onChange({ reasonCodes })} />
      <div className={styles.stepPair}>
        <WorkOrderTypeField types={types} value={draft.workOrderType} disabled={locked} onChange={workOrderType => onChange({ workOrderType })} />
        <InputField label="Purchase Order" maxLength={80} value={draft.purchaseOrder} onChange={purchaseOrder => onChange({ purchaseOrder })} />
      </div>
      <NoteField label="Customer Request" prompt="What the customer asked for, and anything the technician should know" compact maxLength={1000} value={draft.customerRequest} onChange={customerRequest => onChange({ customerRequest })} />
      <div className={styles.ticks}>
        <Tick label="Call First" checked={draft.callFirst === true} onChange={callFirst => onChange({ callFirst })} />
        <Tick label="Show Balance on the Ticket" checked={draft.showBalance} onChange={showBalance => onChange({ showBalance })}
          title={balance === null ? "No balance has been imported for this customer, so the ticket will say it is not given." : `The ticket shows the balance as of the day it is printed. It is ${balance} now.`} />
      </div>
    </fieldset>
  </Step>;
}

/** The window's first two steps: who the work order is for, filled in from the account, and what it is. */
export function OrderForm({ draft, services, types, balance, now, locked, saved, onChange }: {
  draft: OrderDraft; services: ReasonCodeOption[]; /** The work order types to choose from. */ types: readonly string[];
  /** What the customer owes, as the ticket would show it; null when it was not imported. */
  balance: string | null; now: OrderStep; locked: boolean; saved: boolean; onChange: (changed: Partial<OrderDraft>) => void;
}) {
  return <>
    <CustomerStep contact={draft} now={now} locked={locked} saved={saved} onChange={onChange} />
    <WorkOrderStep draft={draft} services={services} types={types} balance={balance} now={now} locked={locked} onChange={onChange} />
  </>;
}
