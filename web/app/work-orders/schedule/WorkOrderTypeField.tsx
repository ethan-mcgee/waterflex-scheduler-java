"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { MAX_WORK_ORDER_TYPE } from "@/lib/workOrderTypesCore";
import { FieldFrame } from "@/app/portal/ui/fields";
import styles from "./workOrderForm.module.css";

/**
 * What kind of work order it is: one of the types in use, chosen from the list under the field, or another one typed.
 * Opened, the list has every type, so one is changed for another with a click; typing narrows it. Arrow keys move
 * through it, Enter or a click chooses, and Escape closes it.
 */
export default function WorkOrderTypeField({ types, value, disabled, onChange }: { types: readonly string[]; value: string; disabled: boolean; onChange: (type: string) => void }) {
  const id = useId(), listId = `${id}-list`;
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  /** The type the arrow keys are on; none until they are used, so Enter never replaces what was typed. */
  const [active, setActive] = useState<string | null>(null);
  const words = value.trim().toLowerCase();
  const found = typing ? types.filter(type => type.toLowerCase().includes(words)) : types;
  const shown = open && found.length > 0;
  const show = () => { setOpen(true); setTyping(false); setActive(null); };
  const choose = (type: string) => { onChange(type); setOpen(false); };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!shown) { show(); return; }
      const step = event.key === "ArrowDown" ? 1 : -1, at = active === null ? -1 : found.indexOf(active);
      setActive(found[at === -1 ? step === 1 ? 0 : found.length - 1 : (at + step + found.length) % found.length] ?? null);
    } else if (event.key === "Enter" && shown && active !== null) {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Escape" && shown) {
      // The list closes; the window stays open.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  return <FieldFrame id={id} label="Work Order Type" empty={value === ""} arrow>
    <input id={id} type="text" role="combobox" aria-expanded={shown} aria-controls={listId} aria-autocomplete="list" autoComplete="off" maxLength={MAX_WORK_ORDER_TYPE} disabled={disabled} value={value}
      aria-activedescendant={shown && active !== null ? `${id}-${found.indexOf(active)}` : undefined}
      onFocus={show} onClick={() => { if (!open) show(); }} onBlur={() => setOpen(false)} onKeyDown={onKey}
      onChange={event => { onChange(event.target.value); setOpen(true); setTyping(true); setActive(null); }} />
    {shown && <ul id={listId} className={styles.comboList} role="listbox" aria-label="Work Order Type options">
      {found.map((type, index) => <li key={type} id={`${id}-${index}`} role="option" aria-selected={type === active} className={styles.comboOption} onMouseEnter={() => setActive(type)}
        ref={type === active ? element => element?.scrollIntoView({ block: "nearest" }) : undefined}
        // Chosen on mouse down, before the field's blur closes the list.
        onMouseDown={event => { event.preventDefault(); choose(type); }}>{type}</li>)}
    </ul>}
  </FieldFrame>;
}
