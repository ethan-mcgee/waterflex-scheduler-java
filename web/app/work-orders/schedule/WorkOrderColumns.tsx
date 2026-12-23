"use client";

import { codeMinutes, MAX_DURATION_MIN, MIN_DURATION_MIN, plannedMinutes, TOO_LONG, type ReasonCodeTime } from "@/lib/reasonCodesCore";
import { CheckField, InputField, NoteField } from "@/app/portal/ui/fields";
import ReasonCodePicker, { type ReasonCodeOption } from "./ReasonCodePicker";
import styles from "./workOrderForm.module.css";

/** The work order as the new and edit windows hold it while it is typed. */
export interface WorkOrderDraft {
  /** The reason codes in order; "" is a place not chosen yet. */
  reasonCodes: string[];
  /** The dispatcher's time allotted as typed, or null to follow the codes' minutes. */
  allotted: string | null;
  workOrderType: string;
  purchaseOrder: string;
  /** The one note: what the customer asked for and anything the technician should know. */
  customerRequest: string;
  /** Null for a work order taken in before the field existed, kept as it was until the box is changed. */
  callFirst: boolean | null;
}

/** The time allotted the form would send, or why it cannot be sent; null while no reason code is chosen. */
export type Allotted = { minutes: number; overridden: boolean } | { problem: string } | null;

/** `codes` are the ones chosen, whose buffer the scheduler adds to the minutes: it is never shown, but the day must hold both. */
export function allottedTime(draft: Pick<WorkOrderDraft, "allotted">, codes: readonly ReasonCodeTime[]): Allotted {
  const plain = codeMinutes(codes), tooLong = (minutes: number) => (plannedMinutes(codes, minutes) ?? minutes) > MAX_DURATION_MIN;
  if (draft.allotted === null) {
    if (plain === null) return null;
    return tooLong(plain) ? { problem: TOO_LONG.codes(plain) } : { minutes: plain, overridden: false };
  }
  const minutes = /^\d+$/.test(draft.allotted.trim()) ? Number(draft.allotted.trim()) : Number.NaN;
  if (!Number.isSafeInteger(minutes) || minutes < MIN_DURATION_MIN || minutes > MAX_DURATION_MIN)
    return { problem: `Time allotted must be a whole number of minutes from ${MIN_DURATION_MIN} to ${MAX_DURATION_MIN}.` };
  return tooLong(minutes) ? { problem: TOO_LONG.typed } : { minutes, overridden: minutes !== plain };
}

type Change = <K extends keyof WorkOrderDraft>(field: K, value: WorkOrderDraft[K]) => void;

/** The second column: reason codes, their minutes or the ones allotted instead, type, purchase order and call first. */
export function WorkOrderColumn({ fieldId, services, draft, suggested, allotted, locked, onChange }: {
  fieldId: string; services: ReasonCodeOption[]; draft: WorkOrderDraft; suggested: number | null; allotted: Allotted; locked: boolean; onChange: Change;
}) {
  return <fieldset className={styles.column} aria-label="Work Order" disabled={locked}>
    <p className={styles.columnTitle}>2. Work Order</p>
    <ReasonCodePicker options={services} value={draft.reasonCodes} disabled={locked} onChange={codes => onChange("reasonCodes", codes)} />
    <div className={styles.row}>
      <InputField label="Time Allotted (min)" inputMode="numeric" value={draft.allotted ?? (suggested === null ? "" : String(suggested))} describedBy={`${fieldId}-allotted-hint`} onChange={value => onChange("allotted", value)} />
      <InputField label="Work Order Type" maxLength={80} value={draft.workOrderType} onChange={value => onChange("workOrderType", value)} />
    </div>
    <div id={`${fieldId}-allotted-hint`} className={styles.fieldHint}>
      {suggested === null ? "Choose a reason code to see the suggested time." : `Suggested from the reason codes: ${suggested} min.`}
      {draft.allotted !== null && suggested !== null && <> <button type="button" className={styles.inlineButton}
        onClick={() => onChange("allotted", null)}>Use the Suggested Time</button></>}
    </div>
    {allotted !== null && "problem" in allotted && <div role="alert" className={styles.error}>{allotted.problem}</div>}
    <div className={styles.row}>
      <InputField label="Purchase Order" maxLength={80} value={draft.purchaseOrder} onChange={value => onChange("purchaseOrder", value)} />
      <CheckField label="Call First" checked={draft.callFirst === true} disabled={locked} onChange={value => onChange("callFirst", value)} />
    </div>
  </fieldset>;
}

/** The customer request, along the bottom of the first two columns. */
export function RequestNote({ value, locked, onChange }: { value: string; locked: boolean; onChange: Change }) {
  return <fieldset className={`${styles.column} ${styles.notes}`} aria-label="Notes" disabled={locked}>
    <NoteField label="Customer Request" prompt="What the customer asked for, and anything the technician should know" rows={2} maxLength={1000} value={value} onChange={text => onChange("customerRequest", text)} />
  </fieldset>;
}
