"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { errorMessage } from "@/lib/contracts";
import { dueText } from "@/lib/customerDataCore";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { seriesEnded, seriesSaved, type SeriesInput } from "@/lib/recurringContracts";
import { intervalText, MAX_VISITS, NEVER, ownFields, planEnded, PREFERRED_TIMES, repeatText, TEMPLATE_FIELD_NAMES, visitPlan, type PlanEnd, type PreferredTime } from "@/lib/recurringPlanCore";
import type { CustomerSeries, SeriesChoices } from "@/lib/recurringSeries";
import { sameDraft } from "@/lib/syncedDraftCore";
import { NEW_VISIT, orNull, readVisit, suggestedTime, visitDraftOf, type VisitDraft } from "@/lib/visitDraftCore";
import { durationLabel } from "@/lib/workOrdersDayCore";
import { CodeLines } from "@/app/work-orders/WorkOrderList";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import { Button, ChangedElsewhere, OrderKind } from "@/app/portal/ui";
import { customerApi, send } from "./browser";
import { ChoiceField, InputField } from "./fields";
import { Confirm, Modal, ModalForm, QuitConfirm } from "./Modal";
import { useNotice } from "./useNotice";
import { RepeatFields, VisitFields } from "./VisitFields";
import styles from "./customers.module.css";

type Ends = "never" | "on" | "after";
interface Draft extends VisitDraft { templateId: string; firstVisitDate: string; ends: Ends; endDate: string; endVisits: string; technicianId: string; time: PreferredTime | ""; purchaseOrder: string }
const NEW_SERIES: Draft = { ...NEW_VISIT, templateId: "", firstVisitDate: "", ends: "never", endDate: "", endVisits: "", technicianId: "", time: "", purchaseOrder: "" };
const draftOf = (series: CustomerSeries): Draft => ({ ...visitDraftOf(series), templateId: series.template?.id ?? "", firstVisitDate: series.firstVisitDate, ends: series.endDate !== null ? "on" : series.endAfterVisits !== null ? "after" : "never",
  endDate: series.endDate ?? "", endVisits: series.endAfterVisits === null ? "" : String(series.endAfterVisits), technicianId: series.preferredTechnician?.id ?? "", time: series.preferredTime ?? "", purchaseOrder: series.purchaseOrder ?? "" });

const SHOWN_VISITS = 4;
const TIME_OPTIONS = [{ value: "" as const, label: "Any time" }, { value: "MORNING" as const, label: PREFERRED_TIMES.MORNING }, { value: "AFTERNOON" as const, label: PREFERRED_TIMES.AFTERNOON }];
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

/** The end a draft describes, or what it still needs. */
function readEnd(draft: Draft, visitsDone: number): { end: PlanEnd } | { problem: string } {
  if (draft.ends === "never") return { end: NEVER };
  if (draft.ends === "on") return draft.endDate === "" ? { problem: "Choose the day it ends on." } : { end: { ...NEVER, endDate: draft.endDate } };
  const visits = /^\d{1,3}$/.test(draft.endVisits.trim()) ? Number(draft.endVisits.trim()) : 0;
  return visits < 1 || visits > MAX_VISITS ? { problem: `Give the number of visits, from 1 to ${MAX_VISITS}.` } : { end: { ...NEVER, endAfterVisits: visits, visitsDone } };
}

export interface RecurringFor { accountNumber: string; who: string; today: string; choices: SeriesChoices }

function RecurringDialog({ accountNumber, who, today, choices, series, onClose, onDone }: RecurringFor & { series: CustomerSeries | null; onClose: () => void; onDone: (message: string) => void }) {
  const latest = series === null || !series.running ? null : draftOf(series);
  const { draft, setDraft, edited, changedElsewhere, removed, loadLatest } = useSyncedDraft<Draft>(latest, latest ?? NEW_SERIES);
  // A new one has no record to follow, so it is never "removed elsewhere".
  const gone = series !== null && removed;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quitting, setQuitting] = useState(false);
  const refresh = useLiveRefresh();
  const id = useId();
  useLiveHold(busy);
  const set = (changed: Partial<Draft>) => { setDraft(current => ({ ...current, ...changed })); setError(null); };

  const templates = choices.templates.map(item => ({ value: item.id, label: item.name }));
  const kept = series?.template ?? null;
  const options = [{ value: "", label: "No template" }, ...templates, ...(kept === null || templates.some(item => item.value === kept.id) ? [] : [{ value: kept.id, label: `${kept.name}, retired` }])];
  const template = choices.templates.find(item => item.id === draft.templateId);
  const technicians = [{ value: "", label: "Any technician" }, ...choices.technicians.map(item => ({ value: item.id, label: item.name }))];
  const prefers = series?.preferredTechnician ?? null;
  if (prefers !== null && !technicians.some(item => item.value === prefers.id)) technicians.push({ value: prefers.id, label: `${prefers.name}, no longer active` });

  const suggested = suggestedTime(draft, choices.codes), read = readVisit(draft, suggested), ending = readEnd(draft, series?.visitsDone ?? 0), lastVisitDate = series?.lastVisitDate ?? null;
  const own = template === undefined || "problem" in read ? [] : ownFields(template, read.visit);
  const recurrence = draft.interval === "" || (draft.firstVisitDate === "" && lastVisitDate === null) ? null : { intervalUnit: draft.intervalUnit, intervalCount: Number(draft.interval), startDate: draft.firstVisitDate, lastVisitDate,
    skippedDue: series !== null && draft.firstVisitDate === series.firstVisitDate ? series.skippedDue : null };
  const plan = recurrence === null || "problem" in ending ? null : visitPlan(recurrence, ending.end, SHOWN_VISITS);
  const problem = draft.firstVisitDate === "" ? "Choose when the first visit is due." : "problem" in read ? read.problem : "problem" in ending ? ending.problem
    : plan?.dates.length === 0 ? "It ends before its next visit is due. Give a later end." : null;

  const leave = () => { if (busy) return; if (gone || (series === null ? sameDraft(draft, NEW_SERIES) : !edited)) onClose(); else setQuitting(true); };
  async function save() {
    if (problem !== null || "problem" in read || "problem" in ending) { setError(problem); return; }
    if (changedElsewhere) { setError("Load their changes before saving."); return; }
    setBusy(true); setError(null);
    try {
      const body: SeriesInput = { ...read.visit, templateId: orNull(draft.templateId), purchaseOrder: orNull(draft.purchaseOrder), firstVisitDate: draft.firstVisitDate, endDate: ending.end.endDate, endAfterVisits: ending.end.endAfterVisits,
        preferredTechnicianId: orNull(draft.technicianId), preferredTime: draft.time === "" ? null : draft.time, revision: series?.revision ?? null };
      const { dueDate } = await (series === null ? send(customerApi(accountNumber, "recurring"), "POST", body, seriesSaved) : send(customerApi(accountNumber, `recurring/${encodeURIComponent(series.id)}`), "PATCH", body, seriesSaved));
      refresh();
      onDone(series === null ? `The recurring work order was created. Its first visit is due ${shortDate(dueDate)}.` : `The recurring work order was saved. Its next visit is due ${shortDate(dueDate)}.`);
    } catch (cause) { setError(errorMessage(cause, "The recurring work order could not be saved. Try again.")); setBusy(false); }
  }

  if (gone) return <Modal title="Edit Recurring Work Order" note={who} onClose={onClose} size="narrow"><p className={styles.hint} role="status">This recurring work order was ended elsewhere.</p>
    <div className={styles.formActions}><Button onClick={onClose}>Close</Button></div></Modal>;
  const summary = [template?.name, draft.interval === "" ? undefined : repeatText(draft.intervalUnit, Number(draft.interval)).toLowerCase(), draft.firstVisitDate === "" || lastVisitDate !== null ? undefined : `from ${shortDate(draft.firstVisitDate)}`].filter(Boolean).join(", ");
  return <Modal title={series === null ? "New Recurring Work Order" : "Edit Recurring Work Order"} note={who} onClose={leave} size="wide">
    <ModalForm action={series === null ? "Create Recurring Work Order" : "Save Changes"} ready={problem === null && !changedElsewhere} summary={problem ?? summary} busy={busy} error={error} onCancel={leave} onSubmit={() => void save()}>
      {changedElsewhere && <ChangedElsewhere message="This recurring work order was changed elsewhere while you were editing." onLoad={loadLatest} />}
      <div className={styles.recurring}>
        <div>
          <section className={styles.formSection}><h3>Template</h3>
            <ChoiceField label="Template" value={draft.templateId} options={options} onChange={templateId => { const chosen = choices.templates.find(item => item.id === templateId); set({ templateId, ...(chosen === undefined ? {} : visitDraftOf(chosen)) }); }} />
            <p className={styles.hint}>{choices.templates.length === 0 ? "There are no templates yet. You can fill in the details below without one." : template === undefined ? "Fills in the work order details and how often it repeats. You can still change them for this customer."
              : own.length === 0 ? `Filled in from ${template.name}. What you change here is for this customer only.` : `Changed for this customer: ${own.map(field => TEMPLATE_FIELD_NAMES[field]).join(", ")}. A later change to the template leaves ${own.length === 1 ? "it" : "them"} alone.`}
              {" "}<Link href="/work-orders/recurring/templates">Manage Templates</Link></p>
          </section>
          <section className={styles.formSection}><h3>Repeat</h3>
            <div className={styles.fieldTrio}>
              <InputField label="First Visit Due" type="date" value={draft.firstVisitDate} required disabled={lastVisitDate !== null} onChange={firstVisitDate => set({ firstVisitDate })} />
              <RepeatFields draft={draft} onChange={set} />
            </div>
            {lastVisitDate !== null && <p className={styles.hint}>Its last visit was {shortDate(lastVisitDate)}, and the next is counted from that day.</p>}
            <fieldset className={styles.ends}><legend>Ends</legend>
              <span><label className={styles.check}><input type="radio" name={`${id}-ends`} checked={draft.ends === "never"} onChange={() => set({ ends: "never" })} />Never</label></span>
              <span><label className={styles.check}><input type="radio" name={`${id}-ends`} checked={draft.ends === "on"} onChange={() => set({ ends: "on" })} />On</label>
                <InputField label="End Date" type="date" value={draft.endDate} min={today} onChange={endDate => set({ ends: "on", endDate })} /></span>
              <span><label className={styles.check}><input type="radio" name={`${id}-ends`} checked={draft.ends === "after"} onChange={() => set({ ends: "after" })} />After</label>
                <InputField label="Visits" value={draft.endVisits} maxLength={3} inputMode="numeric" onChange={endVisits => set({ ends: "after", endVisits })} /></span>
            </fieldset>
            <div className={styles.fieldPair}>
              <ChoiceField label="Preferred Technician" value={draft.technicianId} options={technicians} onChange={technicianId => set({ technicianId })} />
              <ChoiceField label="Preferred Time" value={draft.time} options={TIME_OPTIONS} onChange={time => set({ time })} />
            </div>
            <p className={styles.hint}>Preferences are shown when a visit is booked. Another technician or time can still be chosen.</p>
          </section>
          <section className={styles.formSection}><h3>Work Order Details</h3>
            <VisitFields draft={draft} codes={choices.codes} types={choices.types} suggested={suggested} onChange={set} />
            <InputField label="Purchase Order (Optional)" value={draft.purchaseOrder} maxLength={80} onChange={purchaseOrder => set({ purchaseOrder })} />
          </section>
        </div>
        <aside className={styles.plan} aria-label="Visit Plan"><h3>Visit Plan</h3>
          {plan === null ? <p className={styles.hint}>Choose the first visit&apos;s date and how often it repeats to see the visits ahead.</p>
            : plan.dates.length === 0 ? <p className={styles.hint}>No visit is due before it ends.</p> : <><ol>{plan.dates.map((date, index) => <li key={date}><span aria-hidden>{index + 1}</span>
              <span>{weekday(date)} {shortDate(date)}{index === 0 && <small>{dueText(date, today).text}</small>}</span></li>)}</ol>
              <p className={styles.hint}>{plan.more ? `Then every ${intervalText(draft.intervalUnit, Number(draft.interval))}, ${draft.ends === "never" ? "with no end" : draft.ends === "on" ? `until ${shortDate(draft.endDate)}` : `${draft.endVisits.trim()} visits in all`}.` : "Then it ends."}</p></>}
          <h3>What Happens Next</h3>
          <ul><li>Each visit shows under Recurring when it comes due, to be reserved and booked.</li><li>Finalizing a visit sets the next one, counted from the day it was done.</li></ul>
        </aside>
      </div>
    </ModalForm>
    {quitting && <QuitConfirm what={series === null ? "adding this recurring work order" : "editing this recurring work order"} stay="Continue Editing" onStay={() => setQuitting(false)} onQuit={onClose} />}
  </Modal>;
}

/** Opens the New Recurring Work Order window, from the page's head. */
export function NewRecurringButton(props: RecurringFor) {
  const [open, setOpen] = useState(false);
  const { tell, note } = useNotice();
  return <>
    <Button variant="text" onClick={() => setOpen(true)}>Create Recurring Work Order</Button>
    {open && <RecurringDialog {...props} series={null} onClose={() => setOpen(false)} onDone={message => { setOpen(false); tell(message); }} />}
    {note}
  </>;
}

const endText = (series: CustomerSeries) => series.endDate !== null ? `Ends on ${shortDate(series.endDate)}` : series.endAfterVisits !== null ? `${series.visitsDone ?? 0} of ${series.endAfterVisits} visits done` : "No end";

/** A customer's recurring work orders, each to change or end. Nothing is drawn for a customer without any. */
export function RecurringWorkOrders({ rows, ...props }: RecurringFor & { rows: CustomerSeries[] }) {
  const [open, setOpen] = useState<{ id: string; what: "edit" | "end" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { tell, note } = useNotice();
  const refresh = useLiveRefresh();
  useLiveHold(busy);
  const chosen = open === null ? undefined : rows.find(row => row.id === open.id);
  const show = (id: string, what: "edit" | "end") => { setError(null); setOpen({ id, what }); };
  async function end(series: CustomerSeries) {
    setBusy(true); setError(null);
    try {
      await send(customerApi(props.accountNumber, `recurring/${encodeURIComponent(series.id)}`), "DELETE", undefined, seriesEnded);
      refresh(); setOpen(null); tell("The recurring work order was ended.");
    } catch (cause) { setError(errorMessage(cause, "The recurring work order could not be ended. Try again.")); }
    finally { setBusy(false); }
  }
  if (rows.length === 0) return null;
  return <section className={styles.recurringList} aria-labelledby="recurring-work-orders"><h2 id="recurring-work-orders">Recurring Work Orders</h2>
    <div className={styles.tablePanel}><table className={styles.table}>
      <thead><tr><th>Type</th><th>Reason Codes</th><th>Repeats</th><th>Last Visit</th><th>Next Due</th><th>Time Allotted</th><th>Preferences</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{rows.map(row => { const due = dueText(row.dueDate, props.today); return <tr key={row.id} data-recurring={row.id} data-ended={row.running ? undefined : true}>
        <td><OrderKind codes={row.codes} type={row.workOrderType} none="Not given" />{row.template !== null && <small>{row.template.name}</small>}</td>
        <td><CodeLines codes={row.codes} none="None" /></td>
        <td>{repeatText(row.intervalUnit, row.intervalCount)}{row.running && <small>{endText(row)}</small>}</td>
        <td>{row.lastVisitDate === null ? <span className={styles.quiet}>None yet</span> : shortDate(row.lastVisitDate)}</td>
        <td>{row.running ? <>{shortDate(row.dueDate)}<small className={due.late ? styles.dueLate : undefined}>{due.text}</small></> : planEnded(row.dueDate, row) ? "Finished" : "Ended"}</td>
        <td>{row.minutes === null ? <span className={styles.quiet}>Not known</span> : durationLabel(row.minutes)}</td>
        <td>{[row.preferredTechnician?.name, row.preferredTime === null ? undefined : PREFERRED_TIMES[row.preferredTime]].filter(Boolean).join(", ") || <span className={styles.quiet}>None</span>}</td>
        <td>{row.running && <span className={styles.cardActions}><Button variant="text" onClick={() => show(row.id, "edit")}>Edit</Button><Button variant="text" onClick={() => show(row.id, "end")}>End</Button></span>}</td>
      </tr>; })}</tbody>
    </table></div>
    {open?.what === "edit" && chosen !== undefined && <RecurringDialog key={chosen.id} {...props} series={chosen} onClose={() => setOpen(null)} onDone={message => { setOpen(null); tell(message); }} />}
    {open?.what === "end" && chosen?.running === true && <Confirm title="End this recurring work order?" note="No more visits come due, and a time reserved for one is given back. Its past visits and booked work orders stay." stay="Keep It" go={busy ? "Ending..." : "End Recurring Work Order"}
      busy={busy} error={error} onStay={() => setOpen(null)} onGo={() => void end(chosen)} />}
    {note}
  </section>;
}
