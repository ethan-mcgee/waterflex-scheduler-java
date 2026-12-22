"use client";

import { useId } from "react";
import { CATEGORY_COLORS, COLOR_LABELS, nextColor, serviceColor, type CategoryColor } from "@/lib/categoryColors";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { MAX_CATEGORY_NAME, type CategoryRef } from "@/lib/reasonCodeCategories";
import { InputField } from "@/app/portal/ui/fields";
import { Modal, ModalForm } from "@/app/customers/Modal";
import { ChangedElsewhere } from "@/app/portal/ui";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import type { StrandedVisit } from "./send";
import styles from "./reasonCodes.module.css";

export interface CategoryDraft { name: string; color: CategoryColor }
const draftOf = ({ name, color }: CategoryRef): CategoryDraft => ({ name, color });

/** Adds a category, or renames and recolors one. It follows the category as it changes elsewhere, and never saves over a newer change. */
export function CategoryDialog({ category, categories, busy, error, onSave, onClose }: {
  /** The category to edit; null to add one. */
  category: CategoryRef | null; categories: readonly CategoryRef[]; busy: boolean; error: string | null;
  onSave: (draft: CategoryDraft, was: CategoryDraft) => void; onClose: () => void;
}) {
  const id = useId();
  const latest = category === null ? null : draftOf(category);
  const { draft, setDraft, changedElsewhere, loadLatest } = useSyncedDraft(latest, latest ?? { name: "", color: nextColor(categories.map(item => item.color)) });
  const sharing = categories.filter(item => item.color === draft.color && item.id !== category?.id).map(item => item.name);
  return <Modal title={category === null ? "Add Category" : "Edit Category"} note="A category gives its reason codes their color on every page. Technicians are qualified for a whole category." onClose={onClose} layout="work" size="small">
    <ModalForm onSubmit={() => onSave({ ...draft, name: draft.name.trim() }, latest ?? draft)} onCancel={onClose} busy={busy} error={error} action={category === null ? "Add Category" : "Save"}
      ready={draft.name.trim() !== "" && !changedElsewhere}>
      {changedElsewhere && <ChangedElsewhere message="This category was changed elsewhere." onLoad={loadLatest} />}
      <InputField label="Name" value={draft.name} maxLength={MAX_CATEGORY_NAME} required onChange={name => setDraft(current => ({ ...current, name }))} />
      <fieldset className={styles.colors} aria-describedby={`${id}-shared`}><legend>Color</legend>
        {CATEGORY_COLORS.map(color => <label key={color} title={COLOR_LABELS[color]}>
          <input type="radio" name={`${id}-color`} value={color} checked={draft.color === color} onChange={() => setDraft(current => ({ ...current, color }))} />
          <span style={{ background: serviceColor({ color }).color }} aria-hidden /><span className="sr-only">{COLOR_LABELS[color]}</span></label>)}
      </fieldset>
      <p id={`${id}-shared`} className={styles.shared} role="status">{sharing.length === 0 ? `${COLOR_LABELS[draft.color]}. No other category has this color.` : `${COLOR_LABELS[draft.color]}. ${sharing.join(" and ")} ${sharing.length === 1 ? "has" : "have"} this color too.`}</p>
    </ModalForm>
  </Modal>;
}

/** The booked visits a move would leave without a qualified technician, and the choice to qualify those technicians or not move. */
export function StrandedVisits({ visits, category, busy, error, onQualify, onClose }: {
  visits: readonly StrandedVisit[]; category: string; busy: boolean; error: string | null; onQualify: (technicianIds: string[]) => void; onClose: () => void;
}) {
  const technicians = [...new Map(visits.map(visit => [visit.technicianId, visit.technicianName])).entries()], [first] = technicians;
  const who = technicians.length === 1 && first !== undefined ? first[1] : `${technicians.length} technicians`;
  return <Modal title="Booked Visits Need a Qualified Technician" onClose={onClose} layout="work"
    note={`${visits.length === 1 ? "A booked visit has" : `${visits.length} booked visits have`} a technician who is not qualified for ${category}. Qualify ${technicians.length === 1 ? "that technician" : "those technicians"} for all of ${category}, or leave the codes where they are.`}>
    <ModalForm onSubmit={() => onQualify(technicians.map(([id]) => id))} onCancel={onClose} busy={busy} error={error} action={technicians.length === 1 ? "Qualify and Move" : "Qualify All and Move"} summary={`Qualifies ${who} for ${category}.`}>
      <div className={styles.visits}><table>
        <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Reason Code</th><th>Technician</th></tr></thead>
        <tbody>{visits.map(visit => <tr key={visit.orderNumber}><td>{visit.orderNumber}</td><td>{shortDate(visit.date)}</td><td>{visit.customer}</td><td>{visit.code} {visit.codeName}</td><td>{visit.technicianName}</td></tr>)}</tbody>
      </table></div>
    </ModalForm>
  </Modal>;
}
