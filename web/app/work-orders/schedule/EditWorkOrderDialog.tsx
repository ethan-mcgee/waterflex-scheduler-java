"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type { z } from "zod";
import { errorMessage, readResponse, workOrderContact, workOrderSaved } from "@/lib/contracts";
import { formatStoredPhone } from "@/lib/phone";
import { suggestedMinutes } from "@/lib/reasonCodesCore";
import { useAbortOnUnmount } from "@/app/portal/useAbortOnUnmount";
import AddressPinMap, { type MapFocus, type MapStatus } from "./AddressPinMap";
import type { ReasonCodeOption } from "./ReasonCodePicker";
import { allottedTime, RequestNote, WorkOrderColumn, type WorkOrderDraft } from "./WorkOrderColumns";
import type { ScheduleJob } from "./types";
import styles from "./workOrderForm.module.css";

type Contact = z.infer<typeof workOrderContact>;

/** The work order's draft as it was saved, so the window starts from it and can tell what changed. */
function savedDraft(job: ScheduleJob): WorkOrderDraft {
  const { workOrder } = job;
  return { reasonCodes: workOrder.reasonCodes.map(code => code.code), allotted: workOrder.durationOverridden ? String(workOrder.durationMin) : null,
    workOrderType: workOrder.workOrderType ?? "", purchaseOrder: workOrder.purchaseOrder ?? "", customerRequest: workOrder.customerRequest ?? "",
    callFirst: workOrder.callFirst };
}

/** What decides the times: the codes and the minutes allotted. A change to them asks the booking service again. */
const timingOf = (draft: WorkOrderDraft, minutes: number | null) => JSON.stringify([draft.reasonCodes.filter(code => code !== ""), minutes]);

/**
 * The work order of a waiting job being placed, in the same window a new work order is taken in with, filled in as it
 * was saved. Its codes, time and details can be changed; the customer and the address are shown as they are, since a
 * saved job keeps them. The message to the technician, which the window no longer asks for, is kept as it was.
 */
export default function EditWorkOrderDialog({ job, services, onClose, onSaved }: {
  job: ScheduleJob;
  services: ReasonCodeOption[];
  onClose: () => void;
  /** Saved; `timingChanged` says the codes or time changed, so the times held for the job no longer fit it. */
  onSaved: (timingChanged: boolean) => void;
}) {
  const fieldId = useId();
  const request = useRef<AbortController | null>(null);
  useAbortOnUnmount(useCallback(() => request.current?.abort(), []));
  const original = useMemo(() => savedDraft(job), [job]);
  const [draft, setDraft] = useState<WorkOrderDraft>(original);
  const [contact, setContact] = useState<Contact | { error: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mapStatus, setMapStatus] = useState<MapStatus>("loading");

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/work-orders/${encodeURIComponent(job.id)}`, { signal: controller.signal })
      .then(response => readResponse(response, workOrderContact))
      .then(found => setContact(found))
      .catch((failure: unknown) => { if (!controller.signal.aborted) setContact({ error: errorMessage(failure, "The customer could not be loaded.") }); });
    return () => controller.abort();
  }, [job.id]);

  const chosen = useMemo(() => draft.reasonCodes.filter(code => code !== "").map(code => services.find(item => item.code === code))
    .filter(item => item !== undefined), [services, draft.reasonCodes]);
  // A code no longer offered (retired since) gives no suggestion rather than a partial one.
  const suggested = chosen.length > 0 && chosen.length === draft.reasonCodes.length ? suggestedMinutes(chosen) : null;
  const allotted = allottedTime(draft, suggested);
  const ready = allotted !== null && "minutes" in allotted ? allotted : null;
  const changed = JSON.stringify(draft) !== JSON.stringify(original);
  const canSave = changed && !saving && ready !== null && draft.reasonCodes.every(code => code !== "");

  const close = useRef(onClose);
  useEffect(() => { close.current = saving ? () => {} : onClose; });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function change<K extends keyof WorkOrderDraft>(field: K, value: WorkOrderDraft[K]) {
    setError(null);
    setDraft(current => ({ ...current, [field]: value }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || ready === null) return;
    const text = (value: string) => value.trim() === "" ? null : value.trim();
    const { workOrder } = job;
    // A box left as a job taken in before call first existed stays unsaid rather than becoming "no".
    const body = { workOrderType: text(draft.workOrderType), purchaseOrder: text(draft.purchaseOrder), customerRequest: text(draft.customerRequest),
      technicianMessage: workOrder.technicianMessage, callFirst: draft.callFirst,
      timing: { reasonCodes: draft.reasonCodes, durationMin: ready.overridden ? ready.minutes : null } };
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSaving(true); setError(null);
    try {
      const response = await fetch(`/api/work-orders/${encodeURIComponent(job.id)}`, {
        signal: controller.signal, method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      await readResponse(response, workOrderSaved);
      const before = timingOf(original, workOrder.durationOverridden ? workOrder.durationMin : null);
      onSaved(timingOf(draft, ready.overridden ? ready.minutes : null) !== before);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure, "The work order could not be saved. Try again."));
    } finally { if (!controller.signal.aborted) setSaving(false); }
  }

  const shown = (label: string, value: string, key: string, className = styles.field) => <div className={className}>
    <label className={styles.label} htmlFor={`${fieldId}-${key}`}>{label}</label>
    <input id={`${fieldId}-${key}`} className={styles.input} value={value} readOnly disabled />
  </div>;
  const known = contact !== null && !("error" in contact) ? contact : null;
  const address = known?.address ?? null;
  const customer = <fieldset className={styles.column} aria-label="Customer" aria-busy={contact === null}>
    <p className={styles.columnTitle}>1. Customer</p>
    <div className={styles.street}>
      {shown("Street address", address?.line1 ?? "", "line1")}
      {shown("Apt, suite", address?.line2 ?? "", "line2")}
    </div>
    <div className={styles.row3}>{shown("City", address?.city ?? "", "city")}{shown("State", address?.state ?? "", "state")}{shown("ZIP", address?.postalCode ?? "", "zip")}</div>
    <div className={styles.row}>{shown("First name", known?.firstName ?? "", "first")}{shown("Last name", known?.lastName ?? "", "last")}</div>
    <div className={styles.contactRow}>{shown("Email", known?.email ?? "", "email")}{shown("Phone", known === null ? "" : formatStoredPhone(known.phone), "phone")}</div>
  </fieldset>;

  const pin = address?.pin ?? null;
  const focus = useMemo<MapFocus | null>(() => pin === null ? null : { key: 0, pin, bounds: null }, [pin]);
  const location = <div className={styles.locationColumn} aria-label="Service location" role="group">
    <p className={styles.columnTitle}>3. Service location</p>
    {address !== null && <p className={styles.locationNote}>{address.line1}, {address.city}, {address.state} {address.postalCode}</p>}
    {known !== null && <div className={styles.mapFrame}>
      <div className={styles.mapFill}>
        <AddressPinMap area={null} pin={pin} focus={focus} onPlace={null} onStatusChange={setMapStatus} />
      </div>
      {mapStatus === "unavailable" ? <p role="status" className={styles.mapStatus}>Map unavailable.</p>
        : pin === null && <p role="status" className={styles.mapStatus}>This address has no pin yet.</p>}
    </div>}
  </div>;

  const loadError = contact !== null && "error" in contact ? contact.error : null;
  return (
    <div className={styles.dialogBackdrop} role="presentation">
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby={`${fieldId}-title`} data-edit-work-order>
        <form onSubmit={event => void save(event)} aria-label="Edit work order" style={{ display: "contents" }}>
          <div className={styles.dialogHead}>
            <h2 id={`${fieldId}-title`}>Edit work order</h2>
            <button className={styles.dialogClose} type="button" aria-label="Close edit work order" disabled={saving} onClick={onClose}>×</button>
          </div>
          <div className={styles.dialogBody}>
            {customer}
            <WorkOrderColumn fieldId={fieldId} services={services} draft={draft} suggested={suggested} allotted={allotted} locked={saving} onChange={change} />
            {location}
            <RequestNote fieldId={fieldId} value={draft.customerRequest} locked={saving} onChange={change} />
          </div>
          <div className={styles.dialogFoot}>
            {error !== null || loadError !== null ? <p role="alert" className={styles.footError}>{error ?? loadError}</p>
              : <p className={styles.footNote} role="status">{saving ? "Saving the changes..." : ""}</p>}
            <button type="button" className={styles.linkButton} disabled={saving} onClick={onClose}>Cancel</button>
            <button type="submit" className={styles.footButton} disabled={!canSave}>{saving ? "Saving..." : "Save changes"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
