"use client";

import { serviceColor } from "@/lib/categoryColors";
import { groupByCategory, UNCATEGORIZED, type CategoryRef } from "@/lib/reasonCodeCategories";
import ui from "../components/ui.module.css";
import styles from "./technicians.module.css";

export interface QualificationService { id: string; code: string; name: string; category: CategoryRef | null }
/** What one chip stands for: a whole category, or one code in none. */
export type QualificationUnit = { key: string; label: string; count: string | null; category: CategoryRef | null; codes: QualificationService[]; for: { categoryId: string } | { serviceId: string } };

/** A technician is qualified for a whole category or none of it, and for each uncategorized code on its own. */
export function qualificationUnits(services: readonly QualificationService[]): QualificationUnit[] {
  return groupByCategory(services).flatMap(({ category, codes }): QualificationUnit[] => category === null
    ? codes.map(code => ({ key: code.id, label: code.name, count: null, category, codes: [code], for: { serviceId: code.id } }))
    : [{ key: category.id, label: category.name, count: `${codes.length} ${codes.length === 1 ? "code" : "codes"}`, category, codes, for: { categoryId: category.id } }]);
}

/** One chip per category, and one per uncategorized code. A chip is on when every active code of it is held; its title lists the codes. */
export default function QualificationGroups({ services, held, onToggle, disabled, className }: {
  services: readonly QualificationService[];
  held: ReadonlySet<string>;
  onToggle: (unit: QualificationUnit, qualified: boolean) => void;
  disabled: boolean;
  className: string | undefined;
}) {
  return <div className={className} data-qualification-groups>
    {qualificationUnits(services).map(unit => {
      const on = unit.codes.every(service => held.has(service.id));
      return <button key={unit.key} type="button" disabled={disabled} aria-pressed={on} data-group={unit.label}
        className={`${ui.chip} ${on ? ui.chipOn : ""}`} title={[unit.category === null ? UNCATEGORIZED : unit.label, ...unit.codes.map(service => `${service.code} ${service.name}`)].join("\n")}
        onClick={() => onToggle(unit, !on)}>
        {on && <span aria-hidden="true">&#10003;</span>}<span className={styles.categoryDot} style={{ background: serviceColor(unit.category).color }} aria-hidden />{unit.label}{unit.count !== null && <small>{unit.count}</small>}
      </button>;
    })}
  </div>;
}
