"use client";

import { useId } from "react";
import ReasonCodePicker, { type ReasonCodeOption } from "@/app/work-orders/schedule/ReasonCodePicker";
import type { RecurrenceUnit } from "@/lib/recurringDemandCore";
import { intervalText, MAX_INTERVAL, REPEATS } from "@/lib/recurringPlanCore";
import type { VisitDraft } from "@/lib/visitDraftCore";
import { CheckField, ChoiceField, InputField, NoteField } from "./fields";
import styles from "./customers.module.css";

type Change<D> = (changed: Partial<D>) => void;

/** What each visit of a recurring work order is: its type, time, reason codes, request and ticket options. */
export function VisitFields({ draft, codes, types, suggested, onChange }: { draft: VisitDraft; codes: ReasonCodeOption[]; types: readonly string[]; suggested: number | null; onChange: Change<VisitDraft> }) {
  const id = useId();
  return <>
    <div className={styles.fieldPair}>
      <InputField label="Work Order Type" value={draft.workOrderType} maxLength={80} required suggestions={types} onChange={workOrderType => onChange({ workOrderType })} />
      <InputField label="Time Allotted (min)" value={draft.allotted ?? (suggested === null ? "" : String(suggested))} maxLength={4} inputMode="numeric" describedBy={`${id}-time`} onChange={allotted => onChange({ allotted })} />
    </div>
    <p id={`${id}-time`} className={styles.hint}>{suggested === null ? "Choose a reason code to see its suggested time." : `The reason codes suggest ${suggested} min.`}
      {draft.allotted !== null && suggested !== null && <> <button type="button" className={styles.inlineButton} onClick={() => onChange({ allotted: null })}>Use the Suggested Time</button></>}</p>
    <ReasonCodePicker options={codes} value={draft.reasonCodes} disabled={false} onChange={reasonCodes => onChange({ reasonCodes })} />
    <NoteField label="Customer Request (Optional)" value={draft.customerRequest} maxLength={1000} onChange={customerRequest => onChange({ customerRequest })} />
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
    <ChoiceField label="Every" value={draft.interval} onChange={interval => onChange({ interval })}
      options={[{ value: "", label: "Select how often" }, ...Array.from({ length: MAX_INTERVAL[draft.intervalUnit] }, (_, index) => ({ value: String(index + 1), label: intervalText(draft.intervalUnit, index + 1) }))]} />
  </>;
}
