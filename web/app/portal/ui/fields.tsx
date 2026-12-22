"use client";

import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import styles from "./ui.module.css";

export interface FieldOption { value: string; label: string }

/** An outlined select whose label sits inside while empty and floats onto the border once a value is chosen. */
export function SelectField({ label, value, options, onChange, disabled = false, hint, emptyLabel = "All", name }: {
  label: string; value: string; options: readonly FieldOption[]; onChange?: (value: string) => void; disabled?: boolean; hint?: string;
  emptyLabel?: string; name?: string;
}) {
  const id = useId();
  const filled = value !== "";
  return (
    <div className={`${styles.field} ${filled ? styles.filled : ""} ${disabled ? styles.disabled : ""}`} title={hint}>
      <label htmlFor={id}>{label}</label>
      <select id={id} name={name} value={value} disabled={disabled} onChange={event => onChange?.(event.target.value)} title={hint}>
        <option value="">{filled ? emptyLabel : ""}</option>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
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
    <div ref={root} className={`${styles.field} ${filled ? styles.filled : ""}`}>
      <label htmlFor={id} id={`${id}-label`}>{label}</label>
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
    </div>
  );
}

/** An outlined text input with the same floating label. */
export function TextField({ label, value, onChange, disabled = false, placeholder, name }: {
  label: string; value: string; onChange?: (value: string) => void; disabled?: boolean; placeholder?: string; name?: string;
}) {
  const id = useId();
  return (
    <div className={`${styles.field} ${value !== "" ? styles.filled : ""} ${disabled ? styles.disabled : ""}`}>
      <label htmlFor={id}>{label}</label>
      <input id={id} name={name} value={value} disabled={disabled} placeholder={placeholder} onChange={event => onChange?.(event.target.value)} />
    </div>
  );
}
