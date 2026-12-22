"use client";

import { useState } from "react";
import ui from "../components/ui.module.css";
import ColorPicker from "./ColorPicker";
import StandardAvailabilityGrid, { defaultStandardWeek, type StandardDay } from "./StandardAvailabilityGrid";
import { TECHNICIAN_COLOR_PALETTE } from "@/lib/technicianColor";
import styles from "./technicians.module.css";
import QualificationGroups, { type QualificationService } from "./QualificationGroups";
import { errorMessage, readResponse } from "@/lib/contracts";
import { z } from "zod";
import HomeAddressFields from "./HomeAddressFields";
import { inputStyle } from "./inputStyle";
import { useHomeAddressLookup } from "./useHomeAddressLookup";

export default function AddTechnicianForm({ services, metros, dealerships, depots, onClose, onCreated }: {
  services: QualificationService[];
  metros: Array<{ id: string; name: string }>;
  dealerships: Array<{ id: string; name: string }>;
  depots: Array<{ id: string; name: string; dealershipId: string; metroId: string }>;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [bio, setBio] = useState("");
  const [color, setColor] = useState(TECHNICIAN_COLOR_PALETTE[0] ?? "#2563eb");
  const [days, setDays] = useState<StandardDay[]>(() => defaultStandardWeek(8 * 60, 17 * 60));
  const [quals, setQuals] = useState<string[]>([]);
  const [metroId, setMetroId] = useState(metros[0]?.id ?? "");
  const [dealershipId, setDealershipId] = useState(depots.find(item => item.metroId === metros[0]?.id)?.dealershipId ?? "");
  const [depotId, setDepotId] = useState(depots.find(item => item.metroId === metros[0]?.id)?.id ?? "");
  const home = useHomeAddressLookup();
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");

  const invalid = !name.trim() || !email.trim() || !phone.trim() || !metroId || !dealershipId || !depotId || !home.pinReady || !quals.length ||
    !days.some(day => day.available) || days.some(day => day.available && day.startMin >= day.endMin);

  function toggleDay(dayOfWeek: number) {
    setDays((current) => current.map((day) => (day.dayOfWeek === dayOfWeek ? { ...day, available: !day.available } : day)));
  }
  // A technician is qualified for whole categories, so a chip adds or removes every code of its category.
  function toggleGroup(serviceIds: readonly string[], qualified: boolean) {
    setQuals((current) => qualified ? [...new Set([...current, ...serviceIds])] : current.filter((item) => !serviceIds.includes(item)));
  }
  async function createTechnician() {
    if (invalid || !home.payload) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/technicians", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), email: email.trim(), phone: phone.trim(), bio: bio.trim() || null,
          color, depotId, ...home.payload,
          days: days.map(day => ({ dayOfWeek: day.dayOfWeek, available: day.available,
            shiftStartMin: day.available ? day.startMin : null, shiftEndMin: day.available ? day.endMin : null })), qualifications: quals }) });
      await readResponse(response, z.object({ success: z.literal(true), id: z.string() }));
      onCreated();
    } catch (error) { setMessage(errorMessage(error)); } finally { setBusy(false); }
  }

  return (
    <div className={styles.modalBackdrop} role="presentation" onMouseDown={onClose}>
      <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="add-technician-title" onMouseDown={(event) => event.stopPropagation()}>
        <h2 id="add-technician-title" className={styles.modalTitle}>Add Technician</h2>
        <p className={styles.modalSubtitle}>Set up their profile and standard weekly schedule once. Exceptions can be layered on for specific dates later.</p>
          <>
            <div className={styles.fieldGrid}><div><label className={ui.sectionLabel} htmlFor="new-metro">Metro</label>
              <select id="new-metro" value={metroId} onChange={event => { const next = event.target.value; const first = depots.find(item => item.metroId === next); setMetroId(next); setDealershipId(first?.dealershipId ?? ""); setDepotId(first?.id ?? ""); }} style={inputStyle}>{metros.map(metro => <option key={metro.id} value={metro.id}>{metro.name}</option>)}</select></div>
              <div><label className={ui.sectionLabel} htmlFor="new-dealership">Dealership</label><select id="new-dealership" value={dealershipId} onChange={event => { const next = event.target.value; setDealershipId(next); setDepotId(depots.find(item => item.metroId === metroId && item.dealershipId === next)?.id ?? ""); }} style={inputStyle}>
                <option value="">Choose a Dealership</option>{dealerships.filter(item => depots.some(depot => depot.dealershipId === item.id && depot.metroId === metroId)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></div>
              <div><label className={ui.sectionLabel} htmlFor="new-depot">Depot</label><select id="new-depot" value={depotId} onChange={event => setDepotId(event.target.value)} style={inputStyle}>
                <option value="">Choose a Depot</option>{depots.filter(item => item.metroId === metroId && item.dealershipId === dealershipId).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></div></div>
            <HomeAddressFields state={home} idPrefix="new" />
            <div className={styles.fieldGrid}>
              <div>
                <label className={ui.sectionLabel} htmlFor="new-name">Name <span className={styles.required}>*</span></label>
                <input id="new-name" value={name} placeholder="Full name" onChange={(event) => setName(event.target.value)} style={inputStyle} />
              </div>
              <div>
                <label className={ui.sectionLabel} htmlFor="new-email">Email <span className={styles.required}>*</span></label>
                <input id="new-email" value={email} placeholder="Required" onChange={(event) => setEmail(event.target.value)} style={inputStyle} />
              </div>
            </div>
            <div style={{ marginBottom: "var(--space-6)" }}>
              <label className={ui.sectionLabel} htmlFor="new-phone">Phone <span className={styles.required}>*</span></label>
              <input id="new-phone" value={phone} placeholder="Required" onChange={(event) => setPhone(event.target.value)} style={inputStyle} />
            </div>
            <div style={{ marginBottom: "var(--space-7)" }}>
              <label className={ui.sectionLabel} htmlFor="new-bio">Short Bio <span className={styles.optional}>(optional)</span></label>
              <textarea id="new-bio" value={bio} rows={5} placeholder="Optional" onChange={(event) => setBio(event.target.value)} style={{ ...inputStyle, width: "100%", resize: "vertical" }} />
            </div>

            <label className={ui.sectionLabel}>Color</label>
            <ColorPicker value={color} onChange={setColor} />

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "var(--space-3)" }}>
              <label className={ui.sectionLabel} style={{ margin: 0 }}>Standard Availability</label>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--quiet)" }}>Defaults to Mon-Fri, 8a-5p. Click to toggle.</span>
            </div>
            <StandardAvailabilityGrid days={days} onToggle={toggleDay} onHours={(dayOfWeek, field, value) => setDays(current => current.map(day => day.dayOfWeek === dayOfWeek ? { ...day, [field]: value } : day))} />

            <label className={ui.sectionLabel} title="A work order's first reason code decides which technicians are qualified for it.">Reason Code Qualifications</label>
            <div style={{ marginBottom: "var(--space-7)" }}>
              <QualificationGroups className={styles.chipRow} services={services} held={new Set(quals)} disabled={false}
                onToggle={(unit, qualified) => toggleGroup(unit.codes.map(code => code.id), qualified)} />
            </div>

            {message && <p role="alert" className={styles.errorText}>{message}</p>}
            {invalid && <p className={styles.errorText}>Complete the profile, confirm a pin, choose a qualification, and set valid hours for at least one day.</p>}
            <div className={styles.modalActions}>
              <button type="button" className={ui.button} onClick={onClose}>Cancel</button>
              <button type="button" className={`${ui.button} ${ui.buttonBrand}`} disabled={invalid || busy} onClick={createTechnician}>
                Create Technician
              </button>
            </div>
          </>
      </div>
    </div>
  );
}
