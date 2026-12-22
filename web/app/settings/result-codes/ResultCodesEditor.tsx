"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, readResponse } from "@/lib/contracts";
import { resultCodeSaved } from "@/lib/reviewContracts";
import { Button, ChangedElsewhere, Panel } from "@/app/portal/ui";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import styles from "../settingsTable.module.css";
import own from "./resultCodes.module.css";

export interface ResultCodeRow { code: string; name: string; active: boolean; workOrders: number }

const API = "/api/settings/result-codes";
async function send(url: string, method: "POST" | "PATCH", body: unknown) {
  await readResponse(await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), resultCodeSaved);
}

/** The client's result codes with a form to add one, and each row's label editable in place. */
export default function ResultCodesEditor({ codes }: { codes: readonly ResultCodeRow[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ code: "", name: "" });
  useLiveHold(busy);
  const editingRow = editing === null ? null : codes.find(row => row.code === editing) ?? null;

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await action(); router.refresh(); return true; }
    catch (failure) { setError(errorMessage(failure, "The result code could not be saved. Try again.")); return false; }
    finally { setBusy(false); }
  }
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run(() => send(API, "POST", { code: draft.code.trim(), name: draft.name.trim() }))) setDraft({ code: "", name: "" });
  }
  const change = (row: ResultCodeRow, changed: { name?: string; active?: boolean }) =>
    run(() => send(`${API}/${encodeURIComponent(row.code)}`, "PATCH", { name: row.name, active: row.active, ...changed }));

  return <>
    <form className={`${styles.addForm} ${own.addForm}`} onSubmit={add} aria-label="Add a result code">
      <label>Code<input className={styles.input} required maxLength={40} value={draft.code} onChange={event => setDraft({ ...draft, code: event.target.value })} /></label>
      <label>Label<input className={styles.input} required maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <Button type="submit" disabled={busy}>Add Result Code</Button>
    </form>
    {error !== null && <p className={styles.error} role="alert">{error}</p>}
    {editing !== null && editingRow === null && <div className={styles.error} role="status">
      Result code {editing} was removed elsewhere. <Button variant="text" onClick={() => setEditing(null)}>Close</Button></div>}
    <Panel className={styles.panel} label="Result Codes">
      <table className={styles.table}>
        <thead><tr><th>Code</th><th>Label</th><th className={styles.numeric}>Work Orders</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{codes.length === 0 ? <tr><td colSpan={5}>No result codes yet. Add one above to start finalizing work orders.</td></tr> : codes.map(row => editing === row.code
          ? <EditRow key={row.code} row={row} busy={busy} onCancel={() => setEditing(null)} onSave={name => void change(row, { name }).then(saved => { if (saved) setEditing(null); })} />
          : <tr key={row.code} className={row.active ? undefined : styles.retired} data-result-code={row.code}>
            <td>{row.code}</td>
            <td>{row.name}</td>
            <td className={styles.numeric}>{row.workOrders}</td>
            <td><span className={styles.status} data-active={row.active}>{row.active ? "Active" : "Retired"}</span></td>
            <td><div className={styles.actions}>
              <Button variant="text" disabled={busy} onClick={() => { setError(null); setEditing(row.code); }}>Edit</Button>
              <Button variant="text" disabled={busy} onClick={() => void change(row, { active: !row.active })}>{row.active ? "Retire" : "Restore"}</Button>
            </div></td>
          </tr>)}</tbody>
      </table>
    </Panel>
  </>;
}

/** A code's row open for editing. Untouched, its label follows changes made elsewhere; edited, it keeps what was typed and says so. */
function EditRow({ row, busy, onSave, onCancel }: { row: ResultCodeRow; busy: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const { draft, setDraft, changedElsewhere, loadLatest } = useSyncedDraft({ name: row.name }, { name: row.name });
  return <>
    <tr className={row.active ? undefined : styles.retired} data-result-code={row.code}>
      <td>{row.code}</td>
      <td><input className={styles.input} aria-label={`Label for ${row.code}`} maxLength={120} value={draft.name} onChange={event => { const name = event.target.value; setDraft(() => ({ name })); }} /></td>
      <td className={styles.numeric}>{row.workOrders}</td>
      <td><span className={styles.status} data-active={row.active}>{row.active ? "Active" : "Retired"}</span></td>
      <td><div className={styles.actions}>
        <Button disabled={busy || changedElsewhere || draft.name.trim() === ""} onClick={() => onSave(draft.name.trim())} title={changedElsewhere ? "Load their changes before saving." : undefined}>Save</Button>
        <Button variant="text" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div></td>
    </tr>
    {changedElsewhere && <tr><td colSpan={5}><ChangedElsewhere message={`Result code ${row.code} changed elsewhere.`} onLoad={loadLatest} /></td></tr>}
  </>;
}
