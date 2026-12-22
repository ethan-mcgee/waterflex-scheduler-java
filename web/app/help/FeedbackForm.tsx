"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import { errorMessage } from "@/lib/contracts";
import { MAX_STAFF_NAME } from "@/lib/customerTasksCore";
import { feedbackKept, feedbackProblem, MAX_FEEDBACK, MAX_FEEDBACK_EMAIL } from "@/lib/feedbackContracts";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { Button } from "@/app/portal/ui";
import { rememberStaffName, send, staffName } from "@/app/customers/browser";
import { InputField, NoteField } from "@/app/portal/ui/fields";
import { useNotice } from "@/app/customers/useNotice";
import styles from "./help.module.css";

const never = () => () => undefined;

export default function FeedbackForm() {
  // The server does not know the name kept in this browser, so the page is drawn without it and then filled in.
  const remembered = useSyncExternalStore(never, staffName, () => "");
  const [typedName, setName] = useState<string | null>(null), [email, setEmail] = useState(""), [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const { tell, note } = useNotice(), refresh = useLiveRefresh(), name = typedName ?? remembered;
  useLiveHold(busy);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = feedbackProblem({ name, email, message });
    if (problem !== null || busy) { setError(problem); return; }
    setBusy(true); setError(null);
    try {
      await send("/api/help/feedback", "POST", { name, email: email.trim() === "" ? null : email, message }, feedbackKept);
      rememberStaffName(name); setMessage(""); tell("Your feedback was saved."); refresh();
    } catch (cause) { setError(errorMessage(cause, "Your feedback could not be saved. Try again.")); }
    setBusy(false);
  }
  return <form className={styles.form} noValidate onSubmit={event => void submit(event)}>
    <h2>We&rsquo;ll Be Glad to Hear From You</h2>
    <InputField label="Email (Optional)" type="email" inputMode="email" autoComplete="email" value={email} maxLength={MAX_FEEDBACK_EMAIL} onChange={setEmail} />
    <InputField label="Name" value={name} maxLength={MAX_STAFF_NAME} required autoComplete="name" onChange={setName} />
    <NoteField label="Your Feedback and Ideas" value={message} maxLength={MAX_FEEDBACK} required onChange={setMessage} />
    {error !== null && <p className={styles.error} role="alert">{error}</p>}
    <Button type="submit" disabled={busy}>Send Feedback</Button>
    <p className={styles.quiet}>Feedback is kept in this portal and listed below for everyone who uses it. It is not emailed to anyone.</p>
    {note}
  </form>;
}
