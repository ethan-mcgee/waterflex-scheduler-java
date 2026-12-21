"use client";

import { useState, type ReactNode } from "react";
import { ChangedElsewhere } from "@/app/portal/ui";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import { errorMessage, readResponse, success } from "@/lib/contracts";
import Avatar from "../components/Avatar";
import ui from "../components/ui.module.css";
import { formatPhone, formatStoredPhone, isValidPhone } from "@/lib/phone";
import ColorPicker from "./ColorPicker";
import HomeAddressFields from "./HomeAddressFields";
import PhotoEditor from "./PhotoEditor";
import { inputStyle } from "./inputStyle";
import StandardAvailabilityRows from "./StandardAvailabilityRows";
import type { StandardDay } from "./StandardAvailabilityGrid";
import styles from "./technicians.module.css";
import { useHomeAddressLookup, type HomeAddress, type HomeAddressPayload } from "./useHomeAddressLookup";

export interface ProfileDraft {
  name: string;
  email: string;
  phone: string;
  bio: string;
  color: string;
}

export type ProfileSave = ProfileDraft & { home: HomeAddressPayload | null };

export default function TechnicianProfileModal({ initial, technicianId, photoUrl, onPhotoChanged, homeAddress, currentDays, pending, onClose, onSave, onSaveAvailability, busy, error, depotMove }: {
  initial: ProfileDraft;
  technicianId: string;
  /** The saved photo's address, or null when the technician has none. */
  photoUrl: string | null;
  /** Called once a photo is saved or removed, which happens at once rather than with "Save Changes". */
  onPhotoChanged: () => void;
  homeAddress: HomeAddress | null;
  currentDays: StandardDay[];
  pending: { effectiveDate: string; days: StandardDay[] } | null;
  onClose: () => void;
  onSave: (draft: ProfileSave) => void;
  onSaveAvailability: (days: StandardDay[]) => void;
  busy: boolean;
  error: string;
  depotMove: ReactNode;
}) {
  // The profile and the weekly hours follow the technician as they change elsewhere: untouched, they take the new
  // values; edited, they keep what was typed, the modal says the technician changed, and saving waits for Load Their
  // Changes. `initial` and the days are the page's current data, so they move when the page reloads.
  const savedProfile = { ...initial, phone: formatStoredPhone(initial.phone) };
  const profile = useSyncedDraft(savedProfile, savedProfile);
  const savedDays = pending?.days ?? currentDays;
  const weekly = useSyncedDraft(savedDays, savedDays);
  const { name, email, phone, bio, color } = profile.draft;
  const setField = (field: keyof ProfileDraft) => (value: string) => profile.setDraft(current => ({ ...current, [field]: value }));
  const setName = setField("name"), setEmail = setField("email"), setPhone = setField("phone"), setBio = setField("bio"), setColor = setField("color");
  const days = weekly.draft, setDays = weekly.setDraft;
  const changedElsewhere = profile.changedElsewhere || weekly.changedElsewhere;
  const home = useHomeAddressLookup(homeAddress);
  const [photo, setPhoto] = useState(photoUrl);
  const [editingPhoto, setEditingPhoto] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");

  async function removePhoto() {
    setPhotoBusy(true); setPhotoError("");
    try {
      const response = await fetch(`/api/technicians/${encodeURIComponent(technicianId)}/photo`, { method: "DELETE" });
      if (!response.ok) await readResponse(response, success);
      setPhoto(null); onPhotoChanged();
    } catch (reason) {
      setPhotoError(errorMessage(reason, "The photo could not be removed."));
    } finally { setPhotoBusy(false); }
  }

  const invalid = !name.trim();
  const invalidPhone = phone.trim().length > 0 && !isValidPhone(phone);
  const invalidDays = !days.some(day => day.available) || days.some(day => day.available && day.startMin >= day.endMin);

  function applyMondayHours() {
    const monday = days.find(day => day.dayOfWeek === 1);
    if (!monday?.available) return;
    setDays(current => current.map(day => day.available ? { ...day, startMin: monday.startMin, endMin: monday.endMin } : day));
  }

  return (
    <div className={styles.modalBackdrop} role="presentation" onMouseDown={onClose}>
      <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="profile-modal-title" onMouseDown={(event) => event.stopPropagation()}>
        <h2 id="profile-modal-title" className={styles.modalTitle}>Edit Profile</h2>
        <p className={styles.modalSubtitle}>Update the photo, contact details, home address and the color shown on the dispatch board and schedule.</p>

        {changedElsewhere && <ChangedElsewhere message="This technician's profile changed elsewhere."
          onLoad={() => { profile.loadLatest(); weekly.loadLatest(); }} />}
        <div className={styles.profileHead}>
          <Avatar name={name || initial.name} color={color} photoUrl={photo} size={56} />
          <div style={{ flex: 1 }}>
            <label className={ui.sectionLabel} htmlFor="profile-name">Name <span className={styles.required}>*</span></label>
            <input id="profile-name" value={name} onChange={(event) => setName(event.target.value)} style={inputStyle} />
            <div className={styles.photoButtons}>
              <button type="button" className={ui.button} disabled={photoBusy} onClick={() => { setPhotoError(""); setEditingPhoto(true); }}>{photo === null ? "Add Photo" : "Change Photo"}</button>
              {photo !== null && <button type="button" className={ui.button} disabled={photoBusy} onClick={() => void removePhoto()}>Remove Photo</button>}
            </div>
          </div>
        </div>
        {photoError && <p role="alert" className={styles.errorText}>{photoError}</p>}
        {editingPhoto && <PhotoEditor technicianId={technicianId} name={name.trim() || initial.name} onClose={() => setEditingPhoto(false)}
          onSaved={url => { setPhoto(url); setEditingPhoto(false); onPhotoChanged(); }} />}

        <div className={styles.fieldGrid}>
          <div>
            <label className={ui.sectionLabel} htmlFor="profile-email">Email</label>
            <input id="profile-email" type="email" value={email} placeholder="Not provided" onChange={(event) => setEmail(event.target.value)} style={inputStyle} />
          </div>
          <div>
            <label className={ui.sectionLabel} htmlFor="profile-phone">Phone</label>
            <input id="profile-phone" type="tel" value={phone} placeholder="Not provided" aria-invalid={invalidPhone || undefined}
              onChange={(event) => setPhone(formatPhone(event.target.value))} style={inputStyle} />
            {invalidPhone && <p role="alert" className={styles.errorText} style={{ margin: "var(--space-2) 0 0" }}>Enter a phone number with at least 7 digits.</p>}
          </div>
        </div>

        <p className={ui.sectionLabel}>Home Address</p>
        <HomeAddressFields state={home} idPrefix="profile" hasSavedPin={homeAddress != null} />

        <label className={ui.sectionLabel} htmlFor="profile-bio">Short Bio <span className={styles.optional}>(optional)</span></label>
        <textarea id="profile-bio" value={bio} rows={4} placeholder="Not provided" onChange={(event) => setBio(event.target.value)} style={{ ...inputStyle, width: "100%", resize: "vertical", marginBottom: 18 }} />

        <label className={ui.sectionLabel}>Color</label>
        <ColorPicker value={color} onChange={setColor} />

        <p className={ui.sectionLabel}>Schedule Depot Move</p>
        {depotMove}

        <StandardAvailabilityRows
          days={days}
          onToggle={dayOfWeek => setDays(current => current.map(day => day.dayOfWeek === dayOfWeek ? { ...day, available: !day.available } : day))}
          onHours={(dayOfWeek, field, value) => setDays(current => current.map(day => day.dayOfWeek === dayOfWeek ? { ...day, [field]: value } : day))}
          onApplyMonday={applyMondayHours}
        />
        {pending && <p className={styles.message}>Pending replacement starts {pending.effectiveDate}.</p>}
        <p className={styles.message}>A weekly change starts the calendar day after the current booking horizon ends. Saving again replaces the pending change.</p>
        {error && <p role="alert" className={styles.errorText}>{error}</p>}
        {invalid && <p className={styles.errorText}>Name is required.</p>}
        {invalidDays && <p className={styles.errorText}>Choose at least one day with valid hours.</p>}
        {!home.ready && <p className={styles.errorText}>Locate and confirm the home pin, or restore the saved address, before saving.</p>}
        <div className={styles.modalActions}>
          <button type="button" className={ui.button} onClick={onClose}>Cancel</button>
          <button
            type="button"
            className={`${ui.button} ${ui.buttonBrand}`}
            disabled={invalid || invalidPhone || !home.ready || busy || profile.changedElsewhere}
            onClick={() => { if (!invalid) onSave({ name: name.trim(), email: email.trim(), phone: phone.trim(), bio: bio.trim(), color, home: home.payload }); }}
          >
            Save Changes
          </button>
          <button type="button" className={`${ui.button} ${ui.buttonBrand}`} disabled={invalidDays || busy || weekly.changedElsewhere} onClick={() => onSaveAvailability(days)}>Save Weekly Availability</button>
        </div>
      </div>
    </div>
  );
}
