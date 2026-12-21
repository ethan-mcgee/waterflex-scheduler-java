"use client";

import { errorMessage, readResponse, success } from "@/lib/contracts";
import { earliestMoveDate, parseUsDate } from "@/lib/date";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import Avatar from "../components/Avatar";
import ui from "../components/ui.module.css";
import { PageHeader } from "@/app/portal/ui";
import AddTechnicianForm from "./AddTechnicianForm";
import DateField, { dateFieldError } from "./DateField";
import { formatInterval, fromMinutes, toMinutes } from "./format";
import StandardAvailabilityGrid, { type StandardDay } from "./StandardAvailabilityGrid";
import TechnicianProfileModal, { type ProfileDraft, type ProfileSave } from "./TechnicianProfileModal";
import styles from "./technicians.module.css";
import QualificationGroups, { type QualificationService } from "./QualificationGroups";
import { groupReasonCodes } from "@/lib/reasonCodeGroups";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { ChangedElsewhere } from "@/app/portal/ui";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";

interface Override { date: string; available: boolean; shiftStartMin: number | null; shiftEndMin: number | null }
interface Tech { id: string; name: string; active: boolean; email: string | null; phone: string | null; bio: string | null; color: string;
  /** The photo's versioned address; null when the technician has none, and their initials show. */
  photoUrl: string | null;
  homeAddress: { line1: string; city: string; state: string; postalCode: string } | null;
  depotAssignments: Array<{ effectiveDate: string; depotId: string; dealershipId: string; metroId: string }>;
  availabilityVersions: Array<{ effectiveDate: string; days: StandardDay[] }>;
  shiftStartMin: number | null; shiftEndMin: number | null; qualifications: string[]; overrides: Override[]; overridesTruncated: boolean }

export default function TechnicianRoster({ technicians, services, metros, dealerships, depots, today, timeZone }: {
  technicians: Tech[]; services: QualificationService[]; metros: Array<{ id: string; name: string }>;
  dealerships: Array<{ id: string; name: string }>; depots: Array<{ id: string; name: string; dealershipId: string; metroId: string }>; today: string;
  /** The client's time zone, whose 6 a.m. cutoff decides the earliest move date. */
  timeZone: string;
}) {
  const router = useRouter();
  const [techId, setTechId] = useState(technicians[0]?.id ?? ""), [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false), [editingDate, setEditingDate] = useState<string | null>(null);
  const [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState("");
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [moveDate, setMoveDate] = useState("");
  const [moveDepotId, setMoveDepotId] = useState("");
  // A technician removed elsewhere leaves the roster; the page shows the first one instead, and their profile closes.
  const selected = technicians.find(item => item.id === techId);
  const tech = selected ?? technicians[0];
  if (selected === undefined && tech !== undefined && techId !== tech.id) { setTechId(tech.id); setShowForm(false); setEditingDate(null); setShowProfileModal(false); }
  useLiveHold(busy);
  const moveIso = parseUsDate(moveDate);
  const moveMin = earliestMoveDate(timeZone);
  const currentAssignment = tech?.depotAssignments.filter(item => item.effectiveDate <= today).at(-1);
  const moveDateAssignment = tech?.depotAssignments.filter(item => item.effectiveDate <= (moveIso ?? today)).at(-1);
  const serviceGroups = useMemo(() => groupReasonCodes(services), [services]);
  const filtered = useMemo(() => technicians.filter(item => item.name.toLowerCase().includes(search.toLowerCase())), [technicians, search]);

  function resetDraft(open = false) {
    setEditingDate(null); setShowForm(open); setMessage("");
  }
  function selectTechnician(next: Tech) { if (!busy) { setTechId(next.id); resetDraft(); setMoveDate(""); setMoveDepotId(""); } }
  async function moveDepot(event: React.FormEvent) {
    event.preventDefault();
    if (!tech || !moveIso || dateFieldError(moveDate, moveMin) || !moveDepotId || !depots.some(item => item.id === moveDepotId && item.dealershipId === moveDateAssignment?.dealershipId)) {
      setModalError("Choose a valid date and a depot in this technician's dealership."); return;
    }
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/technicians/${tech.id}/depot-assignments`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ depotId: moveDepotId, effectiveDate: moveIso }) });
      await readResponse(response, success); setModalError(""); setMessage("Depot assignment scheduled."); setMoveDate(""); setMoveDepotId(""); router.refresh();
    } catch (error) { setModalError(errorMessage(error)); } finally { setBusy(false); }
  }
  async function saveShift({ date, available, start, end }: ExceptionDraft) {
    if (!tech || !date) { setMessage("Choose a date before saving."); return; }
    const startMin = available ? toMinutes(start) : null, endMin = available ? toMinutes(end) : null;
    if (available && (startMin == null || endMin == null || startMin >= endMin)) { setMessage("Enter a start time that is before the end time."); return; }
    const technicianId = tech.id; setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/dispatch/availability", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ technicianId, date, available, shiftStartMin: startMin, shiftEndMin: endMin }) });
      await readResponse(response, success); setMessage("Exception saved."); setShowForm(false); setEditingDate(null); router.refresh();
    } catch (error) { setMessage(errorMessage(error)); } finally { setBusy(false); }
  }
  async function deleteOverride(item: Override) {
    if (!tech || !window.confirm(`Delete ${tech.name}'s schedule exception for ${item.date}? Their default shift hours will be restored.`)) return;
    const technicianId = tech.id; setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/dispatch/availability", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ technicianId, date: item.date }) });
      await readResponse(response, success); setMessage("Exception removed. Default shift hours restored."); router.refresh();
    } catch (error) { setMessage(errorMessage(error)); } finally { setBusy(false); }
  }
  async function toggleQualification(group: string, qualified: boolean) {
    if (!tech) return;
    const technicianId = tech.id; setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/dispatch/qualification", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ technicianId, group, qualified }) });
      await readResponse(response, success); setMessage("Qualification updated."); router.refresh();
    } catch (error) { setMessage(errorMessage(error)); } finally { setBusy(false); }
  }

  function versionFor(item: Tech, dateKey: string) {
    const version = item.availabilityVersions.filter(version => version.effectiveDate <= dateKey).at(-1);
    if (!version) throw new Error(`Technician availability is missing for ${dateKey}`);
    return version;
  }
  function profileFor(item: Tech): ProfileDraft {
    return { name: item.name, email: item.email ?? "", phone: item.phone ?? "", bio: item.bio ?? "", color: item.color };
  }
  async function saveProfile(item: Tech, draft: ProfileSave) {
    setBusy(true); setMessage(""); setModalError("");
    try {
      const response = await fetch(`/api/technicians/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: draft.name, color: draft.color, email: draft.email || null, phone: draft.phone || null, bio: draft.bio || null, ...draft.home }) });
      await readResponse(response, success); setShowProfileModal(false); setMessage("Profile saved."); router.refresh();
    } catch (error) { setModalError(errorMessage(error)); } finally { setBusy(false); }
  }
  async function saveAvailability(item: Tech, days: StandardDay[]) {
    setBusy(true); setMessage(""); setModalError("");
    try {
      const response = await fetch(`/api/technicians/${item.id}/standard-availability`, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: days.map(day => ({ dayOfWeek: day.dayOfWeek, available: day.available,
          shiftStartMin: day.available ? day.startMin : null, shiftEndMin: day.available ? day.endMin : null })) }) });
      await readResponse(response, success); setShowProfileModal(false); setMessage("Weekly availability scheduled."); router.refresh();
    } catch (error) { setModalError(errorMessage(error)); } finally { setBusy(false); }
  }

  return <div className={styles.main}>
    <PageHeader crumbs={["Technicians", "Roster"]} title="Technicians" description="Manage technician profiles, standard availability, and qualifications." />
    <div className={styles.layout}><div className={`${ui.card} ${styles.roster}`}>
      <label className={styles.search} htmlFor="technician-search"><input id="technician-search" placeholder="Search technicians" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <button type="button" className={`${ui.button} ${ui.buttonBrand}`} style={{ width: "100%", marginBottom: "var(--space-5)" }} onClick={() => setShowAddForm(true)}>+ Add Technician</button>
      <p className={ui.sectionLabel}>{filtered.length} technician{filtered.length === 1 ? "" : "s"}</p>
      <div className={styles.rosterList}>{filtered.map(item => {
        const override = item.overrides.find(entry => entry.date === today);
        const todayDay = versionFor(item, today).days.find(value => value.dayOfWeek === new Date(`${today}T00:00:00Z`).getUTCDay());
        if (!todayDay) throw new Error(`Technician availability is incomplete for ${today}`);
        const onToday = override ? override.available : todayDay.available;
        return <button key={item.id} type="button" disabled={busy} aria-pressed={item.id === techId} className={`${styles.rosterItem} ${item.id === techId ? styles.rosterItemSelected : ""}`} onClick={() => selectTechnician(item)}>
          <Avatar name={item.name} color={item.color} photoUrl={item.photoUrl} /><span className={styles.rosterName}>{item.name}{!item.active && <span className={styles.inactive}>Inactive</span>}</span><span className={`${styles.availDot} ${onToday ? styles.availOn : styles.availOff}`} aria-label={onToday ? "On shift today" : "Off today"} />
        </button>;
      })}</div></div>
      {tech ? <div className={`${ui.card} ${styles.detail}`}>
        <div className={styles.detailHead}><div className={styles.detailId}><Avatar name={tech.name} color={profileFor(tech).color} photoUrl={tech.photoUrl} size={42} /><div><h2>{tech.name}</h2>{!tech.active && <span className={styles.inactive}>Inactive Technician</span>}</div></div>
          <div className={styles.detailActions}>
            <span className={`${ui.pill} ${ui.pillBrand}`}>{serviceGroups.filter(group => group.codes.every(service => tech.qualifications.includes(service.id))).length} of {serviceGroups.length} reason code groups qualified</span>
            <button className={ui.button} type="button" onClick={() => { setModalError(""); setShowProfileModal(true); }}>Edit Profile</button>
            <button className={`${ui.button} ${ui.buttonBrand}`} type="button" disabled={busy} onClick={() => resetDraft(true)}>+ Add Exception</button>
          </div></div>

        <p className={ui.sectionLabel}>Dealership: {dealerships.find(item => item.id === currentAssignment?.dealershipId)?.name ?? "Missing dealership"}</p>
        <p className={ui.sectionLabel}>Current Depot: {depots.find(item => item.id === currentAssignment?.depotId)?.name ?? "Missing depot assignment"}</p>
        {tech.depotAssignments.filter(item => item.effectiveDate > today).map(item => <p key={item.effectiveDate} className={styles.message}>
          Moves to {depots.find(depot => depot.id === item.depotId)?.name ?? "Unknown depot"} on {item.effectiveDate}.</p>)}
        <p className={ui.sectionLabel}>Profile</p>
        <div style={{ padding: "var(--space-5) var(--space-6)", background: "var(--surface-soft)", border: "1px solid var(--line)", borderRadius: 7, marginBottom: "var(--space-7)" }}>
          <p style={{ margin: "0 0 var(--space-2)", fontSize: "var(--text-sm)", color: "var(--ink-soft)" }}>{profileFor(tech).email || "No email on file"} &middot; {profileFor(tech).phone || "No phone on file"}</p>
          <p style={{ margin: 0, fontSize: "var(--text-sm)", color: profileFor(tech).bio ? "var(--ink)" : "var(--quiet)", fontStyle: profileFor(tech).bio ? "normal" : "italic" }}>{profileFor(tech).bio || "No bio provided yet."}</p>
        </div>

        <p className={ui.sectionLabel} title="A work order's first reason code decides which technicians are qualified for it.">Reason Code Qualifications</p><div data-profile-qualifications><QualificationGroups className={`${styles.chipRow} ${styles.profileQualifications}`} services={services}
          held={new Set(tech.qualifications)} disabled={busy} onToggle={(group, _serviceIds, qualified) => { void toggleQualification(group, qualified); }} /></div>

        <p className={ui.sectionLabel}>Current Weekly Availability</p>
        <StandardAvailabilityGrid days={versionFor(tech, today).days} />
        {tech.availabilityVersions.find(version => version.effectiveDate > today) && <p className={styles.message}>A replacement weekly schedule is pending from {tech.availabilityVersions.find(version => version.effectiveDate > today)?.effectiveDate}. Open Edit Profile to review it.</p>}

        {showForm && <ExceptionForm key={`${tech.id}|${editingDate ?? "new"}`} today={today} busy={busy} editing={editingDate !== null}
          latest={editingDate === null ? exceptionDraftOf(tech, null) : (() => { const item = tech.overrides.find(entry => entry.date === editingDate); return item ? exceptionDraftOf(tech, item) : null; })()}
          onSave={draft => void saveShift(draft)} onCancel={() => { setShowForm(false); setEditingDate(null); }} />}
        {message && <p role="status" className={styles.message}>{message}</p>}<p className={ui.sectionLabel}>Upcoming Schedule Exceptions</p>
        <div className={styles.overrideList}>{tech.overrides.length === 0 && <p className={styles.message}>No upcoming exceptions.</p>}{tech.overrides.map(item => <div key={item.date} className={styles.overrideRow}><span className={styles.overrideDate}>{item.date}</span><span className={`${ui.pill} ${item.available ? ui.pillSuccess : ui.pillDanger}`}>{item.available ? "Available" : "Off"}</span><span className={styles.overrideTime}>{!item.available ? "Full Day" : formatInterval(item.shiftStartMin, item.shiftEndMin) ?? "Invalid shift hours"}</span><button type="button" className={ui.iconButton} aria-label={`Edit ${tech.name}'s exception for ${item.date}`} disabled={busy} onClick={() => { setEditingDate(item.date); setShowForm(true); setMessage(""); }}>&#9998;</button><button type="button" className={ui.iconButton} aria-label={`Delete ${tech.name}'s exception for ${item.date}`} disabled={busy} onClick={() => deleteOverride(item)}>&#10005;</button></div>)}{tech.overridesTruncated && <p role="note" className={styles.message}>Showing the first 100 upcoming exceptions.</p>}</div>

        {showProfileModal && selected !== undefined && <TechnicianProfileModal
          initial={profileFor(tech)}
          technicianId={tech.id}
          photoUrl={tech.photoUrl}
          // A photo saves on its own, as soon as it is set or removed; the page reloads its data so every avatar follows.
          onPhotoChanged={() => router.refresh()}
          homeAddress={tech.homeAddress}
          onClose={() => setShowProfileModal(false)}
          currentDays={versionFor(tech, today).days}
          pending={tech.availabilityVersions.find(version => version.effectiveDate > today) ?? null}
          onSave={(draft) => saveProfile(tech, draft)}
          onSaveAvailability={(days) => saveAvailability(tech, days)}
          busy={busy}
          error={modalError}
          depotMove={<form onSubmit={moveDepot} className={styles.depotMoveForm}>
            <div className={styles.field}><label htmlFor="move-depot">New Depot</label><select id="move-depot" required value={moveDepotId} onChange={event => setMoveDepotId(event.target.value)}>
              <option value="">Choose a Depot</option>{depots.filter(item => item.dealershipId === moveDateAssignment?.dealershipId && item.id !== moveDateAssignment?.depotId).map(item =>
                <option key={item.id} value={item.id}>{item.name} ({metros.find(metro => metro.id === item.metroId)?.name ?? item.metroId})</option>)}</select></div>
            <div className={styles.field}><label htmlFor="move-date">Depot Move Effective</label>
              <DateField id="move-date" value={moveDate} min={moveMin} today={today} onChange={text => { setMoveDate(text); setMoveDepotId(""); }} /></div>
            <button className={`${ui.button} ${ui.buttonBrand}`} type="submit" disabled={busy || !moveIso || Boolean(dateFieldError(moveDate, moveMin)) || !moveDepotId}>Schedule Depot Move</button>
          </form>}
        />}
      </div> : <div className={`${ui.card} ${styles.detail} ${styles.empty}`}>No technicians found</div>}
    </div>
    {showAddForm && <AddTechnicianForm services={services} metros={metros} dealerships={dealerships} depots={depots} onClose={() => setShowAddForm(false)} onCreated={() => { setShowAddForm(false); router.refresh(); }} />}
  </div>;
}

type ExceptionDraft = { date: string; available: boolean; start: string; end: string };

/** An exception as its form shows it: an existing one, or a new one starting from the technician's default hours. */
function exceptionDraftOf(tech: Tech, item: Override | null): ExceptionDraft {
  if (item === null) return { date: "", available: true, start: fromMinutes(tech.shiftStartMin), end: fromMinutes(tech.shiftEndMin) };
  return { date: item.date, available: item.available, start: fromMinutes(item.shiftStartMin ?? tech.shiftStartMin), end: fromMinutes(item.shiftEndMin ?? tech.shiftEndMin) };
}

/**
 * A schedule exception being added or edited. It follows the exception, or for a new one the technician's default
 * hours, as they change elsewhere: untouched, it takes the new values; edited, it keeps them and says what changed.
 */
function ExceptionForm({ latest, editing, today, busy, onSave, onCancel }: {
  latest: ExceptionDraft | null; editing: boolean; today: string; busy: boolean; onSave: (draft: ExceptionDraft) => void; onCancel: () => void;
}) {
  const { draft, setDraft, changedElsewhere, removed, loadLatest } = useSyncedDraft(latest, latest ?? { date: "", available: true, start: "", end: "" });
  const set = (change: Partial<ExceptionDraft>) => setDraft(current => ({ ...current, ...change }));
  return <form onSubmit={event => { event.preventDefault(); onSave(draft); }} className={styles.overrideForm}>
    {removed && <p role="status" className={styles.message}>This exception was removed elsewhere.</p>}
    {changedElsewhere && <ChangedElsewhere message={editing ? "This exception changed elsewhere." : "This technician's hours changed elsewhere."} onLoad={loadLatest} />}
    <div className={styles.field}><label htmlFor="override-date">Date</label><input id="override-date" type="date" required value={draft.date} min={today} disabled={editing}
      onChange={event => set({ date: event.target.value })} /></div>
    <div className={styles.checkboxField}><input id="override-available" type="checkbox" checked={draft.available} onChange={event => set({ available: event.target.checked })} />
      <label htmlFor="override-available">Available</label></div>
    {draft.available && <>
      <div className={styles.field}><label htmlFor="override-start">Start</label><input id="override-start" type="time" required value={draft.start}
        onChange={event => set({ start: event.target.value })} /></div>
      <div className={styles.field}><label htmlFor="override-end">End</label><input id="override-end" type="time" required value={draft.end}
        onChange={event => set({ end: event.target.value })} /></div>
    </>}
    <button className={`${ui.button} ${ui.buttonBrand}`} type="submit" disabled={busy || changedElsewhere || removed}>Save Day</button>
    <button className={ui.button} type="button" disabled={busy} onClick={onCancel}>Cancel</button>
  </form>;
}
