"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { MAX_REASON_CODES } from "@/lib/reasonCodesCore";
import styles from "./workOrderForm.module.css";

export interface ReasonCodeOption {
  code: string;
  name: string;
  estDurationMin: number;
  bufferPct: number;
}

const LABELS = ["Reason code", "Second reason code", "Third reason code"] as const;

/** "Softener service (SOFT), 60 min", as every list of reason codes names one. */
export const reasonCodeText = (option: ReasonCodeOption) => `${option.name} (${option.code}), ${option.estDurationMin} min`;

/** The options whose name or code holds every word typed, in their own order. */
function matching(options: readonly ReasonCodeOption[], query: string): ReasonCodeOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(word => word !== "");
  return options.filter(option => {
    const text = `${option.name} ${option.code}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}

/**
 * One reason code, found by typing part of its name or code. The matches open in a list under the field; arrow keys
 * move through them, Enter or a click chooses one, and Escape closes the list. Leaving the field without choosing keeps
 * the code chosen before.
 */
function ReasonCodeField({ id, label, options, value, onChoose, disabled }: {
  id: string; label: string; options: readonly ReasonCodeOption[]; value: string; onChoose: (code: string) => void; disabled: boolean;
}) {
  const chosen = options.find(option => option.code === value) ?? null;
  // What is typed while searching; null shows the chosen code.
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const open = query !== null;
  const found = open ? matching(options, query) : [];
  const listId = `${id}-list`;
  const choose = (option: ReasonCodeOption) => { onChoose(option.code); setQuery(null); };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) { setQuery(""); setActive(0); return; }
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(current => found.length === 0 ? 0 : (current + step + found.length) % found.length);
    } else if (event.key === "Enter" && open) {
      // Enter chooses the match rather than sending the form.
      event.preventDefault();
      const option = found[active];
      if (option !== undefined) choose(option);
    } else if (event.key === "Escape" && open) {
      // The list closes; the window stays open.
      event.preventDefault();
      event.stopPropagation();
      setQuery(null);
    }
  };
  const activeOption = found[active];
  return <div className={styles.combo}>
    <label className={styles.label} htmlFor={id}>{label}</label>
    <input id={id} className={styles.input} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
      aria-activedescendant={open && activeOption !== undefined ? `${id}-${activeOption.code}` : undefined} autoComplete="off"
      placeholder="Type to search reason codes" disabled={disabled}
      value={query ?? (chosen === null ? "" : reasonCodeText(chosen))}
      onFocus={event => { setQuery(""); setActive(0); event.currentTarget.select(); }}
      onChange={event => { setQuery(event.target.value); setActive(0); }}
      onBlur={() => setQuery(null)} onKeyDown={onKey} />
    {open && <ul id={listId} className={styles.comboList} role="listbox" aria-label={`${label} options`}>
      {found.length === 0 && <li className={styles.comboEmpty}>No reason code matches.</li>}
      {found.map((option, index) => <li key={option.code} id={`${id}-${option.code}`} role="option" aria-selected={index === active}
        className={styles.comboOption} onMouseEnter={() => setActive(index)}
        // Chosen on mouse down, before the field's blur closes the list.
        onMouseDown={event => { event.preventDefault(); choose(option); }}>
        {option.name} <small>({option.code}), {option.estDurationMin} min</small>
      </li>)}
    </ul>}
  </div>;
}

/**
 * One to three reason codes, the first required. A code chosen in one place is not offered in another, and a second
 * or third code can be removed again.
 */
export default function ReasonCodePicker({ options, value, onChange, disabled }: {
  options: readonly ReasonCodeOption[];
  /** The codes in order; "" is a place not chosen yet. */
  value: readonly string[];
  onChange: (codes: string[]) => void;
  disabled: boolean;
}) {
  const id = useId();
  const set = (index: number, code: string) => onChange(value.map((item, at) => at === index ? code : item));
  const canAdd = value.length < MAX_REASON_CODES && value.every(code => code !== "");
  return <div className={styles.serviceFieldset}>
    {options.length === 0 && <div className={styles.error}>No reason codes are active. Add them under Settings, Reason codes.</div>}
    {value.map((code, index) => <div key={index} className={styles.reasonRow}>
      <ReasonCodeField id={`${id}-${index}`} label={LABELS[index] ?? `Reason code ${index + 1}`} value={code} disabled={disabled}
        options={options.filter(option => option.code === code || !value.includes(option.code))} onChoose={next => set(index, next)} />
      {index > 0 && <button type="button" className={styles.linkButton} disabled={disabled}
        onClick={() => onChange(value.filter((_, at) => at !== index))}>Remove {LABELS[index]?.toLowerCase() ?? "code"}</button>}
    </div>)}
    {canAdd && <button type="button" className={styles.linkButton} disabled={disabled} onClick={() => onChange([...value, ""])}>
      Add another reason code
    </button>}
  </div>;
}
