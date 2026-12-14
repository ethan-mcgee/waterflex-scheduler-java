"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import styles from "@/app/dispatch/dispatch.module.css";
import type { ApiProposal } from "@/app/dispatch/ApiProposalReview";
import type { BoardAppointment, BoardTechnician } from "@/app/dispatch/types";
import { clock } from "@/app/dispatch/format";
import { changeKind, changesByTechnician, type RouteChange } from "@/lib/planDiff";
import { usePanelFold } from "@/app/work-orders/schedule/usePanelFold";
import { initials } from "@/lib/workOrdersDayCore";
import AvatarPhoto from "@/app/components/AvatarPhoto";

type Change = ApiProposal["changes"][number];
type Group = { technicianId: string; entries: Array<RouteChange<Change>> };

const UNKNOWN_COLOR = "#69766f";

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** What a route's changes amount to, in the order a dispatcher weighs them: visits gained, lost, reordered, retimed. */
function summary(entries: ReadonlyArray<RouteChange<Change>>): string {
  const count = (test: (entry: RouteChange<Change>) => boolean) => entries.filter(test).length;
  const parts = [
    [count(entry => entry.direction === "in" && changeKind(entry.change) === "Reassigned"), "moved in"],
    [count(entry => entry.direction === "out"), "moved out"],
    [count(entry => changeKind(entry.change) === "Resequenced"), "reordered"],
    [count(entry => changeKind(entry.change) === "Retimed"), "retimed"],
  ] as const;
  return parts.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(" · ");
}

/** One technician's route changes: the visits it now has, at their new stop and time, then the ones it gives away. */
function RouteChanges({ group, technician, nameOf, byId, timezone, open, onToggle, focused, onFocus, selectedId, onSelectVisit }: {
  group: Group; technician: BoardTechnician | undefined; nameOf: (id: string) => string; byId: ReadonlyMap<string, BoardAppointment>; timezone: string;
  open: boolean; onToggle: () => void; focused: boolean; onFocus: () => void; selectedId: string | null; onSelectVisit: (appointmentId: string) => void;
}) {
  const name = nameOf(group.technicianId);
  const color = technician?.color ?? UNKNOWN_COLOR;
  return <section className={styles.changeRoute} style={{ borderLeftColor: color }} aria-label={`${name}'s changes`}>
    <div className={styles.changeRouteHead}>
      <button type="button" className={styles.changeFocus} style={{ borderColor: color }} aria-pressed={focused} onClick={onFocus}
        aria-label={`Highlight ${name}'s route`} title={focused ? "Show every route" : `Highlight ${name}'s route on the map`}>
        <AvatarPhoto src={technician?.photoUrl ?? null} fallback={initials(name)} /></button>
      <button type="button" className={styles.changeToggle} onClick={onToggle} aria-expanded={open}>
        <span><strong>{name}</strong><small>{summary(group.entries)}</small></span>
        {open ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
      </button>
    </div>
    {open && <ol className={styles.changeVisits}>
      {group.entries.map(({ change, direction }) => {
        const appointment = byId.get(change.appointmentId);
        const customer = appointment?.customerName ?? change.appointmentId;
        const kind = changeKind(change);
        const moved = kind === "Reassigned";
        const label = direction === "out" ? "Moved out" : moved ? "Moved in" : kind;
        const detail = direction === "out"
          ? `To ${nameOf(change.toTechnicianId)}, ${clock(change.toStart, timezone)} · stop ${change.toSequence + 1}`
          : `Was ${clock(change.fromStart, timezone)} · stop ${change.fromSequence + 1}${moved ? ` with ${nameOf(change.fromTechnicianId)}` : ""}`;
        return <li key={`${change.appointmentId}:${direction}`}>
          <button type="button" className={styles.changeVisit} aria-current={selectedId === change.appointmentId ? "true" : undefined}
            data-direction={direction} onClick={() => onSelectVisit(change.appointmentId)} title="Show this visit's place in the plan">
            {direction === "out"
              ? <span className={styles.changeStopOut} aria-hidden>→</span>
              : <span className={styles.changeStop} style={{ background: color }} aria-hidden>{change.toSequence + 1}</span>}
            <span className={styles.changeBody}>
              <span>{direction === "in" && <mark>{clock(change.toStart, timezone)}</mark>} <strong>{customer}</strong></span>
              {appointment && <small>{appointment.serviceName}</small>}
              <small>{detail}</small>
            </span>
            <span className={`${styles.changeKind} ${direction === "out" ? styles.kindMovedOut : kind === "Reassigned" ? styles.kindReassigned
              : kind === "Resequenced" ? styles.kindResequenced : styles.kindRetimed}`}>{label}</span>
          </button>
        </li>;
      })}
    </ol>}
  </section>;
}

/**
 * The optimized plan's changes beside the map, as the schedule's Routes panel is: one card per technician whose route
 * changes, showing where each visit moves, folding to technician avatars. Open or folded is remembered in the browser.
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
  const [expanded, setExpanded] = usePanelFold("changes", "board", true);
  const byId = new Map(appointments.map(item => [item.id, item]));
  const techById = new Map(technicians.map(item => [item.id, item]));
  const nameOf = (id: string) => techById.get(id)?.name ?? id;
  const groups = changesByTechnician(proposal.changes, technicians.map(tech => tech.id));
  // Every route starts open: the panel is there to review what the plan moves, and each route's list is short.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const days = proposal.routes.length + proposal.skippedTechnicianDays.length;
  const toggleFocus = (technicianId: string) => onFocus(focusTechnicianId === technicianId ? null : technicianId);

  if (!expanded) return <aside className={styles.changesRail} aria-label="Technicians with changes">
    <button type="button" className={styles.railButton} onClick={() => setExpanded(true)} aria-label="Expand changes" title="Show what changes">
      <PanelLeftOpen size={14} aria-hidden /></button>
    {groups.map(group => {
      const name = nameOf(group.technicianId), technician = techById.get(group.technicianId);
      const color = technician?.color ?? UNKNOWN_COLOR, photo = technician?.photoUrl ?? null;
      return <button key={group.technicianId} type="button" className={styles.railAvatar} style={{ background: color, ...(photo === null ? {} : { borderColor: color }) }}
        aria-pressed={focusTechnicianId === group.technicianId} aria-label={`Highlight ${name}'s route, ${plural(group.entries.length, "change")}`}
        title={`Bring ${name}'s route forward`} onClick={() => toggleFocus(group.technicianId)}>
        <AvatarPhoto src={photo} fallback={initials(name)} /><b aria-hidden>{group.entries.length}</b>
      </button>;
    })}
  </aside>;

  return <aside className={styles.changesPanel} aria-labelledby="changes-heading">
    <div className={styles.changesTitle}>
      <h2 id="changes-heading">What changes</h2>
      <button type="button" className={styles.railButton} onClick={() => setExpanded(false)} aria-label="Collapse changes" title="Fold to technicians">
        <PanelLeftClose size={14} aria-hidden /></button>
    </div>
    <p className={styles.caption}>{plural(proposal.changes.length, "visit")} on {plural(groups.length, "route")}. Select a visit to see its place on the map,
      or a technician to highlight their route.</p>
    {groups.map(group => <RouteChanges key={group.technicianId} group={group} technician={techById.get(group.technicianId)} nameOf={nameOf} byId={byId}
      timezone={timezone} open={!closed.has(group.technicianId)}
      onToggle={() => setClosed(current => { const next = new Set(current); if (!next.delete(group.technicianId)) next.add(group.technicianId); return next; })}
      focused={focusTechnicianId === group.technicianId} onFocus={() => toggleFocus(group.technicianId)} selectedId={selectedId} onSelectVisit={onSelectVisit} />)}
    <p className={styles.caption}>Committing saves new versions of {plural(days, "technician day")}. If someone edits one of them first, the commit is refused and you can re-run.</p>
  </aside>;
}
