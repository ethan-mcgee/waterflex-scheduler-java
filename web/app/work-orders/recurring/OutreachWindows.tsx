"use client";

import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { errorMessage } from "@/lib/contracts";
import { dueText } from "@/lib/customerDataCore";
import { customerHref } from "@/lib/customerSections";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { MAX_NOTE, MAX_STAFF_NAME } from "@/lib/customerTasksCore";
import type { OutreachRow, ServiceMessage } from "@/lib/outreach";
import { cyclesChanged, messageSaved } from "@/lib/outreachContracts";
import { CALL_OUTCOMES, fillMessage, MAX_EMAIL, MAX_EMAIL_SUBJECT, MAX_TEXT, messageProblem, OUTREACH_STATUSES, PLACEHOLDERS, SKIP_REASONS, STANDARD_MESSAGE, type CallOutcome, type Placeholder } from "@/lib/outreachCore";
import { formatStoredPhone } from "@/lib/phone";
import { Button, ChangedElsewhere } from "@/app/portal/ui";
import { ChoiceField, InputField, NoteField, RadioField } from "@/app/portal/ui/fields";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import ProfileForm from "@/app/customers/[account]/details/ProfileForm";
import { rememberStaffName, send, staffName } from "@/app/customers/browser";
import { Modal, ModalForm, WindowFoot } from "@/app/customers/Modal";
import styles from "./outreach.module.css";

export const aboutVisit = (row: OutreachRow) => `${row.customer}, Account ${row.accountNumber}. ${row.codes[0]?.name ?? "Visit"}, due ${shortDate(row.dueDate)}.`;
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
  return <Modal title="Log a Call" note={aboutVisit(row)} onClose={() => { if (!busy) onClose(); }} layout="work" size="small">
    <ModalForm busy={busy} error={error} action="Log Call" onCancel={onClose} onSubmit={() => void run("/api/recurring/outreach/calls", { ...cycleOf(row), outcome, note: note.trim() === "" ? null : note }, "The call was logged.")}>
      <p className={styles.phone}>{phone === null ? "No phone on file." : formatStoredPhone(phone)}</p>
      <ChoiceField label="Outcome" value={outcome} options={CALL_CHOICES} onChange={setOutcome} />
      <NoteField label="Note (Optional)" hint="Optional. Kept in the outreach history." value={note} maxLength={MAX_NOTE} rows={3} onChange={setNote} />
      {name}
    </ModalForm>
  </Modal>;
}

/** Corrects a customer's phone and email, as their Customer Details page does. */
export function ContactWindow({ row, onClose }: { row: OutreachRow; onClose: () => void }) {
  const { phone, email, profile } = row.contact;
  return <Modal title="Edit Contact" note={`${row.customer}, Account ${row.accountNumber}. WaterFlex has ${phone === null ? "no phone" : formatStoredPhone(phone)} and ${email ?? "no email"}.`} onClose={onClose} layout="work">
    <ProfileForm accountNumber={row.accountNumber} profile={profile} onClose={onClose} />
  </Modal>;
}

/** Stops the reminders of one or more customers. */
export function StopWindow({ rows, onClose, onDone }: { rows: readonly OutreachRow[]; onClose: () => void; onDone: (message: string) => void }) {
  const { busy, error, run, name } = useAction("The reminders could not be stopped. Try again.", onDone), many = rows.length > 1;
  return <Modal title="Stop Reminders" note={many ? `For ${namesOf(rows)}.` : rows.map(aboutVisit)} onClose={() => { if (!busy) onClose(); }} layout="work" size="small">
    <ModalForm busy={busy} error={error} action="Stop Reminders" onCancel={onClose} onSubmit={() => void run("/api/recurring/outreach/stop", { items: rows.map(cycleOf) }, "The reminders were stopped.")}>
      <p className={styles.phone}>{many ? "No more reminders go out for these visits. They stay in Waiting for Reply, and the customers can still book." : "No more reminders go out for this visit. It stays in Waiting for Reply, and the customer can still book."}</p>
      {name}
    </ModalForm>
  </Modal>;
}

/** Calls off notices that have not gone out yet. Someone else may have been first, or some may have gone out, so it says how many it stopped. */
export function CancelSendWindow({ rows, onClose, onDone }: { rows: readonly OutreachRow[]; onClose: () => void; onDone: (message: string) => void }) {
  const [by, setBy] = useState(staffName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useLiveHold(busy);
  const many = rows.length > 1, times = [...new Set(rows.flatMap(row => row.sendsAt === null ? [] : [row.sendsAt.text]))], [time] = times;
  const when = times.length !== 1 || time === undefined ? "" : ` for ${time}`, notices = (count: number) => count === 1 ? "1 scheduled notice was cancelled." : `${count} scheduled notices were cancelled.`;
  async function cancel() {
    if (by.trim() === "") { setError("Enter your name."); return; }
    setBusy(true); setError(null);
    try {
      const { changed } = await send("/api/recurring/outreach/cancel-send", "POST", { items: rows.map(cycleOf), by }, cyclesChanged), rest = rows.length - changed;
      rememberStaffName(by);
      onDone(`${notices(changed)}${rest > 0 ? ` ${rest} had already gone out or ${rest === 1 ? "was" : "were"} cancelled before.` : ""}`);
    } catch (cause) { setError(errorMessage(cause, "The notices could not be cancelled. Try again.")); setBusy(false); }
  }
  return <Modal title="Cancel the Scheduled Send?" onClose={() => { if (!busy) onClose(); }} layout="work" size="small"
    note={many ? `The notices to ${rows.length} customers set${when} won't go out.` : <>{rows.map(aboutVisit)} The notice set{when} won&apos;t go out.</>}>
    <ModalForm busy={busy} error={error} action="Cancel Send" stay="Keep Scheduled" danger onCancel={onClose} onSubmit={() => void cancel()}>
      <p className={styles.phone}>{many ? "Customers who were not contacted before move back to Not Notified, so you can include them in another batch later." : "A customer who was not contacted before moves back to Not Notified, so you can notify them later."} Notices that already went out are not affected.</p>
      <InputField label="Your Name" value={by} maxLength={MAX_STAFF_NAME} required autoComplete="name" onChange={setBy} />
    </ModalForm>
  </Modal>;
}

/** "Carla Mendes, Riverside Gym and Tom Becker", or the first two and how many more. */
function namesOf(rows: readonly OutreachRow[]): string {
  const names = rows.map(row => row.customer), last = names.at(-1);
  if (names.length < 2 || last === undefined) return last ?? "";
  return names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : `${names.slice(0, -1).join(", ")} and ${last}`;
}

const SKIP_CHOICES = SKIP_REASONS.map(value => ({ value, label: value }));
type SkipReason = (typeof SKIP_REASONS)[number];
/** Skips the due visit of one or more customers, or ends their recurring plans. Each choice says what it does before it is made. */
export function SkipWindow({ rows, onClose, onDone }: { rows: readonly OutreachRow[]; onClose: () => void; onDone: (message: string) => void }) {
  const [what, setWhat] = useState<"VISIT" | "PLAN">("VISIT"), [reason, setReason] = useState<SkipReason>(SKIP_REASONS[0]), [note, setNote] = useState("");
  const { busy, error, run, name } = useAction("The visits could not be skipped. Try again.", onDone), many = rows.length > 1, reserved = rows.filter(row => row.reserved !== null).length, id = useId();
  const plan = what === "PLAN", message = plan ? many ? `${rows.length} recurring plans were ended.` : "The recurring plan was ended." : many ? `${rows.length} visits were skipped.` : "The visit was skipped.";
  const next = rows.find(row => row.nextDue !== null), over = rows.filter(row => row.nextDue === null).length;
  const after = next === undefined || next.nextDue === null ? many ? "These are the last visits of their plans, so nothing comes due after them." : "This is the plan's last visit, so nothing comes due after it."
    : many ? `Each plan goes on. ${next.customer}'s next visit, for example, is due ${shortDate(next.nextDue)}.${over > 0 ? ` For ${over} of them this was the last visit.` : ""}` : `The plan goes on. The next visit is due ${shortDate(next.nextDue)}.`;
  return <Modal title={many ? `Skip This Visit for ${rows.length} Customers?` : "Skip This Visit?"} onClose={() => { if (!busy) onClose(); }} layout="work" size="small"
    note={many ? `Reminders stop for ${namesOf(rows)}, and their due visits move to Completed.` : <>{rows.map(aboutVisit)} Its reminders stop, and it moves to Completed.</>}>
    <ModalForm busy={busy} error={error} action={plan ? many ? `End ${rows.length} Plans` : "End Plan" : many ? `Skip ${rows.length} Visits` : "Skip Visit"} onCancel={onClose} onSubmit={() => void run("/api/recurring/outreach/skip", { items: rows.map(cycleOf), what, reason, note: note.trim() === "" ? null : note }, message)}>
      <fieldset className={styles.choices}><legend>What Happens Next</legend>
        <RadioField name={`${id}-what`} label="Skip This Visit Only" checked={!plan} onChoose={() => setWhat("VISIT")} note={after} />
        <RadioField name={`${id}-what`} label="End the Recurring Plan" checked={plan} onChoose={() => setWhat("PLAN")} note="No more visits come due. Use this when the customer cancelled the service or moved." />
      </fieldset>
      <ChoiceField label="Reason" value={reason} options={SKIP_CHOICES} onChange={setReason} />
      <NoteField label="Note (Optional)" hint="Optional. Shown in the outreach history." value={note} maxLength={MAX_NOTE} rows={3} onChange={setNote} />
      {reserved > 0 && <p className={styles.phone}>{reserved === 1 ? many ? "One of them has a time reserved. It is given back." : "The time reserved for it is given back." : `The times reserved for ${reserved} of them are given back.`}</p>}
      {name}
    </ModalForm>
  </Modal>;
}

/** Everything about one due visit: how the customer is reached, their reminders, and what happened, the latest first. */
export function HistoryDrawer({ row, today, open, onClose, onContact, onStop, onSkip, onBook }: { row: OutreachRow; today: string; open: boolean; onClose: () => void; onContact: () => void; onStop: () => void; onSkip: () => void; onBook: () => void }) {
  const { reminders, visit } = row, phone = row.contact.profile.phone ?? row.contact.phone, email = row.contact.profile.email ?? row.contact.email, due = dueText(row.dueDate, today);
  const title = visit === null ? row.customer : `Order ${visit.orderNumber}, ${row.customer}`;
  return <Modal title={<Link href={visit === null ? customerHref(row.accountNumber, "work-orders") : customerHref(row.accountNumber, "work-orders", visit.orderNumber)}>{title}</Link>} onClose={onClose} layout="drawer"
    note={<>{[row.codes[0]?.name, row.workOrderType].filter(Boolean).join(", ")}. Due {shortDate(row.dueDate)}{open && `, ${due.text}`}.<br /><Link href={customerHref(row.accountNumber)}>Account {row.accountNumber}, {row.address}, {row.city}</Link></>}>
    <div className={styles.history}>
      {row.problem !== null && <div className={styles.problem} role="note"><TriangleAlert size={15} aria-hidden /><p><strong>The last notice did not reach {row.customer}</strong>{row.problem}</p></div>}
      <section><h3>Contact<button type="button" onClick={onContact}>Edit<span className="sr-only"> Contact</span></button></h3>
        <dl className={styles.pairs}><div><dt>Phone</dt><dd>{phone === null ? <span className={styles.quiet}>No phone on file</span> : formatStoredPhone(phone)}</dd></div>
          <div><dt>Email</dt><dd>{email ?? <span className={styles.quiet}>No email on file</span>}</dd></div><div><dt>Reach Via</dt><dd>{row.reach.label}</dd></div></dl></section>
      <section><h3>Reminders{open && reminders?.stopped === false && row.nextReminder !== null && <button type="button" onClick={onStop}>Stop Reminders</button>}</h3>
        <dl className={styles.pairs}><div><dt>Plan</dt><dd>{reminders === null ? <span className={styles.quiet}>No reminders were set</span> : `Every ${reminders.everyDays} days, up to ${reminders.most} notices`}</dd></div>
          <div><dt>Progress</dt><dd>{row.noticesSent === 0 ? "No notice sent yet" : reminders === null ? `${row.noticesSent} sent` : `${row.noticesSent} of ${reminders.most} sent`}</dd></div>
          {reminders !== null && <div><dt>Next</dt><dd>{reminders.stopped ? "Stopped" : row.nextReminder === null ? "None" : shortDate(row.nextReminder)}</dd></div>}
          {row.sendsAt !== null && <div><dt>Scheduled</dt><dd>{row.sendsAt.text}</dd></div>}
          <div><dt>Status</dt><dd>{OUTREACH_STATUSES[row.status].label}</dd></div></dl></section>
      <section><h3>Recurring Plan</h3>
        <dl className={styles.pairs}><div><dt>Repeats</dt><dd>{row.repeats}</dd></div>
          <div><dt>Prefers</dt><dd>{row.prefers ?? <span className={styles.quiet}>No preference</span>}</dd></div></dl></section>
      <section><h3>Outreach History</h3>{row.history.length === 0 ? <p className={styles.quiet}>Nothing has happened for this visit yet.</p>
        : <ol>{row.history.map(entry => <li key={entry.id} data-tone={entry.tone ?? undefined}><time>{entry.at}</time><strong>{entry.title}</strong>{entry.detail !== null && <small>{entry.detail}</small>}</li>)}</ol>}</section>
    </div>
    {open && <WindowFoot summary={<Button variant="text" onClick={onSkip}>Skip This Visit</Button>}><Button variant="outlined" onClick={onBook}>Book Visit</Button><Button onClick={onContact}>Edit Contact</Button></WindowFoot>}
  </Modal>;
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
  return <Modal title="Message Preview" note={`Sent to customers due for ${message.name}, by text and email as each can be reached.`} onClose={() => { if (!busy) onClose(); }} layout="work" size="wide">
    <ModalForm busy={busy} error={error} action="Save Message" ready={!changedElsewhere} summary={edited ? "Not saved yet." : undefined} onCancel={onClose} onSubmit={() => void save()}
      aside={{ label: "Preview", wide: true, content: <div className={styles.message}><h3>Text</h3><p className={styles.bubble}>{fillMessage(draft.textBody, values)}</p><h3>Email</h3><div className={styles.email}><strong>{fillMessage(draft.emailSubject, values)}</strong><p>{fillMessage(draft.emailBody, values)}</p></div></div> }}>
      {changedElsewhere && <ChangedElsewhere message="This message was changed elsewhere." onLoad={() => { loadLatest(); setError(null); }} />}
      <NoteField label="Text Message" value={draft.textBody} maxLength={MAX_TEXT} required onChange={textBody => set({ textBody })} />
      <InputField label="Email Subject" value={draft.emailSubject} maxLength={MAX_EMAIL_SUBJECT} required onChange={emailSubject => set({ emailSubject })} />
      <NoteField label="Email" value={draft.emailBody} maxLength={MAX_EMAIL} rows={8} required onChange={emailBody => set({ emailBody })} />
      <p className={styles.phone}>Filled in for each customer: {PLACEHOLDERS.map(name => `{${name}}`).join(", ")}. <button type="button" onClick={() => set(STANDARD_MESSAGE)}>Use the Standard Message</button></p>
    </ModalForm>
  </Modal>;
}
