"use client";

import ReasonCodePicker, { type ReasonCodeOption } from "@/app/work-orders/schedule/ReasonCodePicker";
import { CheckField, ChoiceField, InputField, NoteField } from "@/app/portal/ui/fields";
import { MAX_DURATION_MIN } from "@/lib/reasonCodesCore";
import type { RecurrenceUnit } from "@/lib/recurringDemandCore";
import { intervalText, MAX_INTERVAL, REPEATS } from "@/lib/recurringPlanCore";
import type { VisitDraft } from "@/lib/visitDraftCore";
import { durationLabel } from "@/lib/workOrdersDayCore";
import styles from "./customers.module.css";

type Change<D> = (changed: Partial<D>) => void;

/** The times offered: every quarter of an hour, up to the longest a visit may take. */
const TIMES = Array.from({ length: Math.floor(MAX_DURATION_MIN / 15) }, (_, index) => String((index + 1) * 15));

/** The choices of a visit's time: what its reason codes suggest first, and a time of its own that is not a quarter hour kept among the rest. */
function timeOptions(allotted: string | null, suggested: number | null) {
  const own = allotted === null || !/^\d+$/.test(allotted) || TIMES.includes(allotted) ? [] : [allotted];
  return [...(suggested === null ? [] : [{ value: "", label: `${durationLabel(suggested)} (suggested)` }]),
    ...[...TIMES, ...own].sort((a, b) => Number(a) - Number(b)).map(value => ({ value, label: durationLabel(Number(value)) }))];
}

/** What each visit of a recurring work order is: its type, time, reason codes, request and ticket options. */
export function VisitFields({ draft, codes, types, suggested, purchaseOrder, requestHint, onChange }: {
  draft: VisitDraft; codes: ReasonCodeOption[]; types: readonly string[]; suggested: number | null;
  /** A customer's own purchase order, beside the request; a template has none. */
  purchaseOrder?: { value: string; onChange: (value: string) => void }; requestHint?: string; onChange: Change<VisitDraft>;
}) {
  const request = <NoteField compact label="Customer Request (Optional)" prompt="Describe customer request" hint={requestHint} value={draft.customerRequest} maxLength={1000} onChange={customerRequest => onChange({ customerRequest })} />;
  return <>
    <div className={styles.fieldPair}>
      <InputField label="Work Order Type" prompt="Enter work order type" value={draft.workOrderType} maxLength={80} required suggestions={types} onChange={workOrderType => onChange({ workOrderType })} />
      <ChoiceField label="Time Allotted" prompt="Select time allotted" required value={draft.allotted ?? ""} options={timeOptions(draft.allotted, suggested)} onChange={value => onChange({ allotted: value === "" ? null : value })} />
    </div>
    <ReasonCodePicker options={codes} value={draft.reasonCodes} disabled={false} onChange={reasonCodes => onChange({ reasonCodes })} />
    {purchaseOrder === undefined ? request : <div className={styles.fieldPair}>{request}
      <InputField label="Purchase Order (Optional)" value={purchaseOrder.value} maxLength={80} onChange={purchaseOrder.onChange} /></div>}
    <div className={styles.checkRow}>
      <CheckField label="Display Current Outstanding Balance on the Ticket" checked={draft.showBalance} onChange={showBalance => onChange({ showBalance })} />
      <CheckField label="Call First" checked={draft.callFirst} onChange={callFirst => onChange({ callFirst })} />
    </div>
  </>;
}

/** Weekly or monthly, and every how many. A change of unit asks for the number again: 26 weeks is not 26 months. */
export function RepeatFields({ draft, onChange }: { draft: Pick<VisitDraft, "intervalUnit" | "interval">; onChange: Change<Pick<VisitDraft, "intervalUnit" | "interval">> }) {
  return <>
    <ChoiceField<RecurrenceUnit> label="Repeats" value={draft.intervalUnit} options={REPEATS} onChange={intervalUnit => onChange({ intervalUnit, interval: "" })} />
    <ChoiceField label="Every" prompt="Select how often" required value={draft.interval} onChange={interval => onChange({ interval })}
      options={Array.from({ length: MAX_INTERVAL[draft.intervalUnit] }, (_, index) => ({ value: String(index + 1), label: intervalText(draft.intervalUnit, index + 1) }))} />
  </>;
}
