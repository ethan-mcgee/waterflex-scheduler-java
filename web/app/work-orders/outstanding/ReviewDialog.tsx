"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { errorMessage } from "@/lib/contracts";
import { MAX_STAFF_NAME } from "@/lib/customerTasksCore";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { ticketTotals } from "@/lib/deliveryCore";
import { money } from "@/lib/moneyCore";
import { reviewFinalized, reviewSaved } from "@/lib/reviewContracts";
import type { OpenReview } from "@/lib/workOrderReviews";
import { blankCharge, blankEquipment, chargeAmounts, CONDITIONS, EMPTY_REVIEW, emptyCharge, emptyEquipment, MAX_RESULT_CODES, MAX_REVIEW_NOTES, MAX_REVIEW_ROWS, MAX_REVIEW_TEXT, priceText, REVIEW_STEPS, reviewProblem,
  STEP_TITLES, storedDraft, type ChargeDraft, type EquipmentDraft, type ReviewDraft } from "@/lib/workOrderReviewCore";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { Button, ChangedElsewhere } from "@/app/portal/ui";
import { CheckField, ChoiceField, InputField, NoteField, SelectField } from "@/app/portal/ui/fields";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import { rememberStaffName, send, staffName } from "@/app/customers/browser";
import { Confirm, Modal, WindowFoot } from "@/app/customers/Modal";
import { scheduleHref } from "../schedule/scheduleHref";
import styles from "@/app/customers/customers.module.css";
import own from "./review.module.css";

type Change = (changed: Partial<ReviewDraft>) => void;
interface StepProps { review: OpenReview; draft: ReviewDraft; set: Change }

/** Replaces row `index`; a list whose rows are all empty is stored as none, and drawn as one empty row. */
function changeRow<T extends object>(rows: readonly T[], index: number, changed: Partial<T>, blank: (row: T) => boolean): T[] {
  const next = rows.map((row, at) => at === index ? { ...row, ...changed } : row);
  return next.every(blank) ? [] : next;
}

function RepairStep({ review, draft, set }: StepProps) {
  const setCode = (index: number, code: string) => set({ resultCodes: draft.resultCodes.map((item, at) => at === index ? code : item) });
  return <>
    <div className={styles.fieldPair}>
      <InputField label="Actual Start (Optional)" type="time" value={draft.start} onChange={start => set({ start })} />
      <InputField label="Actual End (Optional)" type="time" value={draft.end} onChange={end => set({ end })} />
    </div>
    <p className={styles.hint}>Planned for {review.plannedText}. <button type="button" className={own.inline} onClick={() => set(review.planned)}>Use Planned Times</button></p>
    {review.resultCodes.length === 0 ? <p className={styles.error} role="alert">This dealership has no result codes yet, and a review needs one. <Link className={own.inline} href="/settings/result-codes">Add Result Codes</Link></p>
      : draft.resultCodes.map((code, index) => <div key={index} className={draft.resultCodes.length > 1 ? own.withRemove : undefined}>
        <ChoiceField label={index === 0 ? "Result Code" : `Result Code ${index + 1}`} prompt="Select result code" required value={code} onChange={value => setCode(index, value)}
          options={review.resultCodes.map(item => ({ value: item.code, label: `${item.code} ${item.name}` }))} />
        {draft.resultCodes.length > 1 && <button type="button" className={styles.iconButton} aria-label={`Remove result code ${index + 1}`} onClick={() => set({ resultCodes: draft.resultCodes.filter((_, at) => at !== index) })}><Trash2 size={15} aria-hidden /></button>}
      </div>)}
    {review.resultCodes.length > draft.resultCodes.length && draft.resultCodes.length < MAX_RESULT_CODES && draft.resultCodes.every(code => code !== "")
      && <button type="button" className={`${styles.addLine} ${own.add}`} onClick={() => set({ resultCodes: [...draft.resultCodes, ""] })}>Add Another Result Code</button>}
    <NoteField label="Technician Notes (Optional)" prompt="Describe what was done" value={draft.notes} maxLength={MAX_REVIEW_NOTES} onChange={notes => set({ notes })} />
    {review.metroId !== null && <p className={styles.hint}>If the visit did not happen, <Link className={own.inline} href={scheduleHref({ metroId: review.metroId, view: "day", date: review.visitDate })}>open it on the Schedule</Link> instead.</p>}
  </>;
}

function EquipmentStep({ review, draft, set }: StepProps) {
  const rows = draft.equipment.length === 0 ? [emptyEquipment()] : draft.equipment;
  const change = (index: number, changed: Partial<EquipmentDraft>) => set({ equipment: changeRow(rows, index, changed, blankEquipment) });
  return <>
    {rows.map((row, index) => {
      const record = review.equipment.find(item => item.id === row.equipmentId), onFile = record?.condition ?? null;
      const conditions = [...new Set<string>([...CONDITIONS, ...(row.condition === "" ? [] : [row.condition])])];
      return <fieldset key={index} className={own.item} data-equipment={index + 1}>
        <legend className={rows.length === 1 ? "sr-only" : undefined}>Equipment {index + 1}</legend>
        {review.equipment.length > 0 && <SelectField label="Customer Equipment" prompt="Select equipment" emptyLabel="Not on the customer's list" value={row.equipmentId} onChange={equipmentId => change(index, { equipmentId, description: review.equipment.find(item => item.id === equipmentId)?.description ?? "" })}
          options={review.equipment.map(item => ({ value: item.id, label: item.serialNumber === null ? item.description : `${item.description}, ${item.serialNumber}` }))} />}
        {row.equipmentId === "" && <InputField label="Description" prompt="Describe the equipment, if it is not on the list" value={row.description} maxLength={MAX_REVIEW_TEXT} onChange={description => change(index, { description })} />}
        <SelectField label="Condition (Optional)" prompt="Select equipment condition" emptyLabel="Not given" value={row.condition} onChange={condition => change(index, { condition })} options={conditions.map(value => ({ value, label: value }))} />
        <InputField label="Purchase Date (Optional)" type="date" value={row.purchaseDate} onChange={purchaseDate => change(index, { purchaseDate })} />
        <InputField label="Price (Optional)" prompt="Enter price" inputMode="decimal" value={row.price} maxLength={16} onChange={price => change(index, { price })} />
        <InputField label="Warranty Period (Optional)" prompt="Enter warranty period" value={row.warranty} maxLength={MAX_REVIEW_TEXT} onChange={warranty => change(index, { warranty })} />
        <InputField label="Vendor Invoice Number (Optional)" prompt="Enter vendor invoice number" value={row.vendorInvoiceNumber} maxLength={MAX_REVIEW_TEXT} onChange={vendorInvoiceNumber => change(index, { vendorInvoiceNumber })} />
        {onFile !== null && <p className={styles.hint}>WaterFlex has its condition as {onFile}.</p>}
        {!blankEquipment(row) && <button type="button" className={own.remove} onClick={() => { const left = rows.filter((_, at) => at !== index); set({ equipment: left.every(blankEquipment) ? [] : left }); }}>Remove Equipment {index + 1}</button>}
      </fieldset>;
    })}
    {rows.length < MAX_REVIEW_ROWS && !rows.some(blankEquipment) && <button type="button" className={`${styles.addLine} ${own.add}`} onClick={() => set({ equipment: [...rows, emptyEquipment()] })}>Add More Equipment</button>}
    <p className={styles.hint}>Leave this empty when no equipment was serviced. It is kept with the work order; the customer&apos;s equipment list is WaterFlex&apos;s and does not change.</p>
  </>;
}

function ChargesStep({ review, draft, set }: StepProps) {
  const rows = draft.charges.length === 0 ? [emptyCharge()] : draft.charges;
  const change = (index: number, changed: Partial<ChargeDraft>) => set({ charges: changeRow(rows, index, changed, blankCharge) });
  const lines = rows.map(row => ({ row, amounts: chargeAmounts(row, review.products.find(product => product.id === row.productId)?.taxFree ?? review.taxExempt) }));
  const filled = lines.filter(line => !blankCharge(line.row)), totals = ticketTotals(filled.flatMap(line => line.amounts === null ? [] : [line.amounts]));
  // A sum is shown once every charge has its amount; before that it would be short, or $0.00 for nothing.
  const priced = filled.length > 0 && filled.every(line => line.amounts !== null);
  return <section className={styles.items} aria-labelledby="review-charges"><h3 id="review-charges">Parts and Charges</h3>
    <table className={styles.table}>
      <thead><tr><th>Quantity</th><th>Product</th><th className={styles.number}>Unit Price</th><th className={styles.number}>Extended Total</th><th className={styles.number}>Line Tax</th><th><span className="sr-only">Remove</span></th></tr></thead>
      <tbody>{lines.map(({ row, amounts }, index) => <tr key={index} data-charge={index + 1}>
        <td><InputField hideLabel label={`Quantity of charge ${index + 1}`} inputMode="decimal" maxLength={8} value={row.quantity} onChange={quantity => change(index, { quantity })} /></td>
        <td>{review.products.length === 0
          ? <InputField hideLabel label={`Product of charge ${index + 1}`} prompt="Enter product" maxLength={MAX_REVIEW_TEXT} value={row.description} onChange={description => change(index, { description })} />
          : <ChoiceField hideLabel label={`Product of charge ${index + 1}`} prompt={row.productId === "" && row.description !== "" ? row.description : "Select product"} value={row.productId} options={review.products.map(product => ({ value: product.id, label: product.name }))}
            onChange={id => { const chosen = review.products.find(product => product.id === id); change(index, { productId: id, description: chosen?.name ?? "", unitPrice: chosen === undefined || chosen.unitPrice === null ? "" : priceText(chosen.unitPrice) }); }} />}</td>
        <td><InputField hideLabel money label={`Unit price of charge ${index + 1}`} inputMode="decimal" maxLength={12} value={row.unitPrice} onChange={unitPrice => change(index, { unitPrice })} /></td>
        <td className={styles.number}>{amounts !== null && money(amounts.extended)}</td>
        <td className={styles.number}>{amounts !== null && (amounts.tax === null ? <span className={styles.quiet}>Not Known</span> : money(amounts.tax))}</td>
        <td><button type="button" className={styles.iconButton} aria-label={`Remove charge ${index + 1}`} disabled={rows.length === 1 && blankCharge(row)} onClick={() => { const left = rows.filter((_, at) => at !== index); set({ charges: left.every(blankCharge) ? [] : left }); }}><Trash2 size={15} aria-hidden /></button></td>
      </tr>)}</tbody>
    </table>
    {rows.length < MAX_REVIEW_ROWS && !rows.some(blankCharge) && <button type="button" className={`${styles.addLine} ${own.add}`} onClick={() => set({ charges: [...rows, emptyCharge()] })}>Add Another Charge</button>}
    {priced && <p className={styles.ticketTotal}><strong>{totals.total === null ? "Total Before Tax" : "Total"}</strong><span data-charges-total>{money(totals.beforeTax)}</span></p>}
    <p className={styles.hint}>Leave this empty when nothing is charged. The charges are kept with the work order in the portal; WaterFlex is not told to bill them.</p>
  </section>;
}

/**
 * The review of one outstanding visit, in the design's three steps. Continue saves the whole review as a draft, so
 * leaving it half done loses only what was typed since; the last step finalizes it. The draft follows changes made
 * elsewhere, and a save over a newer one is refused.
 */
export default function ReviewDialog({ review, onClose, onDone }: { review: OpenReview; onClose: () => void; onDone: (message: string) => void }) {
  const stored = review.draft ?? EMPTY_REVIEW;
  const { draft, setDraft, edited: unsaved, changedElsewhere, loadLatest, markSaved } = useSyncedDraft<ReviewDraft>(stored, stored);
  // The version the draft was read or last saved at. Versions only grow, so after a save the page's older one is passed over.
  const [savedVersion, setSavedVersion] = useState(review.version);
  const version = Math.max(savedVersion, review.version);
  const [at, setAt] = useState(0);
  const [name, setName] = useState(staffName);
  const [skipped, setSkipped] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const refresh = useLiveRefresh();
  useLiveHold(busy);

  const step = REVIEW_STEPS[at] ?? "repair", last = at === REVIEW_STEPS.length - 1, api = `/api/work-orders/${encodeURIComponent(review.jobId)}`;
  const set: Change = changed => { setDraft(current => ({ ...current, ...changed })); setError(null); };
  const leave = () => { if (busy) return; if (unsaved) setAsking(true); else onClose(); };

  /** Saves what is typed, when it differs from what is stored; false when it could not be. */
  async function save(): Promise<boolean> {
    const problem = reviewProblem(draft, step);
    if (problem !== null) { setError(problem); return false; }
    if (!unsaved && version > 0) return true;
    setBusy(true); setError(null);
    try {
      const saved = await send(`${api}/review`, "POST", { version, draft }, reviewSaved);
      setSavedVersion(saved.version); markSaved(storedDraft(draft)); refresh();
      return true;
    } catch (cause) { setError(errorMessage(cause, "The review could not be saved. Try again.")); refresh(); return false; }
    finally { setBusy(false); }
  }
  async function finalize() {
    const problem = reviewProblem(draft, step) ?? (name.trim() === "" ? "Enter your name, so the archive says who finalized it." : null);
    if (problem !== null) { setError(problem); return; }
    setBusy(true); setError(null);
    try {
      await send(`${api}/finalize`, "POST", { version, draft, finalizedBy: name, seriesIds: review.series.map(series => series.id).filter(id => !skipped.includes(id)) }, reviewFinalized);
      rememberStaffName(name);
      // Still busy: the page's own reload waits until this window is gone.
      onDone(`Work order ${review.orderNumber} was finalized.`);
    } catch (cause) { setError(errorMessage(cause, "The work order could not be finalized. Try again.")); setBusy(false); refresh(); }
  }
  const submit = (event: FormEvent) => { event.preventDefault(); if (busy || changedElsewhere || !ready) return; if (last) void finalize(); else void save().then(saved => { if (saved) setAt(at + 1); }); };

  const parts = { review, draft, set };
  // Equipment and charges may be left empty; a result code and, at the end, a name may not.
  const ready = step === "repair" ? draft.resultCodes.some(code => code !== "") : last ? name.trim() !== "" : true;
  return <Modal title={STEP_TITLES[step]} note={`Work order ${review.orderNumber}, ${review.customer}. ${review.technician} on ${shortDate(review.visitDate)}.`} onClose={leave} {...(last ? { size: "wide" as const } : {})}
    onBack={at > 0 && !busy ? () => { setError(null); setAt(at - 1); } : undefined}>
    <form onSubmit={submit} noValidate><div className={styles.form}>
      {changedElsewhere && <ChangedElsewhere message="This review changed elsewhere." onLoad={() => { loadLatest(); setError(null); }} />}
      {step === "repair" ? <RepairStep {...parts} /> : step === "equipment" ? <EquipmentStep {...parts} /> : <ChargesStep {...parts} />}
      {last && <>
        {review.series.map(series => <div key={series.id}><CheckField label={`Count This as the ${series.name} Visit`} checked={!skipped.includes(series.id)} onChange={counts => setSkipped(counts ? skipped.filter(id => id !== series.id) : [...skipped, series.id])} />
          <p className={styles.hint}>It is due {shortDate(series.dueDate)}. {series.nextDue === null ? "This visit would be its last." : `Counting this visit makes the next one due ${shortDate(series.nextDue)}.`}</p></div>)}
        <InputField label="Finalized By" value={name} maxLength={MAX_STAFF_NAME} required onChange={value => { setName(value); setError(null); }} />
      </>}
      {error !== null && <p className={styles.error} role="alert">{error}</p>}
      <ol className={own.steps} aria-label="Steps">{REVIEW_STEPS.map((item, index) => <li key={item} aria-current={index === at ? "step" : undefined}><span className="sr-only">{STEP_TITLES[item]}</span></li>)}</ol></div>
      <WindowFoot>
        <Button variant="text" disabled={busy} onClick={leave}>Cancel</Button>
        {last && <Button variant="outlined" disabled={busy || changedElsewhere} onClick={() => void save().then(saved => { if (saved) onDone(`The review of work order ${review.orderNumber} was saved.`); })}>Save Draft</Button>}
        <Button type="submit" disabled={busy || changedElsewhere || !ready}>{busy ? "Saving..." : last ? "Finalize" : "Continue"}</Button>
      </WindowFoot>
    </form>
    {asking && <Confirm title="Are you sure you want to quit this review?" note={version > 0 ? "What you entered since it was last saved will be lost." : "Everything you entered will be lost."} stay="Continue Reviewing" go="Quit" onStay={() => setAsking(false)} onGo={onClose} />}
  </Modal>;
}
