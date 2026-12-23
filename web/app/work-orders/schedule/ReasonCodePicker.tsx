"use client";

import { Fragment, useId, useState, type KeyboardEvent } from "react";
import { serviceColor } from "@/lib/categoryColors";
import { groupByCategory, UNCATEGORIZED, type ReasonCodeRef } from "@/lib/reasonCodeCategories";
import { MAX_REASON_CODES } from "@/lib/reasonCodesCore";
import { FieldFrame } from "@/app/portal/ui/fields";
import styles from "./workOrderForm.module.css";

export interface ReasonCodeOption extends ReasonCodeRef {
  estDurationMin: number;
  bufferPct: number;
}

const LABELS = ["Reason Code", "Second Reason Code", "Third Reason Code"] as const;

/** "Softener service (SOFT), 60 min", as every list of reason codes names one. */
export const reasonCodeText = (option: ReasonCodeOption) => `${option.name} (${option.code}), ${option.estDurationMin} min`;

/** The options whose name, code or category holds every word typed, under their categories. */
function matching(options: readonly ReasonCodeOption[], query: string): ReasonCodeOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(word => word !== "");
  return groupByCategory(options.filter(option => {
    const text = `${option.name} ${option.code} ${option.category?.name ?? UNCATEGORIZED}`.toLowerCase();
    return words.every(word => text.includes(word));
  })).flatMap(group => group.codes);
}

/**
 * One reason code, found by typing part of its name or code. The matches open in a list under the field; arrow keys
 * move through them, Enter or a click chooses one, and Escape closes the list. Leaving the field without choosing keeps
 * the code chosen before.
 */
function ReasonCodeField({ id, label, options, value, onChoose, disabled, compact }: {
  id: string; label: string; options: readonly ReasonCodeOption[]; value: string; onChoose: (code: string) => void; disabled: boolean; compact: boolean;
}) {
  const chosen = options.find(option => option.code === value) ?? null;
  // What is typed while searching; null shows the chosen code.
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const open = query !== null;
  const found = open ? matching(options, query) : [];
  // A client that sorted none of its codes sees a plain list.
  const sorted = options.some(option => option.category !== null);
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
  return <FieldFrame id={id} label={label} empty={chosen === null && !open} prompt arrow>
    <input id={id} type="text" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
      aria-activedescendant={open && activeOption !== undefined ? `${id}-${activeOption.code}` : undefined} autoComplete="off"
      placeholder={open ? "Type to search reason codes" : "Select reason code"} disabled={disabled}
      value={query ?? (chosen === null ? "" : compact ? `${chosen.name} (${chosen.code})` : reasonCodeText(chosen))}
      onFocus={event => { setQuery(""); setActive(0); event.currentTarget.select(); }}
      onChange={event => { setQuery(event.target.value); setActive(0); }}
      onBlur={() => setQuery(null)} onKeyDown={onKey} />
    {open && <ul id={listId} className={styles.comboList} role="listbox" aria-label={`${label} options`}>
      {found.length === 0 && <li className={styles.comboEmpty}>No reason code matches.</li>}
      {found.map((option, index) => <Fragment key={option.code}>
        {sorted && (index === 0 || option.category?.id !== found[index - 1]?.category?.id) && <li className={styles.comboGroup} role="presentation" onMouseDown={event => event.preventDefault()}>
          <span style={{ background: serviceColor(option.category).color }} aria-hidden />{option.category?.name ?? UNCATEGORIZED}</li>}
        <li id={`${id}-${option.code}`} role="option" aria-selected={index === active} className={styles.comboOption} onMouseEnter={() => setActive(index)}
          ref={index === active ? element => element?.scrollIntoView({ block: "nearest" }) : undefined}
          // Chosen on mouse down, before the field's blur closes the list.
          onMouseDown={event => { event.preventDefault(); choose(option); }}>
          {option.name} <small>({option.code}), {option.estDurationMin} min</small>
        </li></Fragment>)}
    </ul>}
  </FieldFrame>;
}

/** Whether a work order with these codes can have one more: every place is chosen, and there are fewer than three. */
export const canAddCode = (value: readonly string[]) => value.length < MAX_REASON_CODES && value.every(code => code !== "");

/**
 * One to three reason codes, the first required. A code chosen in one place is not offered in another, and a second
 * or third code can be removed again.
 */
export default function ReasonCodePicker({ options, value, onChange, disabled, compact = false }: {
  options: readonly ReasonCodeOption[];
  /** The codes in order; "" is a place not chosen yet. */
  value: readonly string[];
  onChange: (codes: string[]) => void;
  disabled: boolean;
  /** For a narrow form: the code chosen is shown without its minutes, and the form itself offers to add another (`canAddCode`). */
  compact?: boolean;
}) {
  const id = useId();
  const set = (index: number, code: string) => onChange(value.map((item, at) => at === index ? code : item));
  return <div className={styles.codes}>
    {options.length === 0 && <div className={styles.error}>No reason codes are active. Add them under Settings, Reason Codes.</div>}
    {value.map((code, index) => <div key={index}>
      <ReasonCodeField id={`${id}-${index}`} label={LABELS[index] ?? `Reason Code ${index + 1}`} value={code} disabled={disabled} compact={compact}
        options={options.filter(option => option.code === code || !value.includes(option.code))} onChoose={next => set(index, next)} />
      {index > 0 && <button type="button" className={styles.linkButton} disabled={disabled}
        onClick={() => onChange(value.filter((_, at) => at !== index))}>Remove {LABELS[index] ?? "Code"}</button>}
    </div>)}
    {!compact && canAddCode(value) && <button type="button" className={styles.linkButton} disabled={disabled} onClick={() => onChange([...value, ""])}>
      Add Another Reason Code
    </button>}
  </div>;
}
