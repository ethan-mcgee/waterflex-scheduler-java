import { useId, type ReactNode } from "react";
import { InfoPopup } from "@/app/portal/ui/InfoPopup";
import { Button } from "@/app/portal/ui";
import { InputField } from "@/app/portal/ui/fields";
import { Switch } from "@/app/portal/ui/Switch";
import { numberLabel, unitOf, wasText, type NumberKey } from "@/lib/optimizerDraftCore";
import type { HorizonMode } from "@/lib/bookingHorizonCore";
import type { HelpText } from "./helpTexts";
import styles from "./optimizer.module.css";

/** A section's name, with the i that explains its settings. */
export function SectionHead({ help }: { help: HelpText }) {
  return <div className={styles.head}><h2>{help.title}</h2><InfoPopup about={help.title} lead={help.lead} items={help.items} /></div>;
}

/** A setting that is on or off, with what that comes to under its name. */
export function OnOff({ label, note, checked, onChange }: { label: string; note: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <div className={styles.onOff}>
      <div><strong>{label}</strong><small id={id}>{note}</small></div>
      <Switch label={label} describedBy={id} checked={checked} onChange={onChange} />
    </div>
  );
}

/** Settings side by side, with the gap under them that a changed one's old value stands in. */
export function FieldRow({ columns, children }: { columns: 1 | 2 | 3; children: ReactNode }) {
  return <div className={styles.fieldRow} data-columns={columns}>{children}</div>;
}

/** Amounts and shares may have decimals; a phone's number pad offers a point only when asked. */
const DECIMALS: readonly NumberKey[] = ["regularHourly", "overtimeHourly", "mileagePerMile", "fairnessBudgetPercent", "travelBufferPercent"];
const AMOUNTS: readonly NumberKey[] = ["regularHourly", "overtimeHourly", "mileagePerMile"];

/** One number of a tab. `saved` is its saved text, shown under it while the field holds something else. */
export function NumberField({ field, mode = "", text, saved, changed, invalid, onChange }: {
  field: NumberKey; mode?: HorizonMode | ""; text: string; saved: string; changed: boolean; invalid: boolean; onChange: (text: string) => void;
}) {
  return <InputField label={numberLabel(field, mode)} value={text} onChange={onChange} inputMode={DECIMALS.includes(field) ? "decimal" : "numeric"} money={AMOUNTS.includes(field)}
    unit={unitOf(field, text) || undefined} changed={changed} was={changed ? wasText(field, saved) : null} invalid={invalid} />;
}

/** One of a few ways a setting can work, as a card to press: its name, what it does, and what that looks like. */
export function ChoiceCard({ name, label, note, was, checked, onChoose, disabled = false, children }: {
  name: string; label: string; note: string; was: string | null; checked: boolean; onChoose: () => void; disabled?: boolean; children?: ReactNode;
}) {
  const id = useId();
  return (
    <label className={styles.choice} data-on={checked || undefined} data-off={disabled || undefined}>
      <span className={styles.choiceHead}>
        <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChoose} aria-labelledby={`${id}-name`} aria-describedby={was === null ? `${id}-note` : `${id}-was ${id}-note`} />
        <strong id={`${id}-name`}>{label}</strong><small id={`${id}-note`}>{note}</small>{was !== null && <em id={`${id}-was`}>{was}</em>}
      </span>
      {children}
    </label>
  );
}

/** A tab whose settings cannot be made yet: what is missing first, and the way there. */
export function Gate({ title, text, action }: { title: string; text: string; action: { label: string; href: string } | { label: string; onPress: () => void } }) {
  return (
    <section className={styles.gate} aria-label={title}>
      <h2>{title}</h2><p>{text}</p>
      {"href" in action ? <Button variant="outlined" href={action.href}>{action.label}</Button> : <Button variant="outlined" onClick={action.onPress}>{action.label}</Button>}
    </section>
  );
}
