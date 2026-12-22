"use client";

import { useId, type HTMLInputTypeAttribute } from "react";
import styles from "./customers.module.css";

/* The design's outlined fields: the label stands inside an empty field and moves to its border once it has a value. */

const OPTIONAL = " (Optional)";
/** A field's name. "(Optional)" is said under the field, as the design does, and still read with the name. */
function FieldLabel({ id, label }: { id: string; label: string }) {
  return <label htmlFor={id}>{label.endsWith(OPTIONAL) ? <>{label.slice(0, -OPTIONAL.length)}<span className="sr-only">{OPTIONAL}</span></> : label}</label>;
}
/** The line under a field: what helps to fill it in, or that it may stay empty. */
function Helper({ id, label, hint }: { id: string; label: string; hint?: string }) {
  if (hint !== undefined) return <small id={`${id}-hint`} className={styles.helper}>{hint}</small>;
  return label.endsWith(OPTIONAL) ? <small className={styles.helper} aria-hidden>Optional</small> : null;
}

export function InputField({ label, value, onChange, type = "text", maxLength, min, max, inputMode, autoComplete = "off", required = false, disabled = false, suggestions, describedBy, hint }: {
  label: string; value: string; onChange: (value: string) => void; type?: HTMLInputTypeAttribute; maxLength?: number; min?: string; max?: string;
  inputMode?: "numeric" | "tel" | "email"; autoComplete?: string; required?: boolean; disabled?: boolean;
  /** Values used before, offered while one is typed. */
  suggestions?: readonly string[]; describedBy?: string;
  /** Help under the field. */
  hint?: string;
}) {
  const id = useId();
  return (
    <div className={styles.fieldBox}><div className={styles.field}>
      <FieldLabel id={id} label={label} />
      <input id={id} type={type} value={value} placeholder=" " maxLength={maxLength} min={min} max={max} disabled={disabled} inputMode={inputMode} autoComplete={autoComplete} aria-required={required}
        list={suggestions === undefined ? undefined : `${id}-list`} aria-describedby={describedBy ?? (hint === undefined ? undefined : `${id}-hint`)} onChange={event => onChange(event.target.value)} />
      {suggestions !== undefined && <datalist id={`${id}-list`}>{suggestions.map(item => <option key={item} value={item} />)}</datalist>}
    </div><Helper id={id} label={label} hint={hint} /></div>
  );
}

export function ChoiceField<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={event => { const chosen = options.find(option => option.value === event.target.value); if (chosen !== undefined) onChange(chosen.value); }}>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  );
}

/** A long text with how much of its limit is used. */
export function NoteField({ label, value, onChange, maxLength, required = false }: {
  label: string; value: string; onChange: (value: string) => void; maxLength: number; required?: boolean;
}) {
  const id = useId();
  return (
    <div className={styles.noteField}>
      <div className={`${styles.field} ${styles.fieldTall}`}>
        <FieldLabel id={id} label={label} />
        <textarea id={id} value={value} placeholder=" " maxLength={maxLength} rows={4} aria-required={required} onChange={event => onChange(event.target.value)} />
      </div>
      <Helper id={id} label={label} /><span aria-hidden>{value.length}/{maxLength}</span>
    </div>
  );
}

export function CheckField({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className={styles.check}><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{label}</label>;
}
