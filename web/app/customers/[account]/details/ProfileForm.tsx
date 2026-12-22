"use client";

import { useMemo, useState } from "react";
import type { CustomerProfile } from "@/lib/accountLookup";
import { errorMessage } from "@/lib/contracts";
import { profileSaved } from "@/lib/customerContracts";
import { MAX_NOTE } from "@/lib/customerTasksCore";
import { Button, ChangedElsewhere } from "@/app/portal/ui";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import { customerApi, send } from "../../browser";
import { CheckField, InputField, NoteField } from "@/app/portal/ui/fields";
import { WindowFoot } from "../../Modal";
import { useNotice } from "../../useNotice";
import styles from "../../customers.module.css";

/** The form's text for a value not given is "", which saves as not given. */
const draftOf = (profile: CustomerProfile) => ({ version: profile.version, remark: profile.remark ?? "", phone: profile.phone ?? "", email: profile.email ?? "",
  textOptOut: profile.textOptOut, emailOptOut: profile.emailOptOut });

/** What the portal keeps about a customer: a remark, contact details that correct WaterFlex's, and what they opted out of. */
export default function ProfileForm({ accountNumber, profile, onClose }: { accountNumber: string; profile: CustomerProfile; onClose?: () => void }) {
  const latest = useMemo(() => draftOf(profile), [profile]);
  const { draft, setDraft, edited, changedElsewhere, loadLatest, markSaved } = useSyncedDraft(latest, latest);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { tell, note } = useNotice();
  const refresh = useLiveRefresh();
  useLiveHold(busy);
  const set = (changed: Partial<typeof draft>) => setDraft(current => ({ ...current, ...changed }));

  async function saveProfile() {
    setBusy(true);
    setError(null);
    try {
      const { version } = await send(customerApi(accountNumber, "profile"), "PATCH", draft, profileSaved);
      // As the server stores them: trimmed, so the reload that follows matches the draft.
      markSaved({ ...draft, version, remark: draft.remark.trim(), phone: draft.phone.trim(), email: draft.email.trim() });
      tell("The customer's details were saved.");
      refresh();
    } catch (cause) { setError(errorMessage(cause, "The details could not be saved. Try again.")); }
    finally { setBusy(false); }
  }

  const save = <Button type="submit" disabled={busy || !edited || changedElsewhere}>{busy ? "Saving..." : "Save"}</Button>;
  return (
    <form className={styles.profileForm} noValidate onSubmit={event => { event.preventDefault(); if (!busy && edited && !changedElsewhere) void saveProfile(); }}>
      {changedElsewhere && <ChangedElsewhere message="This customer's details were changed elsewhere." onLoad={() => { loadLatest(); setError(null); }} />}
      <NoteField label="Remark" value={draft.remark} maxLength={MAX_NOTE} onChange={remark => set({ remark })} />
      <div className={styles.fieldPair}>
        <InputField label="Corrected Phone" type="tel" inputMode="tel" value={draft.phone} maxLength={40} onChange={phone => set({ phone })} />
        <InputField label="Corrected Email" type="email" inputMode="email" value={draft.email} maxLength={254} onChange={email => set({ email })} />
      </div>
      <p className={styles.hint}>A corrected phone or email is used instead of WaterFlex&rsquo;s, and an import never overwrites it. Leave it empty to use WaterFlex&rsquo;s.</p>
      <CheckField label="Do Not Send Text Messages" checked={draft.textOptOut} onChange={textOptOut => set({ textOptOut })} />
      <CheckField label="Do Not Send Emails" checked={draft.emailOptOut} onChange={emailOptOut => set({ emailOptOut })} />
      {error !== null && <p className={styles.error} role="alert">{error}</p>}
      {onClose === undefined ? <div className={styles.formActions}>{save}</div> : <WindowFoot><Button variant="text" onClick={onClose} disabled={busy}>Close</Button>{save}</WindowFoot>}
      {note}
    </form>
  );
}
