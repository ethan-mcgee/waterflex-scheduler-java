"use client";

import { Fragment, useEffect, useId, useRef, useState, type HTMLInputTypeAttribute, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { Search } from "lucide-react";
import styles from "./fields.module.css";

/*
 * The portal's one set of fields, after the design: an outlined box whose label stands on its border, and inside it
 * while it is empty. Forms, windows and filter bars all draw theirs from here.
 */

export interface FieldOption<T extends string = string> { value: T; label: string }

/** For a form that marks what differs from its saved values: `was` stands in the gap under the field and moves nothing. */
interface SavedValue { changed?: boolean; was?: string | null }

const OPTIONAL = " (Optional)";

/** What a reader hears after a field's name and value: its help, then the value it had. */
function described(...ids: readonly (string | false | undefined)[]): string | undefined {
  return ids.filter(id => id !== false && id !== undefined).join(" ") || undefined;
}

/**
 * What every field shares: its box, its label, and the line under it. "(Optional)" in a label is said under the field,
 * as the design does, and still read with the name.
 */
export function FieldFrame({ id, label, hint, counter, empty = false, prompt = false, hideLabel = false, tall = false, arrow = false, money = false, search = false, unit, changed = false, was = null, title, frame, children }: {
  id: string; label: string; children: ReactNode;
  /** Help under the field; its id is `${id}-hint`. */
  hint?: ReactNode; counter?: string;
  /** Nothing is chosen or typed: the label stands inside, or steps aside for the field's `prompt`. */
  empty?: boolean; prompt?: boolean;
  /** For a table's cells, whose column names them; the label is still read. */
  hideLabel?: boolean; tall?: boolean | "compact"; arrow?: boolean; money?: boolean; search?: boolean; title?: string; frame?: Ref<HTMLDivElement>;
  /** What a number counts, at the box's right once there is one. A press on it types in the field. */
  unit?: string;
} & SavedValue) {
  const optional = label.endsWith(OPTIONAL), name = optional ? label.slice(0, -OPTIONAL.length) : label;
  const help = hint ?? (optional ? "Optional" : null);
  return (
    <div className={styles.box} data-field title={title}>
      <div ref={frame} className={styles.field} data-empty={empty ? prompt ? "prompt" : "label" : undefined} data-tall={tall === false ? undefined : tall === "compact" ? "compact" : ""}
        data-arrow={arrow || undefined} data-money={money || undefined} data-search={search || undefined} data-changed={changed || undefined}>
        <label htmlFor={id} id={`${id}-label`} className={hideLabel ? "sr-only" : undefined}>{name}{optional && <span className="sr-only">{OPTIONAL}</span>}</label>
        {children}
        {unit !== undefined && <span className={styles.unit} aria-hidden onMouseDown={event => { event.preventDefault(); document.getElementById(id)?.focus(); }}>{unit}</span>}
        {was !== null && <span id={`${id}-was`} className={styles.was}>{was}</span>}
      </div>
      {(help !== null || counter !== undefined) && <p className={styles.under}>
        {help !== null && <span id={`${id}-hint`} aria-hidden={hint === undefined || undefined}>{help}</span>}{counter !== undefined && <span data-counter aria-hidden>{counter}</span>}
      </p>}
    </div>
  );
}

/** The browser shows an empty date's format in the field, so its label keeps to the border. */
const DATED: readonly HTMLInputTypeAttribute[] = ["date", "time", "datetime-local"];
const PLAIN_AMOUNT = /^[\d,]+(\.\d*)?$/;

export function InputField({ label, value, onChange, type = "text", maxLength, min, max, inputMode, autoComplete = "off", name, required = false, disabled = false, suggestions, describedBy, hint, prompt, hideLabel = false, money = false, enforce = false, pattern, title, unit, invalid = false, changed, was = null }: {
  label: string; value: string; onChange?: (value: string) => void; type?: HTMLInputTypeAttribute; maxLength?: number; min?: string; max?: string;
  inputMode?: "numeric" | "decimal" | "tel" | "email"; autoComplete?: string; name?: string; required?: boolean; disabled?: boolean;
  /** Values used before, offered while one is typed. */
  suggestions?: readonly string[]; describedBy?: string;
  /** Help under the field. */
  hint?: ReactNode;
  /** What to type, shown while the field is empty in place of its label. */
  prompt?: string;
  hideLabel?: boolean;
  /** An amount: at the field's right, with its dollar sign while it is not being typed. */
  money?: boolean;
  /** For a form the browser checks itself: it must be filled in, and match `pattern`, which `title` describes. */
  enforce?: boolean; pattern?: string; title?: string;
  unit?: string;
  /** The value cannot be saved as it is; the form says why. */
  invalid?: boolean;
} & SavedValue) {
  const id = useId();
  const [typing, setTyping] = useState(false);
  const shown = money && !typing && PLAIN_AMOUNT.test(value) ? `$${value}` : value;
  /** Taking the "$" away drops the selection the Tab key made, and what is typed next would go after the old amount. */
  function startAmount(input: HTMLInputElement) {
    const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
    flushSync(() => setTyping(true));
    if (all) input.select();
  }
  return (
    <FieldFrame id={id} label={label} hint={hint} empty={value === "" && !DATED.includes(type)} prompt={prompt !== undefined || hideLabel} hideLabel={hideLabel} money={money} unit={unit} changed={changed} was={was}>
      <input id={id} name={name} type={type} value={shown} placeholder={prompt} maxLength={maxLength} min={min} max={max} disabled={disabled} inputMode={inputMode} autoComplete={autoComplete} aria-required={required || undefined} required={enforce} pattern={pattern} title={title}
        list={suggestions === undefined ? undefined : `${id}-list`} aria-invalid={invalid || undefined} aria-describedby={described(describedBy ?? (hint !== undefined && `${id}-hint`), was !== null && `${id}-was`)}
        onFocus={money ? event => startAmount(event.currentTarget) : undefined} onBlur={money ? () => setTyping(false) : undefined} onChange={event => onChange?.(event.target.value)} />
      {suggestions !== undefined && <datalist id={`${id}-list`}>{suggestions.map(item => <option key={item} value={item} />)}</datalist>}
    </FieldFrame>
  );
}

/** An outlined select. Until something is chosen it shows its label inside, or its `prompt`; a choice once made can only be changed. */
export function ChoiceField<T extends string>({ label, value, options, onChange, prompt, name, required = false, disabled = false, hint, hideLabel = false, title, changed, was = null }: {
  label: string; value: T | ""; options: readonly FieldOption<T>[]; onChange?: (value: T) => void; prompt?: string; name?: string;
  required?: boolean; disabled?: boolean; hint?: ReactNode; hideLabel?: boolean; title?: string;
} & SavedValue) {
  const id = useId();
  // "" may be a choice of its own, such as "Any Technician"; otherwise it stands for nothing chosen.
  const offered = options.some(option => option.value === ""), empty = value === "" && !offered;
  return (
    <FieldFrame id={id} label={label} hint={hint} empty={empty} prompt={prompt !== undefined || hideLabel} hideLabel={hideLabel} title={title} changed={changed} was={was}>
      <select id={id} name={name} value={value} disabled={disabled} aria-required={required || undefined} aria-describedby={described(hint !== undefined && `${id}-hint`, was !== null && `${id}-was`)}
        onChange={event => { const chosen = options.find(option => option.value === event.target.value); if (chosen !== undefined) onChange?.(chosen.value); }}>
        {!offered && <option value="" disabled hidden>{prompt ?? ""}</option>}
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </FieldFrame>
  );
}

/** A long text with how much of its limit is used, or a `compact` one: a line tall, growing with what is typed. */
export function NoteField({ label, value, onChange, maxLength, required = false, hint, prompt, rows = 4, compact = false }: {
  label: string; value: string; onChange: (value: string) => void; maxLength: number; required?: boolean; hint?: string; prompt?: string; rows?: number; compact?: boolean;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} hint={hint} counter={compact ? undefined : `${value.length}/${maxLength}`} empty={value === ""} prompt={prompt !== undefined} tall={compact ? "compact" : true}>
      <textarea id={id} value={value} placeholder={prompt} maxLength={maxLength} rows={compact ? 1 : rows} aria-required={required || undefined} aria-describedby={hint === undefined ? undefined : `${id}-hint`} onChange={event => onChange(event.target.value)} />
    </FieldFrame>
  );
}

export function CheckField({ label, checked, onChange, note, disabled = false }: { label: ReactNode; checked: boolean; onChange: (checked: boolean) => void; note?: ReactNode; disabled?: boolean }) {
  return <label className={styles.check} data-note={note === undefined ? undefined : true}><input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} /><span>{label}{note !== undefined && <small>{note}</small>}</span></label>;
}

/** One of a few choices, with what it does said under it before it is made. */
export function RadioField({ name, label, checked, onChoose, note, disabled = false }: { name: string; label: ReactNode; checked: boolean; onChoose: () => void; note?: ReactNode; disabled?: boolean }) {
  return <label className={styles.check} data-note={note === undefined ? undefined : true}><input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChoose} /><span>{label}{note !== undefined && <small>{note}</small>}</span></label>;
}

/** A select that may be emptied again: a filter, whose empty choice is `emptyLabel`, or a form's optional choice. */
export function SelectField({ label, value, options, onChange, disabled = false, emptyLabel = "All", prompt, name, hint, title }: {
  label: string; value: string; options: readonly FieldOption[]; onChange?: (value: string) => void; disabled?: boolean; emptyLabel?: string; prompt?: string; name?: string;
  hint?: ReactNode; title?: string;
}) {
  const id = useId();
  const empty = value === "";
  return (
    <FieldFrame id={id} label={label} hint={hint} empty={empty} prompt={prompt !== undefined} title={title}>
      <select id={id} name={name} value={value} disabled={disabled} onChange={event => onChange?.(event.target.value)}>
        <option value="">{empty ? prompt ?? "" : emptyLabel}</option>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </FieldFrame>
  );
}

/** A list's own search box. */
export function SearchField({ label, value, onChange, prompt }: { label: string; value: string; onChange: (value: string) => void; prompt?: string }) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} empty={value === ""} prompt search>
      <Search size={14} aria-hidden />
      <input id={id} type="text" inputMode="search" value={value} placeholder={prompt ?? label} autoComplete="off" onChange={event => onChange(event.target.value)} />
    </FieldFrame>
  );
}

/** An option that may carry a color swatch, or null for none. Options with a `group` stand under its name, which the first of them opens. */
export interface SwatchOption extends FieldOption { swatch: string | null; group?: string }

/**
 * The outlined select for a filter whose values color the page, as the schedule's reason codes color its visits: each
 * option shows its color, so the page needs no legend to explain it. A native select cannot draw in its options, so
 * this is a select-only combobox: the field is a button, the options a listbox under it, answering the keys a select
 * does. Focus stays on the button while the list is open.
 */
export function SwatchSelectField({ label, value, options, onChange, emptyLabel = "All" }: {
  label: string; value: string; options: readonly SwatchOption[]; onChange: (value: string) => void; emptyLabel?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const all: readonly SwatchOption[] = [{ value: "", label: emptyLabel, swatch: null }, ...options];
  const selectedIndex = all.findIndex(option => option.value === value);
  // A chosen value no longer offered (another day has none of it) shows nothing, as a native select would.
  const selected = all[selectedIndex] ?? null;
  const filled = value !== "";

  const show = (index: number) => { setActive(Math.min(Math.max(index, 0), all.length - 1)); setOpen(true); };
  const choose = (index: number) => {
    const option = all[index];
    if (option === undefined) throw new Error(`No option ${index} in ${label}`);
    onChange(option.value);
    setOpen(false);
  };

  // A press anywhere else closes the list without choosing, as a native select does.
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  // Keeps the active option in sight when the keys move it past the list's edge.
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) { event.preventDefault(); show(Math.max(selectedIndex, 0)); }
      return;
    }
    const moves: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: all.length - 1 };
    const move = moves[event.key];
    if (move !== undefined) { event.preventDefault(); show(move); return; }
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(active); return; }
    if (event.key === "Escape") { event.preventDefault(); setOpen(false); return; }
    if (event.key === "Tab") setOpen(false);
  };

  return (
    <FieldFrame id={id} label={label} empty={!filled} frame={root}>
      <button type="button" id={id} className={styles.swatchButton} role="combobox" aria-haspopup="listbox" aria-expanded={open}
        aria-controls={listId} aria-activedescendant={open ? optionId(active) : undefined}
        onClick={() => { if (open) setOpen(false); else show(Math.max(selectedIndex, 0)); }} onKeyDown={onKeyDown}>
        {filled && selected !== null && <>
          {selected.swatch !== null && <span className={styles.swatch} style={{ background: selected.swatch }} aria-hidden />}
          <span className={styles.swatchValue}>{selected.label}</span>
        </>}
      </button>
      <ul ref={list} id={listId} role="listbox" aria-labelledby={`${id}-label`} className={styles.swatchList} hidden={!open}>
        {all.map((option, index) => (
          <Fragment key={option.value}>
          {option.group !== undefined && option.group !== all[index - 1]?.group && <li className={styles.swatchGroup} role="presentation">{option.group}</li>}
          <li id={optionId(index)} role="option" aria-selected={index === selectedIndex} data-active={index === active ? "true" : undefined}
            onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(index)} onClick={() => choose(index)}>
            <span className={option.swatch === null ? styles.swatchNone : styles.swatch} style={option.swatch === null ? undefined : { background: option.swatch }} aria-hidden />
            {option.label}
          </li></Fragment>
        ))}
      </ul>
    </FieldFrame>
  );
}
