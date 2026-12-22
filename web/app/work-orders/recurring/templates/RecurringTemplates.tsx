"use client";

import Link from "next/link";
import { useState } from "react";
import { Info, Plus, RefreshCw, SearchX } from "lucide-react";
import { errorMessage } from "@/lib/contracts";
import { customerHref } from "@/lib/customerSections";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { MAX_TEMPLATE_NAME, templateDeleted, templateSaved, type TemplateInput } from "@/lib/recurringContracts";
import { repeatText } from "@/lib/recurringPlanCore";
import type { TemplateRow } from "@/lib/recurringTemplates";
import { sameDraft } from "@/lib/syncedDraftCore";
import { NEW_VISIT, readVisit, suggestedTime, visitDraftOf, type VisitDraft } from "@/lib/visitDraftCore";
import { durationLabel } from "@/lib/workOrdersDayCore";
import { send } from "@/app/customers/browser";
import { Confirm, Modal, ModalForm, QuitConfirm, WindowFoot } from "@/app/customers/Modal";
import { PanelEmpty } from "@/app/customers/PanelEmpty";
import { useNotice } from "@/app/customers/useNotice";
import { RepeatFields, VisitFields } from "@/app/customers/VisitFields";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import { Button, ChangedElsewhere, PageHeader, Panel, OrderKind } from "@/app/portal/ui";
import { InputField, SearchField } from "@/app/portal/ui/fields";
import { RowMenu } from "@/app/portal/ui/RowMenu";
import type { ReasonCodeOption } from "@/app/work-orders/schedule/ReasonCodePicker";
import { CodeLines } from "@/app/work-orders/WorkOrderList";
import forms from "@/app/customers/customers.module.css";
import lists from "../outreach.module.css";
import styles from "./templates.module.css";

const API = "/api/recurring/templates";
const customersText = (count: number) => `${count} customer${count === 1 ? "" : "s"}`;
type Draft = VisitDraft & { name: string };
const NEW_TEMPLATE: Draft = { ...NEW_VISIT, name: "" };
const draftOf = (template: TemplateRow): Draft => ({ ...visitDraftOf(template), name: template.name });

function TemplateDialog({ template, codes, types, onClose, onDone }: { template: TemplateRow | null; codes: ReasonCodeOption[]; types: string[]; onClose: () => void; onDone: (message: string) => void }) {
  const latest = template === null ? null : draftOf(template);
  const { draft, setDraft, edited, changedElsewhere, loadLatest } = useSyncedDraft<Draft>(latest, latest ?? NEW_TEMPLATE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quitting, setQuitting] = useState(false);
  const refresh = useLiveRefresh();
  useLiveHold(busy);
  const set = (changed: Partial<Draft>) => { setDraft(current => ({ ...current, ...changed })); setError(null); };
  const suggested = suggestedTime(draft, codes), read = readVisit(draft, suggested), name = draft.name.trim();
  const problem = name === "" ? "Give the template a name." : "problem" in read ? read.problem : null;
  const leave = () => { if (busy) return; if (template === null ? sameDraft(draft, NEW_TEMPLATE) : !edited) onClose(); else setQuitting(true); };
  async function save() {
    if (problem !== null || "problem" in read) { setError(problem); return; }
    if (changedElsewhere) { setError("Load their changes before saving."); return; }
    setBusy(true); setError(null);
    try {
      const body: TemplateInput = { name, ...read.visit, revision: template?.revision ?? null };
      const { followed } = await (template === null ? send(API, "POST", body, templateSaved) : send(`${API}/${encodeURIComponent(template.id)}`, "PATCH", body, templateSaved));
      refresh();
      onDone(template === null ? `The template ${name} was added.` : followed === 0 ? `The template ${name} was saved.` : `The template ${name} was saved, and so were the recurring work orders of ${customersText(followed)}.`);
    } catch (cause) { setError(errorMessage(cause, "The template could not be saved. Try again.")); setBusy(false); }
  }
  return <Modal title={template === null ? "New Template" : "Edit Template"} onClose={leave} layout="work"
    note={template === null ? "Set what the visit is and how often it repeats. Use it for any customer." : `${template.name}, used by ${template.customers.length === 0 ? "no customer" : customersText(template.customers.length)}`}>
    <ModalForm action={template === null ? "Save Template" : "Save Changes"} ready={problem === null} summary={"problem" in read ? problem : problem ?? visitSummary(draft, read.visit.durationMin ?? suggested)} busy={busy} error={error} onCancel={leave} onSubmit={() => void save()}>
      {changedElsewhere && <ChangedElsewhere message="This template was changed elsewhere while you were editing." onLoad={loadLatest} />}
      {template !== null && template.customers.length > 0 && <p className={styles.notice} role="note"><Info size={16} aria-hidden /><span>Changes apply to visits that are not booked yet. Booked and completed visits keep their details, and so does anything that was changed for one customer.</span></p>}
      <InputField label="Template Name" value={draft.name} maxLength={MAX_TEMPLATE_NAME} required prompt="Name the template, such as Filter Replacement" onChange={value => set({ name: value })} />
      <section className={forms.formSection}><h3>Work Order Details</h3><VisitFields draft={draft} codes={codes} types={types} suggested={suggested} requestHint="Optional. Printed on every work order made from this template." onChange={set} /></section>
      <section className={forms.formSection}><h3>Repeat</h3><div className={forms.fieldPair}><RepeatFields draft={draft} onChange={set} /></div>
        <p className={forms.hint}>The first visit&apos;s date is set for each customer, when their recurring work order is created. Each visit is listed in Not Notified 30 days before it is due.</p></section>
    </ModalForm>
    {quitting && <QuitConfirm what={template === null ? "adding this template" : "editing this template"} stay="Continue Editing" onStay={() => setQuitting(false)} onQuit={onClose} />}
  </Modal>;
}

/** What saving would keep, in one line: "Maintenance, 45m, every 6 months, call first". */
function visitSummary(draft: Draft, minutes: number | null): string {
  const read = readVisit(draft, minutes);
  if ("problem" in read) return "";
  const { visit } = read;
  return [visit.workOrderType, minutes === null ? null : durationLabel(minutes), repeatText(visit.intervalUnit, visit.intervalCount).toLowerCase(), visit.callFirst ? "call first" : null].filter(part => part !== null && part !== "").join(" · ");
}

/** Who has a template, each a way to their Work Orders page, where their own recurring work order is. */
function CustomersWindow({ template, onClose }: { template: TemplateRow; onClose: () => void }) {
  return <Modal title={template.name} note={`${customersText(template.customers.length)} ${template.customers.length === 1 ? "has" : "have"} a recurring work order from this template.`} onClose={onClose} layout="work" size="small">
    <ul className={styles.customers}>{template.customers.map(item => <li key={item.seriesId}><Link href={customerHref(item.accountNumber, "work-orders")}>{item.name}</Link><small>Acct {item.accountNumber}</small><span>Next due {shortDate(item.dueDate)}</span></li>)}</ul>
    <WindowFoot><Button variant="text" onClick={onClose}>Close</Button></WindowFoot>
  </Modal>;
}

/** The dealership's templates: found by name, type or reason code, and added, changed, retired or deleted. */
export default function RecurringTemplates({ templates, codes, types }: { templates: TemplateRow[]; codes: ReasonCodeOption[]; types: string[] }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<{ id: string | null; what: "edit" | "delete" | "customers" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { tell, note } = useNotice();
  const refresh = useLiveRefresh();
  useLiveHold(busy);
  const words = query.toLowerCase().split(/\s+/).filter(word => word !== "");
  const found = templates.filter(item => { const text = [item.name, item.customerRequest, item.workOrderType, ...item.codes.flatMap(code => [code.code, code.name, code.category?.name])].join(" ").toLowerCase(); return words.every(word => text.includes(word)); });
  const chosen = open === null ? undefined : templates.find(item => item.id === open.id);
  const show = (id: string | null, what: "edit" | "delete" | "customers") => { setError(null); setOpen({ id, what }); };

  async function change(action: () => Promise<unknown>, done: string, failed: string) {
    setBusy(true); setError(null);
    try { await action(); refresh(); setOpen(null); tell(done); }
    catch (cause) { setError(errorMessage(cause, failed)); }
    finally { setBusy(false); }
  }
  const url = (item: TemplateRow) => `${API}/${encodeURIComponent(item.id)}`;
  const retire = (item: TemplateRow) => change(() => send(url(item), "PATCH", { active: !item.active }, templateSaved), item.active ? `The template ${item.name} was retired. Customers who have it keep it.` : `The template ${item.name} is offered again.`, "The template could not be changed. Try again.");

  const add = <Button onClick={() => show(null, "edit")}><Plus size={13} aria-hidden />New Template</Button>;
  return <>
    <PageHeader crumbs={["Work Orders", "Recurring", "Templates"]} title="Recurring Templates" back="/work-orders/recurring" actions={templates.length === 0 ? undefined : add} />
    {error !== null && open === null && <p className={forms.error} role="alert">{error}</p>}
    <Panel className={lists.list} label="Templates">
      <div className={lists.head}><div><h2>Templates<span>{found.length}</span></h2><p>Presets for the services you repeat. Pick one when you set up a recurring work order for a customer; you can still adjust it per customer.</p></div>
        {templates.length > 0 && <div className={styles.search}><SearchField label="Search Templates" prompt="Search templates" value={query} onChange={setQuery} /></div>}</div>
      <p className="sr-only" role="status">{query.trim() === "" ? "" : `${found.length} of ${templates.length} templates`}</p>
      {templates.length === 0 ? <PanelEmpty icon={RefreshCw} title="No Templates Yet" actions={add}>A template holds the work order type, reason codes, time allotted and how often a visit repeats. Create one for each service you repeat, such as a filter replacement every 6 months.</PanelEmpty>
        : found.length === 0 ? <PanelEmpty search icon={SearchX} title="No Templates Match" actions={<Button variant="outlined" onClick={() => setQuery("")}>Clear Search</Button>}>No template has these words in its name, request, type or reason codes.</PanelEmpty>
        : <div className={lists.scroll}><table className={`${lists.table} ${styles.table}`}>
          <thead><tr><th>Template</th><th>Work Order Type</th><th>Reason Codes</th><th>Repeats</th><th>Time Allotted</th><th>Options</th><th>In Use</th><th className={lists.menuCell}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{found.map(item => <tr key={item.id} data-template={item.name} data-ended={item.active ? undefined : true}>
            <td><strong>{item.name}</strong>{item.customerRequest !== null && <small>{item.customerRequest}</small>}</td>
            <td><OrderKind codes={item.codes} type={item.workOrderType} /></td>
            <td><CodeLines codes={item.codes} none="None" /></td>
            <td className={styles.short}>{repeatText(item.intervalUnit, item.intervalCount)}</td>
            <td>{item.minutes === null ? <span className={forms.quiet}>Not known</span> : durationLabel(item.minutes)}</td>
            <td>{!item.callFirst && !item.showBalance ? <span className={forms.quiet}>None</span> : <>{item.callFirst && <span className={forms.codeLine}>Call first</span>}{item.showBalance && <span className={forms.codeLine}>Shows balance</span>}</>}</td>
            <td className={styles.short}>{item.customers.length === 0 ? <span className={forms.quiet}>Not used{item.used ? " now" : " yet"}</span> : <button type="button" className={styles.users} onClick={() => show(item.id, "customers")}>{customersText(item.customers.length)}</button>}
              {!item.active && <small>Retired</small>}</td>
            <td className={lists.menuCell}><RowMenu label={`More for ${item.name}`} groups={[[{ label: "Edit", disabled: busy, onChoose: () => show(item.id, "edit") }],
              [{ label: item.active ? "Retire" : "Restore", hint: item.active ? "Customers who have it keep it" : "Offers it for new recurring work orders again", disabled: busy, onChoose: () => void retire(item) },
                ...(item.used ? [] : [{ label: "Delete", disabled: busy, onChoose: () => show(item.id, "delete") }])]]} /></td>
          </tr>)}</tbody>
        </table></div>}
    </Panel>
    {open?.what === "edit" && (open.id === null || chosen !== undefined) && <TemplateDialog key={open.id ?? "new"} template={chosen ?? null} codes={codes} types={types} onClose={() => setOpen(null)} onDone={message => { setOpen(null); tell(message); }} />}
    {open?.what === "customers" && chosen !== undefined && <CustomersWindow template={chosen} onClose={() => setOpen(null)} />}
    {open?.what === "delete" && chosen !== undefined && <Confirm title={`Delete the template ${chosen.name}?`} note="No customer has used it. It will be gone for good." stay="Keep Template" go={busy ? "Deleting..." : "Delete"} busy={busy} error={error}
      onStay={() => setOpen(null)} onGo={() => void change(() => send(url(chosen), "DELETE", undefined, templateDeleted), `The template ${chosen.name} was deleted.`, "The template could not be deleted. Try again.")} />}
    {note}
  </>;
}
