"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { bookingLocationResponse, errorMessage, newWorkOrderResponse, readResponse, workOrderDiscarded, workOrderSaved } from "@/lib/contracts";
import { formatTenDigitPhone, tenDigitPhone } from "@/lib/phone";
import { MAX_DURATION_MIN, MIN_DURATION_MIN, suggestedMinutes } from "@/lib/reasonCodesCore";
import { useAbortOnUnmount } from "@/app/portal/useAbortOnUnmount";
import AccountPicker, { accountAddress, type AccountView } from "./AccountPicker";
import AddressPinMap, { type MapFocus, type MapStatus, type PinCandidate, type ServiceArea } from "./AddressPinMap";
import ReasonCodePicker, { type ReasonCodeOption } from "./ReasonCodePicker";
import { dayText, heldFor, offerWindow } from "./offerText";
import type { JobOffer, JobOffers } from "./useJobOffers";
import styles from "./workOrderForm.module.css";

/** A work order for a WaterFlex account, or for an address typed in and located here. */
type Mode = "account" | "address";

interface FormState {
  firstName: string;
  lastName: string;
  email: string;
  /** As shown, "(402) 555-0142"; only its ten digits are sent. */
  phone: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  /** The reason codes in order; "" is a place not chosen yet. */
  reasonCodes: string[];
  /** The dispatcher's time allotted as typed, or null to follow the codes' suggestion. */
  allotted: string | null;
  workOrderType: string;
  purchaseOrder: string;
  /** The one note: what the customer asked for and anything the technician should know. */
  customerRequest: string;
  callFirst: boolean;
}

const EMPTY_FORM: FormState = {
  firstName: "", lastName: "", email: "", phone: "", line1: "", line2: "", city: "", state: "NE", postalCode: "",
  reasonCodes: [""], allotted: null, workOrderType: "", purchaseOrder: "", customerRequest: "", callFirst: false,
};

/** How the fields group: the customer and place, and what decides the times. The rest are the work order's details. */
const CUSTOMER_FIELDS: ReadonlySet<keyof FormState> = new Set(["firstName", "lastName", "email", "phone", "line1", "line2", "city", "state", "postalCode"]);
const TIMING_FIELDS: ReadonlySet<keyof FormState> = new Set(["reasonCodes", "allotted"]);
const ADDRESS_FIELDS: ReadonlySet<keyof FormState> = new Set(["line1", "city", "state", "postalCode"]);

/** How long typing pauses on a complete address before it is looked up. */
const LOOKUP_DELAY_MS = 600;

const newRequestId = () => crypto.randomUUID();

type Point = { lat: number; lng: number };

/** The work order once taken in: the job the booking service searches for, and how the schedule names it. */
export interface SavedWorkOrder {
  jobId: string;
  customerName: string;
  /** "Ana Ruiz, Leaking pipe", as the Unassigned column titles it. */
  label: string;
}

/** The saved job, with what it was saved as, so an edit since can be told apart. */
interface Saved extends SavedWorkOrder { placeKey: string; contactKey: string; timingKey: string; detailsKey: string }

/** Where a typed address was found, kept with the address it was looked up for. */
interface Located {
  /** The street, city, state and ZIP looked up; any edit to them makes this answer stale. */
  key: string;
  text: string;
  candidates: PinCandidate[];
  area: ServiceArea;
}

const addressKey = (form: FormState) => JSON.stringify([form.line1.trim(), form.city.trim(), form.state.trim(), form.postalCode.trim()]);

/** The time allotted the form would send, or why it cannot be sent. */
type Allotted = { minutes: number; overridden: boolean } | { problem: string } | null;

function allottedTime(form: FormState, suggested: number | null): Allotted {
  if (form.allotted === null) {
    if (suggested === null) return null;
    if (suggested > MAX_DURATION_MIN) return { problem: `These reason codes add up to ${suggested} minutes, more than a day can hold. Enter a shorter time allotted.` };
    return { minutes: suggested, overridden: false };
  }
  const minutes = /^\d+$/.test(form.allotted.trim()) ? Number(form.allotted.trim()) : Number.NaN;
  if (!Number.isSafeInteger(minutes) || minutes < MIN_DURATION_MIN || minutes > MAX_DURATION_MIN)
    return { problem: `Time allotted must be a whole number of minutes from ${MIN_DURATION_MIN} to ${MAX_DURATION_MIN}.` };
  return { minutes, overridden: true };
}

/** What every new work order says beyond its customer and place; empty fields are left out rather than sent blank. */
function workOrderDetails(form: FormState, allotted: { minutes: number; overridden: boolean }) {
  const [first, ...extra] = form.reasonCodes.filter(code => code !== "");
  const optional = (key: string, value: string) => value.trim() === "" ? {} : { [key]: value.trim() };
  return { serviceCode: first, ...(extra.length > 0 ? { extraReasonCodes: extra } : {}), ...(allotted.overridden ? { durationMin: allotted.minutes } : {}),
    ...optional("workOrderType", form.workOrderType), ...optional("purchaseOrder", form.purchaseOrder),
    ...optional("customerRequest", form.customerRequest), callFirst: form.callFirst };
}

/** The saved work order's details as edited since. An empty field clears what was saved. */
function workOrderChange(form: FormState, allotted: { minutes: number; overridden: boolean }) {
  const orNull = (value: string) => value.trim() === "" ? null : value.trim();
  return { workOrderType: orNull(form.workOrderType), purchaseOrder: orNull(form.purchaseOrder),
    // The form no longer asks for a message to the technician, so a work order taken in here never has one.
    technicianMessage: null,
    customerRequest: orNull(form.customerRequest), callFirst: form.callFirst,
    timing: { reasonCodes: form.reasonCodes.filter(code => code !== ""), durationMin: allotted.overridden ? allotted.minutes : null } };
}

/** What is on its way: a lookup leaves the fields open to edit, anything else holds them until it answers. */
type Busy = "lookup" | "create" | "followUp" | "update" | "replace" | "discard";

/**
 * The new work order window, opened from the schedule's title row or by double-clicking open time on the calendar. Its
 * three columns are the customer (a WaterFlex account, or a typed address), the work order, and the service location:
 * a typed address is looked up as soon as it is complete and its pin checked on the map here. "Find times" takes the
 * work order in and asks the booking service for its recommended times, which take the map's place; booking one
 * confirms it. "Place it myself" hands the job, with the times still held, to the Unassigned column, to be dragged
 * onto a technician as any waiting job is. "Request follow-up" takes it in without a location.
 *
 * Every field stays editable once saved. Changing the customer or the place (the map comes back for a new address) or
 * the codes and time gives the held times back and asks for Find times again; other details are saved along with
 * whatever is done next. Closed once saved, it asks whether to keep the job waiting or discard it.
 */
export default function NewWorkOrderDialog({ services, accountsAvailable, timezone, offers, offersNow, onSearch, onBook, onRelease,
  onClose, onFollowUp, onBooked, onPlaceMyself, onKept, onDiscarded }: {
  services: ReasonCodeOption[];
  accountsAvailable: boolean;
  timezone: string;
  /** The booking service's times, shared with the schedule, so Place it myself hands over the times already held. */
  offers: JobOffers | null;
  offersNow: number;
  onSearch: (jobId: string) => void;
  onBook: (offerId: string) => Promise<{ jobId: string; offer: JobOffer } | null>;
  onRelease: () => void;
  /** Closed before anything was saved. */
  onClose: () => void;
  /** Taken in without a location, waiting on a call. */
  onFollowUp: (customerName: string) => void;
  onBooked: (saved: SavedWorkOrder, offer: JobOffer) => void;
  onPlaceMyself: (saved: SavedWorkOrder) => void;
  /** Closed once saved, the job kept waiting in Unassigned, its held times given back. */
  onKept: (saved: SavedWorkOrder) => void;
  /** Closed once saved, the job discarded, its held times given back. */
  onDiscarded: (saved: SavedWorkOrder) => void;
}) {
  const activeRequest = useRef<AbortController | null>(null);
  const lookupRequest = useRef<AbortController | null>(null);
  useAbortOnUnmount(useCallback(() => { activeRequest.current?.abort(); lookupRequest.current?.abort(); }, []));
  const requestSignal = () => {
    activeRequest.current?.abort();
    activeRequest.current = new AbortController();
    return activeRequest.current.signal;
  };
  const fieldId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [mode, setMode] = useState<Mode>(accountsAvailable ? "account" : "address");
  const [account, setAccount] = useState<AccountView | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [requestId, setRequestId] = useState(newRequestId);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [located, setLocated] = useState<Located | null>(null);
  const [lookupFailed, setLookupFailed] = useState<{ key: string; message: string } | null>(null);
  const [pin, setPin] = useState<Point | null>(null);
  const [focus, setFocus] = useState<MapFocus | null>(null);
  const [mapStatus, setMapStatus] = useState<MapStatus>("loading");
  const [mapVersion, setMapVersion] = useState(0);
  const [saved, setSaved] = useState<Saved | null>(null);
  /** The time chosen in the list; null follows the first one still held. */
  const [picked, setPicked] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  // An edit makes every answer still on its way stale; a switch between placing and follow-up is another request.
  const revision = useRef(0);
  // Only an edit to the address makes a lookup on its way stale.
  const lookupRevision = useRef(0);
  const focusCount = useRef(0);
  const submittedMode = useRef<"place" | "followUp" | null>(null);

  const chosen = useMemo(() => form.reasonCodes.filter(code => code !== "").map(code => services.find(item => item.code === code))
    .filter(item => item !== undefined), [services, form.reasonCodes]);
  const suggested = chosen.length > 0 ? suggestedMinutes(chosen) : null;
  const allotted = allottedTime(form, suggested);
  const ready = allotted !== null && "minutes" in allotted ? allotted : null;
  const noCodes = services.length === 0 || form.reasonCodes[0] === "";
  const key = addressKey(form);
  // The lookup answers only the address it was asked for: an edited street, city, state or ZIP is looked up again.
  const lookup = located !== null && located.key === key ? located : null;
  const addressComplete = form.line1.trim() !== "" && form.city.trim() !== "" && /^[A-Za-z]{2}$/.test(form.state.trim())
    && /^\d{5}(-?\d{4})?$/.test(form.postalCode.trim());
  const customerName = `${form.firstName.trim()} ${form.lastName.trim()}`;
  const firstCode = chosen[0];
  const label = firstCode === undefined ? customerName : `${customerName}, ${firstCode.name}`;
  const accountLocation = mode === "account" && account !== null ? account.location : null;

  // What the work order says now, to tell an edit since it was saved.
  const placeKey = JSON.stringify(mode === "account" ? ["account", account?.accountNumber ?? null]
    : ["address", form.line1.trim(), form.line2.trim(), form.city.trim(), form.state.trim(), form.postalCode.trim(), pin]);
  const contactKey = JSON.stringify([form.firstName.trim(), form.lastName.trim(), form.email.trim(), form.phone]);
  const timingKey = JSON.stringify([form.reasonCodes.filter(code => code !== ""), ready === null ? null : ready.minutes]);
  const detailsKey = JSON.stringify([form.workOrderType.trim(), form.purchaseOrder.trim(), form.customerRequest.trim(), form.callFirst]);
  const placeChanged = saved !== null && saved.placeKey !== placeKey;
  const customerChanged = placeChanged || (saved !== null && saved.contactKey !== contactKey);
  const timingChanged = saved !== null && saved.timingKey !== timingKey;
  const detailsChanged = saved !== null && saved.detailsKey !== detailsKey;
  // Times found for the work order as it was no longer hold once its customer, place, codes or time change.
  const stale = customerChanged || timingChanged;

  // The times shown are this work order's only; booking one, or searching, holds the window until it answers.
  const times = saved !== null && !stale && offers !== null && offers.jobId === saved.jobId ? offers : null;
  const booking = times !== null && times.status === "ready" && times.booking !== null;
  const held = times !== null && times.status === "ready" ? times.offers : [];
  const live = held.filter(item => Date.parse(item.expiresAt) > offersNow);
  const pickedOffer = picked === null ? undefined : held.find(item => item.offerId === picked);
  // A time picked whose hold ran out is not swapped for another: Book waits for the dispatcher to choose again.
  const selected = pickedOffer === undefined ? live[0] ?? null : live.includes(pickedOffer) ? pickedOffer : null;
  const hasTimes = held.length > 0;
  const holding = busy !== null && busy !== "lookup";
  const locked = holding || booking;

  function requestClose() {
    if (locked) return;
    if (saved === null) { onClose(); return; }
    setCloseError(null);
    setClosing(true);
  }
  // Escape answers the keep-or-discard question with Go back, else closes the window as × does.
  const escape = useRef(() => {});
  // A complete address is looked up once typing pauses; the latest form is read when the pause ends.
  const lookupNow = useRef(() => {});
  useEffect(() => {
    escape.current = () => {
      if (!closing) { requestClose(); return; }
      if (busy !== "discard") setClosing(false);
    };
    lookupNow.current = () => { void lookupLocation(); };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") escape.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const failedHere = lookupFailed !== null && lookupFailed.key === key;
  useEffect(() => {
    if (mode !== "address" || !addressComplete || lookup !== null || failedHere) return;
    const timer = setTimeout(() => lookupNow.current(), LOOKUP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [mode, addressComplete, key, lookup, failedHere]);

  /** Gives back the held times once the work order changes in a way they were not found for. */
  function invalidateTimes() {
    if (saved !== null && offers !== null && offers.jobId === saved.jobId) onRelease();
  }

  function updateField<K extends keyof FormState>(field: K, value: FormState[K]) {
    revision.current++; submittedMode.current = null;
    if (ADDRESS_FIELDS.has(field)) {
      lookupRevision.current++;
      lookupRequest.current?.abort();
      if (busy === "lookup") setBusy(null);
    }
    if (CUSTOMER_FIELDS.has(field) || TIMING_FIELDS.has(field)) invalidateTimes();
    setRequestId(newRequestId()); setError(null);
    setForm(current => ({ ...current, [field]: value }));
  }

  function chooseAccount(next: AccountView | null) {
    revision.current++; submittedMode.current = null;
    invalidateTimes();
    setRequestId(newRequestId()); setError(null);
    setAccount(next);
    // The account's own phone and email fill empty fields; a phone that is not ten digits is left for the dispatcher.
    // Its name stays a reference, since it is not split into parts.
    const phone = next?.phone == null ? null : tenDigitPhone(next.phone);
    if (next !== null) setForm(current => ({ ...current, phone: current.phone || (phone === null ? "" : formatTenDigitPhone(phone)),
      email: current.email || (next.email ?? "") }));
  }

  function switchMode(next: Mode) {
    if (next === mode) return;
    revision.current++; lookupRevision.current++; submittedMode.current = null;
    lookupRequest.current?.abort();
    invalidateTimes();
    if (busy === "lookup") setBusy(null);
    setRequestId(newRequestId()); setError(null);
    setAccount(null); setLocated(null); setLookupFailed(null); setPin(null); setFocus(null); setMapStatus("loading"); setMode(next);
  }

  function placePin(position: Point, jump = false) {
    revision.current++; submittedMode.current = null;
    invalidateTimes();
    setPin(position); setRequestId(newRequestId());
    if (jump) setFocus({ key: ++focusCount.current, pin: position, bounds: null });
  }

  async function lookupLocation() {
    const current = ++lookupRevision.current;
    const asked = key;
    const text = `${form.line1}, ${form.city}, ${form.state} ${form.postalCode}`;
    lookupRequest.current?.abort();
    const controller = new AbortController();
    lookupRequest.current = controller;
    setLookupFailed(null); setBusy(now => now ?? "lookup");
    try {
      const response = await fetch("/api/book/location", {
        signal: controller.signal, method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ line1: form.line1, city: form.city, state: form.state, postalCode: form.postalCode }),
      });
      const data = await readResponse(response, bookingLocationResponse);
      if (current !== lookupRevision.current) return;
      const first = data.candidates[0] ?? null;
      setLocated({ key: asked, text, candidates: data.candidates, area: data.serviceArea });
      setPin(first); setRequestId(newRequestId());
      if (first !== null) setFocus({ key: ++focusCount.current, pin: first, bounds: first.bounds ?? null });
    } catch (failure) { if (current === lookupRevision.current) setLookupFailed({ key: asked, message: errorMessage(failure) }); }
    finally { if (current === lookupRevision.current) setBusy(now => now === "lookup" ? null : now); }
  }

  /** Takes the work order in, at the account's location or the confirmed pin, and asks for its times; or as a follow-up. */
  async function create(followUp: boolean) {
    const first = chosen[0];
    if (ready === null || first === undefined) return;
    if (mode === "account" && (account === null || (!followUp && account.location === null))) return;
    if (mode === "address" && !followUp && (lookup === null || pin === null || mapStatus !== "ready")) return;
    const phone = tenDigitPhone(form.phone);
    if (phone === null) { setError("Enter the customer's 10-digit phone number."); return; }
    const intent = followUp ? "followUp" : "place";
    const submissionId = submittedMode.current !== null && submittedMode.current !== intent ? newRequestId() : requestId;
    submittedMode.current = intent; setRequestId(submissionId);
    const current = revision.current;
    const contact = { requestId: submissionId, firstName: form.firstName, lastName: form.lastName, email: form.email, phone };
    const place = mode === "account" && account !== null ? { accountNumber: account.accountNumber, ...(followUp ? { followUp: true } : {}) }
      : { line1: form.line1, ...(form.line2.trim() === "" ? {} : { line2: form.line2 }), city: form.city, state: form.state, postalCode: form.postalCode,
        ...(followUp || pin === null ? { followUp: true } : { confirmedPin: { ...pin, manuallyConfirmed: true } }) };
    setBusy(followUp ? "followUp" : "create");
    setError(null);
    try {
      const response = await fetch("/api/schedule/placement/job", {
        signal: requestSignal(), method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...contact, ...place, ...workOrderDetails(form, ready) }),
      });
      const created = await readResponse(response, newWorkOrderResponse);
      if (current !== revision.current) return;
      if (created.followUp) { onFollowUp(customerName); return; }
      setSaved({ jobId: created.jobId, customerName, label: `${customerName}, ${first.name}`, placeKey, contactKey, timingKey, detailsKey });
      setPicked(null);
      onSearch(created.jobId);
    } catch (failure) { if (current === revision.current) setError(errorMessage(failure, "The work order could not be saved. Try again.")); }
    finally { if (current === revision.current) setBusy(null); }
  }

  /** Saves the codes, time and details edited since the work order was saved; true once nothing is left unsaved. */
  async function saveChanges(job: Saved): Promise<boolean> {
    if (!timingChanged && !detailsChanged) return true;
    if (ready === null || firstCode === undefined) return false;
    setBusy("update"); setError(null); setCloseError(null);
    try {
      const response = await fetch(`/api/work-orders/${encodeURIComponent(job.jobId)}`, {
        signal: requestSignal(), method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(workOrderChange(form, ready)),
      });
      await readResponse(response, workOrderSaved);
      setSaved({ ...job, label, timingKey, detailsKey });
      return true;
    } catch (failure) {
      const message = errorMessage(failure, "The changes could not be saved. Try again.");
      if (closing) setCloseError(message); else setError(message);
      return false;
    } finally { setBusy(null); }
  }

  /** Cancels the saved job, giving its held times back first; true once it is gone. */
  async function discardJob(job: Saved, during: Busy): Promise<boolean> {
    onRelease();
    setBusy(during); setError(null); setCloseError(null);
    try {
      const response = await fetch(`/api/work-orders/${encodeURIComponent(job.jobId)}`, { signal: requestSignal(), method: "DELETE" });
      await readResponse(response, workOrderDiscarded);
      return true;
    } catch (failure) {
      const message = errorMessage(failure, "The work order could not be discarded. Try again.");
      if (closing) setCloseError(message); else setError(message);
      setBusy(null);
      return false;
    }
  }

  /**
   * Finds times for the work order as it is now. Before it is saved, that saves it. With a new customer or place it is
   * taken in again as a new job, the old one discarded, since a saved job keeps its customer and address; with new
   * codes, time or details they are saved first.
   */
  async function findTimes() {
    if (saved === null) { await create(false); return; }
    if (customerChanged) {
      if (!(await discardJob(saved, "replace"))) return;
      setSaved(null); setBusy(null);
      await create(false);
      return;
    }
    if (!(await saveChanges(saved))) return;
    setPicked(null);
    onSearch(saved.jobId);
  }

  function searchAgain() {
    if (saved === null) return;
    setPicked(null);
    onSearch(saved.jobId);
  }

  async function book() {
    if (saved === null || selected === null) return;
    if (!(await saveChanges(saved))) return;
    const booked = await onBook(selected.offerId);
    if (booked !== null) onBooked({ ...saved, label }, booked.offer);
  }

  async function placeMyself() {
    if (saved === null || customerChanged) return;
    if (!(await saveChanges(saved))) return;
    onPlaceMyself({ ...saved, label });
  }

  async function keep() {
    if (saved === null) return;
    if (!(await saveChanges(saved))) return;
    onRelease();
    onKept({ ...saved, label });
  }

  async function discard() {
    if (saved === null) return;
    if (await discardJob(saved, "discard")) onDiscarded(saved);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void findTimes();
  }

  const textField = (field: "firstName" | "lastName" | "email" | "city" | "postalCode", text: string, type = "text") =>
    <div className={styles.field}>
      <label className={styles.label} htmlFor={`${fieldId}-${field}`}>{text}</label>
      <input id={`${fieldId}-${field}`} className={styles.input} type={type} required autoComplete="off" value={form[field]}
        onChange={event => updateField(field, event.target.value)} />
    </div>;

  const locationReady = mode === "account" ? accountLocation !== null : lookup !== null && pin !== null && mapStatus === "ready";
  const canFind = !locked && !noCodes && ready !== null && locationReady && (saved === null || stale || times === null);
  const canFollowUp = saved === null && !locked && !noCodes && ready !== null && (mode === "address" || account !== null);

  const customer = <fieldset className={styles.column} aria-label="Customer" disabled={locked}>
    <p className={styles.columnTitle}>1. Customer</p>
    {mode === "account" && !accountsAvailable && <p className={styles.fieldHint}>No WaterFlex accounts are imported for this client yet.</p>}
    {mode === "account" && <AccountPicker account={account} onChoose={chooseAccount} disabled={locked} />}
    {mode === "account" && account?.name != null && <p className={styles.fieldHint}>Account name: {account.name}</p>}
    {mode === "address" && <>
      <div className={styles.street}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${fieldId}-line1`}>Street address</label>
          <input id={`${fieldId}-line1`} className={styles.input} required placeholder="Street address" autoComplete="off" value={form.line1}
            onChange={event => updateField("line1", event.target.value)} />
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${fieldId}-line2`}>Apt, suite</label>
          <input id={`${fieldId}-line2`} className={styles.input} placeholder="Optional" aria-label="Apt, suite, etc." autoComplete="off" value={form.line2}
            onChange={event => updateField("line2", event.target.value)} />
        </div>
      </div>
      <div className={styles.row3}>
        {textField("city", "City")}
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${fieldId}-state`}>State</label>
          <input id={`${fieldId}-state`} className={styles.input} required maxLength={2} autoComplete="off" value={form.state}
            onChange={event => updateField("state", event.target.value.toUpperCase())} />
        </div>
        {textField("postalCode", "ZIP")}
      </div>
    </>}
    <div className={styles.row}>{textField("firstName", "First name")}{textField("lastName", "Last name")}</div>
    <div className={styles.contactRow}>
      {textField("email", "Email", "email")}
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${fieldId}-phone`}>Phone</label>
        <input id={`${fieldId}-phone`} className={styles.input} type="tel" inputMode="tel" required autoComplete="off" value={form.phone}
          placeholder="(402) 555-0142" pattern="\(\d{3}\) \d{3}-\d{4}" title="A 10-digit phone number, such as (402) 555-0142."
          onChange={event => updateField("phone", formatTenDigitPhone(event.target.value))} />
      </div>
    </div>
  </fieldset>;

  const workOrder = <fieldset className={styles.column} aria-label="Work order" disabled={locked}>
    <p className={styles.columnTitle}>2. Work order</p>
    <ReasonCodePicker options={services} value={form.reasonCodes} disabled={locked} onChange={codes => updateField("reasonCodes", codes)} />
    <div className={styles.timingRow}>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${fieldId}-allotted`}>Time allotted (min)</label>
        <input id={`${fieldId}-allotted`} className={styles.input} inputMode="numeric"
          value={form.allotted ?? (suggested === null ? "" : String(suggested))}
          onChange={event => updateField("allotted", event.target.value)} aria-describedby={`${fieldId}-allotted-hint`} />
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${fieldId}-type`}>Work order type</label>
        <input id={`${fieldId}-type`} className={styles.input} maxLength={80} value={form.workOrderType}
          onChange={event => updateField("workOrderType", event.target.value)} />
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${fieldId}-po`}>Purchase order</label>
        <input id={`${fieldId}-po`} className={styles.input} maxLength={80} placeholder="Optional" value={form.purchaseOrder}
          onChange={event => updateField("purchaseOrder", event.target.value)} />
      </div>
    </div>
    <div id={`${fieldId}-allotted-hint`} className={styles.fieldHint}>
      {suggested === null ? "Choose a reason code to see the suggested time." : `Suggested from the reason codes: ${suggested} min.`}
      {form.allotted !== null && suggested !== null && <> <button type="button" className={styles.inlineButton}
        onClick={() => updateField("allotted", null)}>Use the suggested time</button></>}
    </div>
    {allotted !== null && "problem" in allotted && <div role="alert" className={styles.error}>{allotted.problem}</div>}
    <label className={styles.checkField} style={{ marginTop: "var(--gap)" }}>
      <input type="checkbox" checked={form.callFirst} onChange={event => updateField("callFirst", event.target.checked)} />
      Call the customer before arriving
    </label>
  </fieldset>;

  const notes = <fieldset className={`${styles.column} ${styles.notes}`} aria-label="Notes" disabled={locked}>
    <label className={styles.label} htmlFor={`${fieldId}-request`}>Customer request</label>
    <textarea id={`${fieldId}-request`} className={styles.input} rows={2} maxLength={1000} value={form.customerRequest}
      placeholder="What the customer asked for, and anything the technician should know"
      onChange={event => updateField("customerRequest", event.target.value)} />
  </fieldset>;

  const accountFocus = useMemo<MapFocus | null>(() => accountLocation === null ? null : { key: 0, pin: accountLocation, bounds: null }, [accountLocation]);
  const mapUnavailable = mapStatus === "unavailable";
  // Said over the map, never beside it: a line that came and went would resize the map, and a resize counts as a move.
  const mapNote = (() => {
    if (mode === "account") return mapUnavailable ? "Map unavailable." : null;
    if (failedHere) return lookupFailed.message;
    if (mapUnavailable) return "Map unavailable. Pin confirmation is blocked. Retry the map when tiles are available.";
    if (lookup !== null && pin === null) return "No match for this address. Click the map to place the pin, or request follow-up.";
    return null;
  })();
  const map = <div className={styles.mapFrame}>
    <div className={styles.mapFill}>
      {mode === "account"
        ? <AddressPinMap key={`account-${account?.accountNumber ?? "none"}-${mapVersion}`} area={null} pin={accountLocation} focus={accountFocus}
          onPlace={null} onStatusChange={setMapStatus} />
        : <AddressPinMap key={`address-${mapVersion}`} area={lookup?.area ?? null} pin={lookup === null ? null : pin} focus={focus}
          onPlace={lookup === null ? null : position => placePin(position)} onStatusChange={setMapStatus} />}
    </div>
    {mapNote !== null && <p role="status" className={styles.mapStatus}>{mapNote}</p>}
  </div>;

  const pinPicker = (() => {
    if (mode === "account") {
      if (account === null) return <p className={styles.locationNote}>Find the customer&apos;s WaterFlex account to see where WaterFlex located it.</p>;
      if (account.location === null) return <p className={styles.locationNote}>WaterFlex has no coordinates for this account, so it can only be sent to follow-up.</p>;
      return <><p className={styles.locationNote}>Located by WaterFlex: {accountAddress(account)}</p>{map}</>;
    }
    return <>
      {lookup !== null && <p className={styles.locationNote}>{lookup.text}</p>}
      {map}
      <div className={styles.locationActions}>
        {lookup !== null && lookup.candidates.length > 1 && lookup.candidates.map((candidate, index) => <button key={`${candidate.lat}-${candidate.lng}`}
          type="button" className={styles.linkButton} disabled={locked} onClick={() => placePin(candidate, true)}>Use location {index + 1}</button>)}
        {failedHere && <button type="button" className={styles.linkButton} disabled={locked} onClick={() => void lookupLocation()}>Retry address lookup</button>}
        {mapUnavailable && <button type="button" className={styles.linkButton} disabled={locked}
          onClick={() => { setMapStatus("loading"); setMapVersion(version => version + 1); }}>Retry map</button>}
      </div>
    </>;
  })();

  const locationSummary = <div className={styles.locationSummary} data-location-summary>
    <strong>{mode === "account" ? "Located by WaterFlex" : "Pin confirmed"}</strong>
    {mode === "account" && account !== null ? accountAddress(account) : lookup?.text ?? `${form.line1}, ${form.city}, ${form.state} ${form.postalCode}`}
  </div>;

  const again = <button type="button" className={styles.linkButton} disabled={locked} onClick={searchAgain}>Search again</button>;
  const timesList = (() => {
    if (stale) return <p className={styles.locationNote} role="status">The work order changed since these times were found. Find times again.</p>;
    if (times === null) return <><p className={styles.locationNote} role="status">The held times were given back.</p><div className={styles.timesActions}>{again}</div></>;
    if (times.status === "searching") return <p className={styles.locationNote} role="status">Searching the booking service...</p>;
    if (times.status === "failed") return <><p className={styles.locationNote} role="status">{times.message}</p><div className={styles.timesActions}>{again}</div></>;
    return <>
      {times.offers.length === 0
        ? <p className={styles.locationNote} role="status">{times.noCandidate
          ? "The booking service found no time within the dealer's booking horizon. Place it yourself on the calendar, or search again."
          : times.message ?? "The booking service found no time. Place it yourself on the calendar, or search again."}</p>
        : <fieldset className={styles.offerOptions} aria-label="Recommended times" disabled={booking}>
          {times.offers.map(item => {
            const expired = Date.parse(item.expiresAt) <= offersNow;
            return <label key={item.offerId} className={styles.offerOption} data-offer={item.offerId}>
              <input type="radio" name={`${fieldId}-offer`} value={item.offerId} checked={selected?.offerId === item.offerId} disabled={expired}
                onChange={() => setPicked(item.offerId)} />
              <span><strong>{offerWindow(item, timezone)}</strong><small>{dayText(item.date)}</small></span>
              <small>{expired ? "hold expired" : `held for ${heldFor(item.expiresAt, offersNow)}`}</small>
            </label>;
          })}
        </fieldset>}
      {times.error !== null && <p role="alert" className={styles.error}>{times.error}</p>}
      <div className={styles.timesActions}>{again}</div>
    </>;
  })();

  // Saved and still at the place it was saved for, the column shows that place and the times; a new place brings the map back.
  const showsTimes = saved !== null && !placeChanged;
  const location = <div className={styles.locationColumn} aria-label={showsTimes ? "Times" : "Service location"} role="group"
    data-recommended-times={showsTimes ? times?.status : undefined}>
    {showsTimes ? <>{locationSummary}<p className={styles.columnTitle}>Times from the booking service</p>{timesList}</>
      : <><p className={styles.columnTitle}>3. Service location</p>{pinPicker}</>}
  </div>;

  const progress = busy === "create" ? "Saving the work order..." : busy === "followUp" ? "Sending the work order to follow-up..."
    : busy === "update" ? "Saving the changes..." : busy === "replace" ? "Saving the new customer and address..." : "";
  const findButton = <button type="submit" className={styles.footButton} disabled={!canFind}>{busy === "create" ? "Saving..." : "Find times"}</button>;

  return (
    <div className={styles.dialogBackdrop} role="presentation">
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby={`${fieldId}-title`} data-new-work-order>
        <form ref={formRef} onSubmit={submit} aria-label="New work order" style={{ display: "contents" }}>
          <div className={styles.dialogHead}>
            <h2 id={`${fieldId}-title`}>New work order</h2>
            <div className={styles.modeSwitch} role="group" aria-label="Customer kind">
              <button type="button" aria-pressed={mode === "account"} disabled={locked} onClick={() => switchMode("account")}>WaterFlex account</button>
              <button type="button" aria-pressed={mode === "address"} disabled={locked} onClick={() => switchMode("address")}>Typed address</button>
            </div>
            <button className={styles.dialogClose} type="button" aria-label="Close new work order" disabled={locked} onClick={requestClose}>×</button>
          </div>
          <div className={styles.dialogBody}>
            {customer}
            {workOrder}
            {location}
            {notes}
          </div>
          <div className={styles.dialogFoot}>
            {error !== null ? <p role="alert" className={styles.footError}>{error}</p> : <p className={styles.footNote} role="status">{progress}</p>}
            {saved === null && <button type="button" className={styles.linkButton} disabled={!canFollowUp} onClick={() => {
              if (formRef.current?.reportValidity()) void create(true);
            }}>Request follow-up</button>}
            {saved === null && findButton}
            {saved !== null && <button type="button" className={hasTimes || stale ? styles.footOutlined : styles.footButton}
              disabled={locked || customerChanged} title={customerChanged ? "Find times again for the new customer or address first." : undefined}
              onClick={() => void placeMyself()}>Place it myself</button>}
            {saved !== null && stale && findButton}
            {saved !== null && !stale && hasTimes && <button type="button" className={styles.footButton} disabled={selected === null || locked}
              onClick={() => void book()}>
              {booking ? "Booking..." : selected === null ? "Choose a time" : `Book ${dayText(selected.date)}, ${offerWindow(selected, timezone)}`}</button>}
          </div>
        </form>
        {closing && saved !== null && <div className={styles.confirmVeil}>
          <div className={styles.confirm} role="alertdialog" aria-modal="true" aria-labelledby={`${fieldId}-keep`} aria-describedby={`${fieldId}-keep-text`}>
            <h3 id={`${fieldId}-keep`}>Keep {saved.customerName}&apos;s work order?</h3>
            <p id={`${fieldId}-keep-text`}>It was saved when you asked for times. Keep it waiting in Unassigned to place later, or discard it. The held times are given back either way.
              {customerChanged && " The customer and address stay as they were saved; changes to them since are not kept."}</p>
            {closeError !== null && <p role="alert" className={styles.error}>{closeError}</p>}
            <div className={styles.confirmActions}>
              <button type="button" className={styles.discardButton} disabled={holding} onClick={() => void discard()}>
                {busy === "discard" ? "Discarding..." : "Discard work order"}</button>
              <button type="button" className={styles.linkButton} disabled={holding} onClick={() => setClosing(false)}>Go back</button>
              <button type="button" className={styles.footButton} disabled={holding} onClick={() => void keep()}>
                {busy === "update" ? "Saving..." : "Keep in Unassigned"}</button>
            </div>
          </div>
        </div>}
      </div>
    </div>
  );
}
