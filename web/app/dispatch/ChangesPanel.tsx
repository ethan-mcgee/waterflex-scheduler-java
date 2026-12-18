"use client";

import { useState, type CSSProperties } from "react";
import { ArrowRight, ChevronDown, ChevronUp } from "lucide-react";
import styles from "@/app/dispatch/dispatch.module.css";
import type { ApiProposal } from "@/app/dispatch/ApiProposalReview";
import type { BoardAppointment, BoardTechnician } from "@/app/dispatch/types";
import { clock } from "@/app/dispatch/format";
import { changedParts, changesByLabel, changesByTechnician, type ChangeLabel, type RouteChange } from "@/lib/planDiff";
import { initials } from "@/lib/workOrdersDayCore";
import AvatarPhoto from "@/app/components/AvatarPhoto";

type Change = ApiProposal["changes"][number];
type Group = { technicianId: string; entries: Array<RouteChange<Change>> };

const UNKNOWN_COLOR = "#69766f";
const LABEL_KEY: Readonly<Record<ChangeLabel, string>> = { "Moved in": "in", "Moved out": "out", "New stop order": "order", "New time": "time" };

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** A technician as a small solid circle in their color, as the map draws their home. */
function TechnicianDot({ name, color }: { name: string; color: string }) {
  return <span className={styles.changeDot} style={{ background: color }} title={name} aria-hidden>{initials(name)}</span>;
}

/**
 * One visit as its place before and after: the technician, stop and start it had, then the ones it gets, with only the
 * parts that change in dark. The customer is its name for screen readers and its tooltip.
 */
function VisitChange({ entry, label, customer, nameOf, colorOf, timezone, selected, onSelect }: {
  entry: RouteChange<Change>; label: ChangeLabel; customer: string; nameOf: (id: string) => string; colorOf: (id: string) => string; timezone: string;
  selected: boolean; onSelect: () => void;
}) {
  const { change } = entry;
  const parts = changedParts(change);
  const was = `stop ${change.fromSequence + 1} at ${clock(change.fromStart, timezone)}`;
  const now = `stop ${change.toSequence + 1} at ${clock(change.toStart, timezone)}`;
  const how = label === "Moved in" ? `moved in from ${nameOf(change.fromTechnicianId)}`
    : label === "Moved out" ? `moved out to ${nameOf(change.toTechnicianId)}` : label.toLowerCase();
  return <button type="button" className={styles.changeVisit} aria-current={selected ? "true" : undefined} onClick={onSelect}
    aria-label={`${customer}, ${how}: ${was}, now ${now}`} title={customer}>
    <TechnicianDot name={nameOf(change.fromTechnicianId)} color={colorOf(change.fromTechnicianId)} />
    <span>Stop {change.fromSequence + 1} · {clock(change.fromStart, timezone)}</span>
    <ArrowRight size={12} aria-hidden />
    {parts.technician && <TechnicianDot name={nameOf(change.toTechnicianId)} color={colorOf(change.toTechnicianId)} />}
    <span data-changed={parts.stop}>Stop {change.toSequence + 1}</span>
    <span aria-hidden>·</span>
    <span data-changed={parts.time}>{clock(change.toStart, timezone)}</span>
  </button>;
}

/**
 * One technician's changes: a band in their color with their avatar (which brings their route forward on the map), name
 * and change count, folding the list away; then the visits, headed by how the route sees them.
 */
function RouteChanges({ group, technician, nameOf, colorOf, byId, timezone, open, onToggle, focused, onFocus, selectedId, onSelectVisit }: {
  group: Group; technician: BoardTechnician | undefined; nameOf: (id: string) => string; colorOf: (id: string) => string;
  byId: ReadonlyMap<string, BoardAppointment>; timezone: string; open: boolean; onToggle: () => void; focused: boolean; onFocus: () => void;
  selectedId: string | null; onSelectVisit: (appointmentId: string) => void;
}) {
  const name = nameOf(group.technicianId);
  const tint: CSSProperties & Record<"--tech", string> = { "--tech": colorOf(group.technicianId) };
  return <section className={styles.changeRoute} style={tint} aria-label={`${name}'s changes`}>
    <div className={styles.changeRouteHead} data-open={open ? "" : undefined}>
      <button type="button" className={styles.changeFocus} aria-pressed={focused} onClick={onFocus}
        aria-label={`Highlight ${name}'s route`} title={focused ? "Show every route" : `Highlight ${name}'s route on the map`}>
        <AvatarPhoto src={technician?.photoUrl ?? null} fallback={initials(name)} /></button>
      <button type="button" className={styles.changeToggle} onClick={onToggle} aria-expanded={open} title={open ? "Collapse" : "Expand"}>
        <strong>{name}</strong><small>{plural(group.entries.length, "change")}</small>
        {open ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
      </button>
    </div>
    {open && changesByLabel(group.entries).map(({ label, entries }) => <div key={label} className={styles.changeLabelGroup} data-label={LABEL_KEY[label]}>
      <h4>{label}</h4>
      <ol className={styles.changeVisits}>
        {entries.map(entry => <li key={`${entry.change.appointmentId}:${entry.direction}`}>
          <VisitChange entry={entry} label={label} customer={byId.get(entry.change.appointmentId)?.customerName ?? entry.change.appointmentId}
            nameOf={nameOf} colorOf={colorOf} timezone={timezone} selected={selectedId === entry.change.appointmentId}
            onSelect={() => onSelectVisit(entry.change.appointmentId)} />
        </li>)}
      </ol>
    </div>)}
  </section>;
}

/**
 * The optimized plan's changes in the side panel: one card per technician whose route changes, showing where each visit
 * moves. A technician's avatar brings their route forward on the map; a visit shows its place in the plan.
 */
export default function ChangesPanel({ proposal, appointments, technicians, timezone, focusTechnicianId, onFocus, selectedId, onSelectVisit }: {
  proposal: ApiProposal;
  appointments: BoardAppointment[];
  technicians: BoardTechnician[];
  timezone: string;
  focusTechnicianId: string | null;
  onFocus: (technicianId: string | null) => void;
  selectedId: string | null;
  onSelectVisit: (appointmentId: string) => void;
}) {
  const byId = new Map(appointments.map(item => [item.id, item]));
  const techById = new Map(technicians.map(item => [item.id, item]));
  const nameOf = (id: string) => techById.get(id)?.name ?? id;
  const colorOf = (id: string) => techById.get(id)?.color ?? UNKNOWN_COLOR;
  const groups = changesByTechnician(proposal.changes, technicians.map(tech => tech.id));
  // Every route starts open: the panel is there to review what the plan moves, and each route's list is short.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const days = proposal.routes.length + proposal.skippedTechnicianDays.length;
  const toggleFocus = (technicianId: string) => onFocus(focusTechnicianId === technicianId ? null : technicianId);
  const [action, refused] = proposal.overnightRunId === null ? ["Committing", "the commit is refused and you can re-run"] : ["Approving", "approving is refused"];

  return <aside className={styles.changesPanel} aria-labelledby="changes-heading">
    <h3 id="changes-heading">What Changed</h3>
    {groups.map(group => <RouteChanges key={group.technicianId} group={group} technician={techById.get(group.technicianId)} nameOf={nameOf} colorOf={colorOf} byId={byId}
      timezone={timezone} open={!closed.has(group.technicianId)}
      onToggle={() => setClosed(current => { const next = new Set(current); if (!next.delete(group.technicianId)) next.add(group.technicianId); return next; })}
      focused={focusTechnicianId === group.technicianId} onFocus={() => toggleFocus(group.technicianId)} selectedId={selectedId} onSelectVisit={onSelectVisit} />)}
    <p className={styles.caption}>{action} saves new versions of {plural(days, "technician day")}. If someone edits one of them first, {refused}.</p>
  </aside>;
}
