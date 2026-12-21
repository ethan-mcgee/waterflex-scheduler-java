"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, readResponse, reasonCodeSaved } from "@/lib/contracts";
import { MAX_DURATION_MIN, MIN_DURATION_MIN, suggestedMinutes } from "@/lib/reasonCodesCore";
import { Button, ChangedElsewhere, Panel } from "@/app/portal/ui";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import styles from "../settingsTable.module.css";

export interface ReasonCodeRow {
  code: string;
  name: string;
  estDurationMin: number;
  bufferPct: number;
  active: boolean;
  qualifiedTechnicians: number;
}

/** A buffer as the page shows it: 0.15 is "15". */
const percent = (fraction: number) => String(Math.round(fraction * 10000) / 100);

/** The minutes and buffer as typed, or why they cannot be saved. */
function timing(minutes: string, buffer: string): { estDurationMin: number; bufferPct: number } | { problem: string } {
  const estDurationMin = /^\d+$/.test(minutes.trim()) ? Number(minutes.trim()) : Number.NaN;
  if (!Number.isSafeInteger(estDurationMin) || estDurationMin < MIN_DURATION_MIN || estDurationMin > MAX_DURATION_MIN)
    return { problem: `Minutes must be a whole number from ${MIN_DURATION_MIN} to ${MAX_DURATION_MIN}.` };
  const bufferPercent = buffer.trim() === "" ? Number.NaN : Number(buffer.trim());
  if (!Number.isFinite(bufferPercent) || bufferPercent < 0 || bufferPercent > 100) return { problem: "Buffer must be a percentage from 0 to 100." };
  return { estDurationMin, bufferPct: bufferPercent / 100 };
}

interface RowDraft { name: string; minutes: string; buffer: string }
const rowDraft = (row: ReasonCodeRow): RowDraft => ({ name: row.name, minutes: String(row.estDurationMin), buffer: percent(row.bufferPct) });

async function send(url: string, method: "POST" | "PATCH", body: unknown) {
  await readResponse(await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), reasonCodeSaved);
}

/** The catalog with a form to add a code, and each row's label, minutes and buffer editable in place. */
export default function ReasonCodesEditor({ codes }: { codes: readonly ReasonCodeRow[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The code whose row is open for editing; its draft lives in EditRow and follows changes made elsewhere.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ code: "", name: "", minutes: "", buffer: "15" });
  useLiveHold(busy);
  const editingRow = editing === null ? null : codes.find(row => row.code === editing) ?? null;

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await action(); router.refresh(); return true; }
    catch (failure) { setError(errorMessage(failure, "The reason code could not be saved. Try again.")); return false; }
    finally { setBusy(false); }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const time = timing(draft.minutes, draft.buffer);
    if ("problem" in time) { setError(time.problem); return; }
    if (await run(() => send("/api/settings/reason-codes", "POST", { code: draft.code.trim(), name: draft.name.trim(), ...time })))
      setDraft({ code: "", name: "", minutes: "", buffer: "15" });
  }

  async function saveEdit(row: ReasonCodeRow, edit: RowDraft) {
    const time = timing(edit.minutes, edit.buffer);
    if ("problem" in time) { setError(time.problem); return; }
    if (await run(() => send(`/api/settings/reason-codes/${encodeURIComponent(row.code)}`, "PATCH", { name: edit.name.trim(), ...time, active: row.active })))
      setEditing(null);
  }

  const setActive = (row: ReasonCodeRow, active: boolean) => run(() => send(`/api/settings/reason-codes/${encodeURIComponent(row.code)}`, "PATCH",
    { name: row.name, estDurationMin: row.estDurationMin, bufferPct: row.bufferPct, active }));

  return <>
    <form className={styles.addForm} onSubmit={add} aria-label="Add a reason code">
      <label>Code<input className={styles.input} required maxLength={40} value={draft.code} onChange={event => setDraft({ ...draft, code: event.target.value })} /></label>
      <label>Label<input className={styles.input} required maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Minutes<input className={styles.input} required inputMode="numeric" value={draft.minutes} onChange={event => setDraft({ ...draft, minutes: event.target.value })} /></label>
      <label>Buffer (%)<input className={styles.input} required inputMode="decimal" value={draft.buffer} onChange={event => setDraft({ ...draft, buffer: event.target.value })} /></label>
      <Button type="submit" disabled={busy}>Add Reason Code</Button>
    </form>
    {error !== null && <p className={styles.error} role="alert">{error}</p>}
    {editing !== null && editingRow === null && <div className={styles.error} role="status">
      Reason code {editing} was removed elsewhere. <Button variant="text" onClick={() => setEditing(null)}>Close</Button></div>}
    <Panel className={styles.panel} label="Reason Codes">
      <table className={styles.table}>
        <thead><tr><th>Code</th><th>Label</th><th className={styles.numeric}>Minutes</th><th className={styles.numeric}>Buffer (%)</th>
          <th className={styles.numeric}>Suggests (min)</th><th className={styles.numeric}>Qualified Technicians</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{codes.length === 0 ? <tr><td colSpan={8}>No reason codes yet. Add one above, or import WaterFlex&apos;s list.</td></tr> : codes.map(row => {
          if (editing === row.code) return <EditRow key={row.code} row={row} busy={busy} onSave={edit => void saveEdit(row, edit)} onCancel={() => setEditing(null)} />;
          return <tr key={row.code} className={row.active ? undefined : styles.retired} data-reason-code={row.code}>
            <td>{row.code}</td>
            <td>{row.name}</td>
            <td className={styles.numeric}>{row.estDurationMin}</td>
            <td className={styles.numeric}>{percent(row.bufferPct)}</td>
            <td className={styles.numeric}>{suggestedMinutes([row]) ?? "Not available"}</td>
            <td className={styles.numeric}>{row.qualifiedTechnicians}</td>
            <td><span className={styles.status} data-active={row.active}>{row.active ? "Active" : "Retired"}</span></td>
            <td><div className={styles.actions}>
              <Button variant="text" disabled={busy} onClick={() => { setError(null); setEditing(row.code); }}>Edit</Button>
              <Button variant="text" disabled={busy} onClick={() => void setActive(row, !row.active)}>{row.active ? "Retire" : "Restore"}</Button>
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </Panel>
  </>;
}

/**
 * A code's row open for editing. Its draft follows the code as it changes elsewhere: untouched, it takes the new
 * values; edited, it keeps what was typed, says the code changed, and saving waits until the user loads the changes or
 * cancels, so a save never overwrites a newer one unseen.
 */
function EditRow({ row, busy, onSave, onCancel }: { row: ReasonCodeRow; busy: boolean; onSave: (edit: RowDraft) => void; onCancel: () => void }) {
  const { draft, setDraft, changedElsewhere, loadLatest } = useSyncedDraft(rowDraft(row), rowDraft(row));
  return <>
    <tr className={row.active ? undefined : styles.retired} data-reason-code={row.code}>
      <td>{row.code}</td>
      <td><input className={styles.input} aria-label={`Label for ${row.code}`} maxLength={120} value={draft.name}
        onChange={event => { const name = event.target.value; setDraft(current => ({ ...current, name })); }} /></td>
      <td className={styles.numeric}><input className={styles.input} aria-label={`Minutes for ${row.code}`} inputMode="numeric" value={draft.minutes}
        onChange={event => { const minutes = event.target.value; setDraft(current => ({ ...current, minutes })); }} /></td>
      <td className={styles.numeric}><input className={styles.input} aria-label={`Buffer for ${row.code}`} inputMode="decimal" value={draft.buffer}
        onChange={event => { const buffer = event.target.value; setDraft(current => ({ ...current, buffer })); }} /></td>
      <td className={styles.numeric}>{suggestedMinutes([row]) ?? "Not available"}</td>
      <td className={styles.numeric}>{row.qualifiedTechnicians}</td>
      <td><span className={styles.status} data-active={row.active}>{row.active ? "Active" : "Retired"}</span></td>
      <td><div className={styles.actions}>
        <Button disabled={busy || changedElsewhere} onClick={() => onSave(draft)}
          title={changedElsewhere ? "Load their changes before saving." : undefined}>Save</Button>
        <Button variant="text" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div></td>
    </tr>
    {changedElsewhere && <tr><td colSpan={8}><ChangedElsewhere message={`Reason code ${row.code} changed elsewhere.`} onLoad={loadLatest} /></td></tr>}
  </>;
}
