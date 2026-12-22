"use client";

import { useId, type HTMLInputTypeAttribute } from "react";
import styles from "./customers.module.css";

/* The design's outlined fields with their label on the border, for dates, times, long text and lists without a blank. */

export function InputField({ label, value, onChange, type = "text", maxLength, min, max, inputMode, autoComplete = "off", required = false, disabled = false, suggestions, describedBy }: {
  label: string; value: string; onChange: (value: string) => void; type?: HTMLInputTypeAttribute; maxLength?: number; min?: string; max?: string;
  inputMode?: "numeric" | "tel" | "email"; autoComplete?: string; required?: boolean; disabled?: boolean;
  /** Values used before, offered while one is typed. */
  suggestions?: readonly string[]; describedBy?: string;
}) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <input id={id} type={type} value={value} maxLength={maxLength} min={min} max={max} disabled={disabled} inputMode={inputMode} autoComplete={autoComplete} aria-required={required}
        list={suggestions === undefined ? undefined : `${id}-list`} aria-describedby={describedBy} onChange={event => onChange(event.target.value)} />
      {suggestions !== undefined && <datalist id={`${id}-list`}>{suggestions.map(item => <option key={item} value={item} />)}</datalist>}
    </div>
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
        <label htmlFor={id}>{label}</label>
        <textarea id={id} value={value} maxLength={maxLength} rows={4} aria-required={required} onChange={event => onChange(event.target.value)} />
      </div>
      <span aria-hidden>{value.length}/{maxLength}</span>
    </div>
  );
}

export function CheckField({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className={styles.check}><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{label}</label>;
}
