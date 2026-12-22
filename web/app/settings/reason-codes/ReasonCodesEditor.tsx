"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp } from "lucide-react";
import { serviceColor } from "@/lib/categoryColors";
import { categorySaved, errorMessage, reasonCodeSaved, reasonCodesMoved } from "@/lib/contracts";
import { UNCATEGORIZED, type CategoryRef } from "@/lib/reasonCodeCategories";
import { MAX_DURATION_MIN, MIN_DURATION_MIN, suggestedMinutes } from "@/lib/reasonCodesCore";
import { Confirm } from "@/app/customers/Modal";
import { useNotice } from "@/app/customers/useNotice";
import { Button, ChangedElsewhere, PageHeader, Panel } from "@/app/portal/ui";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import { CategoryDialog, StrandedVisits, type CategoryDraft } from "./CategoryDialogs";
import { send, VisitsStranded, type StrandedVisit } from "./send";
import table from "../settingsTable.module.css";
import styles from "./reasonCodes.module.css";

export interface ReasonCodeRow {
  code: string;
  name: string;
  estDurationMin: number;
  bufferPct: number;
  active: boolean;
  categoryId: string | null;
  qualifiedTechnicians: number;
}

const CODES = "/api/settings/reason-codes", CATEGORIES = "/api/settings/reason-code-categories";
/** The value of a category select for codes in none. */
const NONE = "";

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

interface RowDraft { name: string; minutes: string; buffer: string; category: string }
const rowDraft = (row: ReasonCodeRow): RowDraft => ({ name: row.name, minutes: String(row.estDurationMin), buffer: percent(row.bufferPct), category: row.categoryId ?? NONE });
const NEW_CODE = { code: "", name: "", minutes: "", buffer: "15", category: NONE };
const countText = (count: number) => `${count} ${count === 1 ? "code" : "codes"}`;

/** What is open over the page. */
type Opened = { kind: "add" } | { kind: "edit" | "delete"; id: string }
  /** A move the visits stopped: `retry` makes it with the technicians qualified. */
  | { kind: "stranded"; visits: StrandedVisit[]; category: string; retry: (qualify: string[]) => Promise<void> };

/**
 * The client's reason codes under their categories. A category sets its codes' color and who is qualified for them, so
 * here categories are made, colored and ordered, and codes are added, edited in place and moved between them.
 */
export default function ReasonCodesEditor({ codes, categories }: { codes: readonly ReasonCodeRow[]; categories: readonly CategoryRef[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<Opened | null>(null);
  // The code whose row is open for editing; its draft lives in EditRow and follows changes made elsewhere.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState(NEW_CODE);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [target, setTarget] = useState<string | null>(null);
  const { tell, note } = useNotice();
  useLiveHold(busy);
  const editingRow = editing === null ? null : codes.find(row => row.code === editing) ?? null;
  // A code removed elsewhere is no longer ticked, and a category deleted elsewhere is no longer chosen.
  const chosen = codes.filter(row => ticked.has(row.code)).map(row => row.code);
  const known = (id: string) => id === NONE || categories.some(item => item.id === id);
  const nameOf = (id: string | null) => categories.find(item => item.id === id)?.name ?? UNCATEGORIZED;
  const changing = opened !== null && opened.kind === "edit" ? categories.find(item => item.id === opened.id) : undefined;
  const deleting = opened !== null && opened.kind === "delete" ? categories.find(item => item.id === opened.id) : undefined;

  async function run(action: () => Promise<unknown>, done: string | null, failed = "The change could not be saved. Try again."): Promise<boolean> {
    setBusy(true); setError(null);
    try { await action(); router.refresh(); setOpened(null); if (done !== null) tell(done); return true; }
    catch (failure) { if (failure instanceof VisitsStranded) throw failure; setError(errorMessage(failure, failed)); return false; }
    finally { setBusy(false); }
  }

  /** Makes a change that puts codes in another category, asking first about the booked visits it would strand. */
  async function move(categoryId: string | null, make: (qualify: string[]) => Promise<unknown>, after: () => void, done: string, qualify: string[] = []) {
    try { if (await run(() => make(qualify), done)) after(); }
    catch (failure) {
      if (!(failure instanceof VisitsStranded)) throw failure;
      setOpened({ kind: "stranded", visits: failure.visits, category: nameOf(categoryId), retry: ids => move(categoryId, make, after, done, ids) });
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const time = timing(draft.minutes, draft.buffer);
    if ("problem" in time) { setError(time.problem); return; }
    const code = draft.code.trim();
    if (await run(() => send(CODES, "POST", reasonCodeSaved, { code, name: draft.name.trim(), ...time, categoryId: known(draft.category) && draft.category !== NONE ? draft.category : null }), `Reason code ${code} was added.`))
      setDraft({ ...NEW_CODE, category: draft.category });
  }

  async function saveEdit(row: ReasonCodeRow, edit: RowDraft) {
    const time = timing(edit.minutes, edit.buffer);
    if ("problem" in time) { setError(time.problem); return; }
    const categoryId = edit.category === NONE ? null : edit.category;
    await move(categoryId, qualify => send(`${CODES}/${encodeURIComponent(row.code)}`, "PATCH", reasonCodeSaved,
      { name: edit.name.trim(), ...time, active: row.active, ...(categoryId === row.categoryId ? {} : { move: { categoryId, qualify } }) }), () => setEditing(null), `Reason code ${row.code} was saved.`);
  }

  const setActive = (row: ReasonCodeRow, active: boolean) => run(() => send(`${CODES}/${encodeURIComponent(row.code)}`, "PATCH", reasonCodeSaved,
    { name: row.name, estDurationMin: row.estDurationMin, bufferPct: row.bufferPct, active }), null);
  const moveTicked = (to: string) => { const categoryId = to === NONE ? null : to;
    return move(categoryId, qualify => send(`${CATEGORIES}/move`, "POST", reasonCodesMoved, { codes: chosen, categoryId, qualify }), () => { setTicked(new Set()); setTarget(null); }, `${countText(chosen.length)} moved to ${nameOf(categoryId)}.`); };
  const shift = (category: CategoryRef, by: -1 | 1) => run(() => send(`${CATEGORIES}/${encodeURIComponent(category.id)}/order`, "POST", categorySaved, { by }), null);
  const saveCategory = (category: CategoryRef | null, next: CategoryDraft, was: CategoryDraft) => category === null
    ? run(() => send(CATEGORIES, "POST", categorySaved, next), `The category ${next.name} was added.`)
    : run(() => send(`${CATEGORIES}/${encodeURIComponent(category.id)}`, "PATCH", categorySaved, { ...next, was }), `The category ${next.name} was saved.`);

  const tick = (rows: readonly ReasonCodeRow[], on: boolean) => setTicked(current => { const next = new Set(current); for (const row of rows) if (on) next.add(row.code); else next.delete(row.code); return next; });
  const show = (next: Opened) => { setError(null); setOpened(next); };
  const options = <><option value={NONE}>{UNCATEGORIZED}</option>{categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</>;
  const loose = codes.filter(row => row.categoryId === null);

  const list = (rows: readonly ReasonCodeRow[], name: string) => {
    const on = rows.filter(row => ticked.has(row.code)).length;
    return <table className={`${table.table} ${styles.codes}`}>
      <colgroup><col /><col /><col /><col /><col /><col /><col /><col /><col /></colgroup>
      <thead><tr><th><input type="checkbox" aria-label={`Select every code in ${name}`} checked={on === rows.length} ref={element => { if (element !== null) element.indeterminate = on > 0 && on < rows.length; }} onChange={event => tick(rows, event.target.checked)} /></th>
        <th>Code</th><th>Label</th><th className={table.numeric}>Minutes</th><th className={table.numeric}>Buffer (%)</th>
        <th className={table.numeric}>Suggests (min)</th><th className={table.numeric}>Technicians</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{rows.map(row => {
        if (editing === row.code) return <EditRow key={row.code} row={row} categories={options} busy={busy} onSave={edit => void saveEdit(row, edit)} onCancel={() => setEditing(null)} />;
        return <tr key={row.code} className={row.active ? undefined : table.retired} data-reason-code={row.code}>
          <td><input type="checkbox" aria-label={`Select ${row.code}`} checked={ticked.has(row.code)} onChange={event => tick([row], event.target.checked)} /></td>
          <td>{row.code}</td>
          <td>{row.name}</td>
          <td className={table.numeric}>{row.estDurationMin}</td>
          <td className={table.numeric}>{percent(row.bufferPct)}</td>
          <td className={table.numeric}>{suggestedMinutes([row]) ?? "Not available"}</td>
          <td className={table.numeric}>{row.qualifiedTechnicians}</td>
          <td><span className={table.status} data-active={row.active}>{row.active ? "Active" : "Retired"}</span></td>
          <td><div className={table.actions}>
            <Button variant="text" disabled={busy} onClick={() => { setError(null); setEditing(row.code); }}>Edit</Button>
            <Button variant="text" disabled={busy} onClick={() => void setActive(row, !row.active)}>{row.active ? "Retire" : "Restore"}</Button>
          </div></td>
        </tr>;
      })}</tbody>
    </table>;
  };

  return <>
    <PageHeader crumbs={["Settings", "Reason Codes"]} title="Reason Codes"
      description="What a work order can be for. A category gives its codes their color on every page, and technicians are qualified for a whole category. Minutes and buffer suggest a work order's time allotted."
      actions={<Button variant="outlined" onClick={() => show({ kind: "add" })}>Add Category</Button>} />
    <form className={`${table.addForm} ${styles.addForm}`} onSubmit={add} aria-label="Add a reason code">
      <label>Code<input className={table.input} required maxLength={40} value={draft.code} onChange={event => setDraft({ ...draft, code: event.target.value })} /></label>
      <label>Label<input className={table.input} required maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Category<select className={table.input} value={known(draft.category) ? draft.category : NONE} onChange={event => setDraft({ ...draft, category: event.target.value })}>{options}</select></label>
      <label>Minutes<input className={table.input} required inputMode="numeric" value={draft.minutes} onChange={event => setDraft({ ...draft, minutes: event.target.value })} /></label>
      <label>Buffer (%)<input className={table.input} required inputMode="decimal" value={draft.buffer} onChange={event => setDraft({ ...draft, buffer: event.target.value })} /></label>
      <Button type="submit" disabled={busy}>Add Reason Code</Button>
    </form>
    {error !== null && opened === null && <p className={table.error} role="alert">{error}</p>}
    {editing !== null && editingRow === null && <div className={table.error} role="status">
      Reason code {editing} was removed elsewhere. <Button variant="text" onClick={() => setEditing(null)}>Close</Button></div>}

    {codes.length === 0 && categories.length === 0 && <Panel className={styles.none} label="Reason Codes"><p>No reason codes yet. Add one above, or import WaterFlex&apos;s list.</p></Panel>}
    {[...categories.map(category => ({ category, rows: codes.filter(row => row.categoryId === category.id) })), ...(loose.length === 0 ? [] : [{ category: null, rows: loose }])].map(({ category, rows }) => {
      const name = category?.name ?? UNCATEGORIZED, place = category === null ? -1 : categories.indexOf(category);
      return <Panel key={category?.id ?? NONE} className={styles.category} label={name}>
        <div className={styles.head} data-category={name}>
          <span className={styles.dot} style={{ background: serviceColor(category).color }} aria-hidden />
          <h2>{name}</h2><span className={styles.count}>{countText(rows.length)}</span>
          {category === null ? <p>Drawn in gray, and each qualified on its own, until they are in a category.</p> : <div className={table.actions}>
            <button type="button" className={styles.arrow} aria-label={`Move ${name} up`} disabled={busy || place === 0} onClick={() => void shift(category, -1)}><ArrowUp size={14} aria-hidden /></button>
            <button type="button" className={styles.arrow} aria-label={`Move ${name} down`} disabled={busy || place === categories.length - 1} onClick={() => void shift(category, 1)}><ArrowDown size={14} aria-hidden /></button>
            <Button variant="text" disabled={busy} onClick={() => show({ kind: "edit", id: category.id })}>Edit Category</Button>
            <Button variant="text" disabled={busy || rows.length > 0} title={rows.length > 0 ? "Move its codes to another category first." : undefined} onClick={() => show({ kind: "delete", id: category.id })}>Delete</Button>
          </div>}
        </div>
        {rows.length === 0 ? <p className={styles.empty}>No codes yet. Choose this category when you add a code, or tick codes below and move them here.</p> : <div className={styles.scroll}>{list(rows, name)}</div>}
      </Panel>;
    })}

    {chosen.length > 0 && <div className={styles.bar} role="region" aria-label="Move reason codes">
      <strong>{countText(chosen.length)} selected</strong>
      <label>Move to<select className={table.input} value={target === null || !known(target) ? "choose" : target} onChange={event => setTarget(event.target.value)}><option value="choose" disabled>Choose a category</option>{options}</select></label>
      <Button disabled={busy || target === null || !known(target)} onClick={() => { if (target !== null) void moveTicked(target); }}>Move</Button>
      <Button variant="text" disabled={busy} onClick={() => setTicked(new Set())}>Clear Selection</Button>
    </div>}

    {(opened?.kind === "add" || changing !== undefined) && <CategoryDialog key={changing?.id ?? "add"} category={changing ?? null} categories={categories} busy={busy} error={error}
      onSave={(next, was) => void saveCategory(changing ?? null, next, was)} onClose={() => setOpened(null)} />}
    {deleting !== undefined && <Confirm title={`Delete ${deleting.name}?`} note="No reason code is in this category. Its color can be used again." stay="Keep Category" go="Delete" busy={busy} error={error}
      onStay={() => setOpened(null)} onGo={() => void run(() => send(`${CATEGORIES}/${encodeURIComponent(deleting.id)}`, "DELETE", categorySaved), `The category ${deleting.name} was deleted.`)} />}
    {opened?.kind === "stranded" && <StrandedVisits visits={opened.visits} category={opened.category} busy={busy} error={error} onQualify={ids => void opened.retry(ids)} onClose={() => { setError(null); setOpened(null); }} />}
    {note}
  </>;
}

/**
 * A code's row open for editing. Its draft follows the code as it changes elsewhere: untouched, it takes the new
 * values; edited, it keeps what was typed, says the code changed, and saving waits until the user loads the changes or
 * cancels, so a save never overwrites a newer one unseen.
 */
function EditRow({ row, categories, busy, onSave, onCancel }: { row: ReasonCodeRow; categories: React.ReactNode; busy: boolean; onSave: (edit: RowDraft) => void; onCancel: () => void }) {
  const { draft, setDraft, changedElsewhere, loadLatest } = useSyncedDraft(rowDraft(row), rowDraft(row));
  const set = (change: Partial<RowDraft>) => setDraft(current => ({ ...current, ...change }));
  return <>
    <tr className={row.active ? undefined : table.retired} data-reason-code={row.code}>
      <td />
      <td>{row.code}</td>
      <td><div className={styles.editCell}><input className={table.input} aria-label={`Label for ${row.code}`} maxLength={120} value={draft.name} onChange={event => set({ name: event.target.value })} />
        <select className={table.input} aria-label={`Category for ${row.code}`} value={draft.category} onChange={event => set({ category: event.target.value })}>{categories}</select></div></td>
      <td className={table.numeric}><input className={table.input} aria-label={`Minutes for ${row.code}`} inputMode="numeric" value={draft.minutes} onChange={event => set({ minutes: event.target.value })} /></td>
      <td className={table.numeric}><input className={table.input} aria-label={`Buffer for ${row.code}`} inputMode="decimal" value={draft.buffer} onChange={event => set({ buffer: event.target.value })} /></td>
      <td className={table.numeric}>{suggestedMinutes([row]) ?? "Not available"}</td>
      <td className={table.numeric}>{row.qualifiedTechnicians}</td>
      <td><span className={table.status} data-active={row.active}>{row.active ? "Active" : "Retired"}</span></td>
      <td><div className={table.actions}>
        <Button disabled={busy || changedElsewhere} onClick={() => onSave(draft)}
          title={changedElsewhere ? "Load their changes before saving." : undefined}>Save</Button>
        <Button variant="text" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div></td>
    </tr>
    {changedElsewhere && <tr><td colSpan={9}><ChangedElsewhere message={`Reason code ${row.code} changed elsewhere.`} onLoad={loadLatest} /></td></tr>}
  </>;
}
