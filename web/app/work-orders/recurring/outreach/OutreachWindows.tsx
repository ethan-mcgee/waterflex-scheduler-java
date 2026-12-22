"use client";

import { useMemo, useState } from "react";
import { errorMessage } from "@/lib/contracts";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { MAX_NOTE, MAX_STAFF_NAME } from "@/lib/customerTasksCore";
import type { OutreachRow, ServiceMessage } from "@/lib/outreach";
import { cyclesChanged, messageSaved } from "@/lib/outreachContracts";
import { CALL_OUTCOMES, fillMessage, MAX_EMAIL, MAX_EMAIL_SUBJECT, MAX_TEXT, messageProblem, OUTREACH_STATUSES, PLACEHOLDERS, reminderText, SKIP_REASONS, STANDARD_MESSAGE, type CallOutcome, type Placeholder } from "@/lib/outreachCore";
import { formatStoredPhone } from "@/lib/phone";
import { Button, ChangedElsewhere } from "@/app/portal/ui";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import ProfileForm from "@/app/customers/[account]/details/ProfileForm";
import { rememberStaffName, send, staffName } from "@/app/customers/browser";
import { ChoiceField, InputField, NoteField } from "@/app/customers/fields";
import { Modal, ModalForm } from "@/app/customers/Modal";
import styles from "./outreach.module.css";

const about = (row: OutreachRow) => `${row.customer}, Account ${row.accountNumber}. ${row.codes[0]?.name ?? "Visit"}, due ${shortDate(row.dueDate)}.`;
const cycleOf = ({ seriesId, dueDate }: OutreachRow) => ({ seriesId, dueDate });

/** The name asked for and the one write behind each of these windows. */
function useAction(failed: string, onDone: (message: string) => void) {
  const [by, setBy] = useState(staffName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useLiveHold(busy);
  async function run(url: string, body: Record<string, unknown>, message: string) {
    if (by.trim() === "") { setError("Enter your name."); return; }
    setBusy(true); setError(null);
    try { await send(url, "POST", { ...body, by }, cyclesChanged); rememberStaffName(by); onDone(message); }
    catch (cause) { setError(errorMessage(cause, failed)); setBusy(false); }
  }
  return { busy, error, setError, run, name: <InputField label="Your Name" value={by} maxLength={MAX_STAFF_NAME} required autoComplete="name" onChange={setBy} /> };
}

const CALL_CHOICES: { value: CallOutcome; label: string }[] = [{ value: "SPOKE", label: CALL_OUTCOMES.SPOKE }, { value: "MESSAGE", label: CALL_OUTCOMES.MESSAGE }, { value: "NO_ANSWER", label: CALL_OUTCOMES.NO_ANSWER }];
/** Records a call. Spoken to or left a message, the customer counts as contacted. */
export function CallWindow({ row, onClose, onDone }: { row: OutreachRow; onClose: () => void; onDone: (message: string) => void }) {
  const [outcome, setOutcome] = useState<CallOutcome>("SPOKE"), [note, setNote] = useState("");
  const { busy, error, run, name } = useAction("The call could not be logged. Try again.", onDone), phone = row.contact.profile.phone ?? row.contact.phone;
  return <Modal title="Log a Call" note={about(row)} onClose={() => { if (!busy) onClose(); }}>
    <ModalForm busy={busy} error={error} action="Log Call" onCancel={onClose} onSubmit={() => void run("/api/recurring/outreach/calls", { ...cycleOf(row), outcome, note: note.trim() === "" ? null : note }, "The call was logged.")}>
      <p className={styles.phone}>{phone === null ? "No phone on file." : formatStoredPhone(phone)}</p>
      <ChoiceField label="Outcome" value={outcome} options={CALL_CHOICES} onChange={setOutcome} />
      <NoteField label="Note" value={note} maxLength={MAX_NOTE} onChange={setNote} />
      {name}
    </ModalForm>
  </Modal>;
}

/** Corrects a customer's phone and email, as their Customer Details page does. */
export function ContactWindow({ row, onClose }: { row: OutreachRow; onClose: () => void }) {
  const { phone, email, profile } = row.contact;
  return <Modal title="Edit Contact" note={`${row.customer}, Account ${row.accountNumber}. WaterFlex has ${phone === null ? "no phone" : formatStoredPhone(phone)} and ${email ?? "no email"}.`} onClose={onClose}>
    <ProfileForm accountNumber={row.accountNumber} profile={profile} onClose={onClose} />
  </Modal>;
}

export function StopWindow({ row, onClose, onDone }: { row: OutreachRow; onClose: () => void; onDone: (message: string) => void }) {
  const { busy, error, run, name } = useAction("The reminders could not be stopped. Try again.", onDone);
  return <Modal title="Stop Reminders" note={about(row)} onClose={() => { if (!busy) onClose(); }} size="narrow">
    <ModalForm busy={busy} error={error} action="Stop Reminders" onCancel={onClose} onSubmit={() => void run("/api/recurring/outreach/stop", { items: [cycleOf(row)] }, "The reminders were stopped.")}>{name}</ModalForm>
  </Modal>;
}

const SKIP_CHOICES = SKIP_REASONS.map(value => ({ value, label: value }));
type SkipReason = (typeof SKIP_REASONS)[number];
/** Skips the due visit of one or more customers, or ends their recurring plans. */
export function SkipWindow({ rows, onClose, onDone }: { rows: readonly OutreachRow[]; onClose: () => void; onDone: (message: string) => void }) {
  const [what, setWhat] = useState<"VISIT" | "PLAN">("VISIT"), [reason, setReason] = useState<SkipReason>(SKIP_REASONS[0]), [note, setNote] = useState("");
  const { busy, error, run, name } = useAction("The visits could not be skipped. Try again.", onDone), [only] = rows, many = rows.length > 1, reserved = rows.filter(row => row.reserved !== null).length;
  const plan = what === "PLAN", message = plan ? many ? `${rows.length} recurring plans were ended.` : "The recurring plan was ended." : many ? `${rows.length} visits were skipped.` : "The visit was skipped.";
  return <Modal title={many ? `Skip ${rows.length} Visits` : "Skip This Visit"} note={only === undefined || many ? undefined : about(only)} onClose={() => { if (!busy) onClose(); }}>
    <ModalForm busy={busy} error={error} action={plan ? many ? "End Plans" : "End Plan" : many ? "Skip Visits" : "Skip Visit"} onCancel={onClose} onSubmit={() => void run("/api/recurring/outreach/skip", { items: rows.map(cycleOf), what, reason, note: note.trim() === "" ? null : note }, message)}>
      <fieldset className={styles.choices} aria-label="What to skip">
        <label><input type="radio" name="what" checked={!plan} onChange={() => setWhat("VISIT")} /><span>Skip This Visit Only</span></label>
        <label><input type="radio" name="what" checked={plan} onChange={() => setWhat("PLAN")} /><span>End the Recurring Plan</span></label>
      </fieldset>
      <ChoiceField label="Reason" value={reason} options={SKIP_CHOICES} onChange={setReason} />
      <NoteField label="Note (Optional)" value={note} maxLength={MAX_NOTE} onChange={setNote} />
      <section className={styles.next}><h3>What Happens Next</h3>
        <p>{plan ? "No more visits come due. A new plan can be made from the customer's Work Orders page." : many ? "Each customer's next visit comes due one interval later." : `The next visit comes due one interval later. This plan repeats ${only?.repeats.toLowerCase() ?? ""}.`}
          {reserved > 0 && ` ${reserved === 1 ? "The time reserved for it is" : `The times reserved for ${reserved} of them are`} given back.`}</p></section>
      {name}
    </ModalForm>
  </Modal>;
}

/** Everything that happened for one due visit, the latest first. */
export function HistoryDrawer({ row, open, onClose, onContact, onStop }: { row: OutreachRow; open: boolean; onClose: () => void; onContact: () => void; onStop: () => void }) {
  const { reminders } = row, phone = row.contact.profile.phone ?? row.contact.phone, email = row.contact.profile.email ?? row.contact.email, progress = reminderText(row, reminders);
  return <Modal title="Outreach History" note={`${row.customer}, Account ${row.accountNumber}`} onClose={onClose} size="drawer"><div className={styles.history}>
    <dl className={styles.pairs}><div><dt>Service</dt><dd>{row.codes[0]?.name ?? "Not given"}</dd></div><div><dt>Due</dt><dd>{shortDate(row.dueDate)}</dd></div><div><dt>Repeats</dt><dd>{row.repeats}</dd></div>
      <div><dt>Status</dt><dd>{OUTREACH_STATUSES[row.status].label}</dd></div><div><dt>Reach Via</dt><dd>{row.reach.label}</dd></div></dl>
    {row.problem !== null && <p className={styles.problem} role="note">{row.problem} <button type="button" onClick={onContact}>Edit Contact</button></p>}
    <section><h3>Contact<button type="button" onClick={onContact}>Edit<span className="sr-only"> Contact</span></button></h3>
      <p>{phone === null ? "No phone on file" : formatStoredPhone(phone)}<br />{email ?? "No email on file"}</p></section>
    <section><h3>Reminders{open && reminders?.stopped === false && row.nextReminder !== null && <button type="button" onClick={onStop}>Stop<span className="sr-only"> Reminders</span></button>}</h3>
      <p>{reminders === null ? "No reminders were set." : `Every ${reminders.everyDays} days, at most ${reminders.most} notices.`}{progress !== null && <><br /><small>{progress}</small></>}</p></section>
    <section><h3>History</h3>{row.history.length === 0 ? <p>Nothing has happened for this visit yet.</p>
      : <ol>{row.history.map(entry => <li key={entry.id} data-tone={entry.tone ?? undefined}><time>{entry.at}</time><strong>{entry.title}</strong>{entry.detail !== null && <small>{entry.detail}</small>}</li>)}</ol>}</section>
    <div className={styles.panelActions}><Button variant="text" onClick={onClose}>Close</Button></div>
  </div></Modal>;
}

/** What a service's notices say, as one customer would read them, and where it is changed. */
export function MessageWindow({ message, values, onClose }: { message: ServiceMessage; values: Readonly<Record<Placeholder, string>>; onClose: () => void }) {
  const latest = useMemo(() => ({ textBody: message.textBody, emailSubject: message.emailSubject, emailBody: message.emailBody, revision: message.revision }), [message.textBody, message.emailSubject, message.emailBody, message.revision]);
  const { draft, setDraft, edited, changedElsewhere, loadLatest } = useSyncedDraft(latest, latest);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useLiveRefresh();
  useLiveHold(busy);
  const set = (changed: Partial<typeof draft>) => setDraft(was => ({ ...was, ...changed }));
  async function save() {
    const problem = messageProblem(draft);
    if (problem !== null) { setError(problem); return; }
    setBusy(true); setError(null);
    try { await send(`/api/recurring/outreach/messages/${encodeURIComponent(message.serviceId)}`, "PATCH", draft, messageSaved); refresh(); onClose(); }
    catch (cause) { setError(errorMessage(cause, "The message could not be saved. Try again.")); setBusy(false); }
  }
  return <Modal title="Message Preview" note={`Sent to customers due for ${message.name}, by text and email as each can be reached.`} onClose={() => { if (!busy) onClose(); }} size="wide">
    {changedElsewhere && <ChangedElsewhere message="This message was changed elsewhere." onLoad={() => { loadLatest(); setError(null); }} />}
    <div className={styles.message}>
      <ModalForm busy={busy} error={error} action="Save Message" onCancel={onClose} onSubmit={() => { if (!changedElsewhere) void save(); }}>
        <NoteField label="Text Message" value={draft.textBody} maxLength={MAX_TEXT} required onChange={textBody => set({ textBody })} />
        <InputField label="Email Subject" value={draft.emailSubject} maxLength={MAX_EMAIL_SUBJECT} required onChange={emailSubject => set({ emailSubject })} />
        <NoteField label="Email" value={draft.emailBody} maxLength={MAX_EMAIL} required onChange={emailBody => set({ emailBody })} />
        <p className={styles.phone}>Filled in for each customer: {PLACEHOLDERS.map(name => `{${name}}`).join(", ")}. {edited ? "Not saved yet." : ""} <button type="button" onClick={() => set(STANDARD_MESSAGE)}>Use the Standard Message</button></p>
      </ModalForm>
      <section aria-label="Preview"><h3>Text</h3><p className={styles.bubble}>{fillMessage(draft.textBody, values)}</p><h3>Email</h3><div className={styles.email}><strong>{fillMessage(draft.emailSubject, values)}</strong><p>{fillMessage(draft.emailBody, values)}</p></div></section>
    </div>
  </Modal>;
}
