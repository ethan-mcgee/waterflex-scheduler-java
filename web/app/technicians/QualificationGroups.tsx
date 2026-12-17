"use client";

import { groupLabel, groupReasonCodes } from "@/lib/reasonCodeGroups";
import ui from "../components/ui.module.css";

export interface QualificationService { id: string; code: string; name: string }

/**
 * One chip per reason code group (the codes' first character): a technician is qualified for a whole group or none of
 * it. A chip is on when every active code of its group is held; its title lists the codes.
 */
export default function QualificationGroups({ services, held, onToggle, disabled, className }: {
  services: readonly QualificationService[];
  held: ReadonlySet<string>;
  /** The group and its active codes, and whether it becomes held. */
  onToggle: (group: string, serviceIds: string[], qualified: boolean) => void;
  disabled: boolean;
  className: string | undefined;
}) {
  return <div className={className} data-qualification-groups>
    {groupReasonCodes(services).map(group => {
      const on = group.codes.every(service => held.has(service.id));
      return <button key={group.group} type="button" disabled={disabled} aria-pressed={on} data-group={group.group}
        className={`${ui.chip} ${on ? ui.chipOn : ""}`} title={group.codes.map(service => `${service.code} ${service.name}`).join("\n")}
        onClick={() => onToggle(group.group, group.codes.map(service => service.id), !on)}>
        {on && <span aria-hidden="true">&#10003;</span>}{groupLabel(group)}
      </button>;
    })}
  </div>;
}
