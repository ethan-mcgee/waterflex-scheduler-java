"use client";

import { Plus } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { AccountContact } from "@/lib/accountName";
import { serviceColor } from "@/lib/categoryColors";
import { errorMessage, newWorkOrderResponse, workOrderDiscarded, workOrderSaved, type PlacementPreview } from "@/lib/contracts";
import type { CustomerMetro } from "@/lib/customerContracts";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { addCalendarDays, mondayOfWeek, todayInTz } from "@/lib/date";
import { visitTaken, type VisitStart } from "@/lib/outreachContracts";
import { formatTenDigitPhone, tenDigitPhone } from "@/lib/phone";
import { findGap, recommendation, saveGate } from "@/lib/placementRules";
import { reasonCodesLabel, suggestedMinutes } from "@/lib/reasonCodesCore";
import { sameDraft } from "@/lib/syncedDraftCore";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { Button } from "@/app/portal/ui";
import { formatTime, visitsKey } from "@/app/work-orders/schedule/calendarDay";
import { HandCard, type DragJob } from "@/app/work-orders/schedule/DayGrid";
import { dayText, offerWindow } from "@/app/work-orders/schedule/offerText";
import { addedDriveText } from "@/app/work-orders/schedule/PlacementPanel";
import type { ReasonCodeOption } from "@/app/work-orders/schedule/ReasonCodePicker";
import { usePlacement, type PlacementSubject } from "@/app/work-orders/schedule/usePlacement";
import { usePlacementOverlay } from "@/app/work-orders/schedule/usePlacementOverlay";
import { useScheduleDrive } from "@/app/work-orders/schedule/useScheduleDrive";
import { allottedTime, RequestNote, WorkOrderColumn, type WorkOrderDraft } from "@/app/work-orders/schedule/WorkOrderColumns";
import { customerApi, send, staffName } from "./browser";
import { DayCalendar, PlacingCard, useCustomerDay } from "./DayCalendar";
import { CheckField, InputField } from "@/app/portal/ui/fields";
import { Modal, QuitConfirm, WindowFoot } from "./Modal";
import { useNotice } from "./useNotice";
import form from "@/app/work-orders/schedule/workOrderForm.module.css";
import styles from "./customers.module.css";

type Draft = WorkOrderDraft & AccountContact & { showBalance: boolean };

export interface WorkOrderFor {
  accountNumber: string;
  who: string;
  /** What the account fills in for the visit's contact; "" for what it does not have. */
  contact: AccountContact;
  /** Whether WaterFlex has coordinates for the account. Without them it can only go to follow-up. */
  located: boolean;
  /** The metro whose schedule their work orders are placed on; null for a dealership with no branch, where none can be. */
  metro: CustomerMetro | null;
  services: ReasonCodeOption[];
  zone: string;
  /** What the customer owes, as a ticket would show it; null when it was not imported. */
  balance: string | null;
}

const details = (draft: Draft) => JSON.stringify([draft.workOrderType.trim(), draft.purchaseOrder.trim(), draft.customerRequest.trim(), draft.callFirst === true]);

/** The work order once taken in, with what it was saved as, so an edit since can be told apart. */
interface Saved { jobId: string; timing: string; details: string; showBalance: boolean }
type Busy = "saving" | "followUp" | "discarding";

/** Nothing on the page yet, the same list every time so what is worked out from it is not worked out again. */
const NONE: never[] = [];

/** Whose work order it is, as the placement names it on its card, on the calendar and in the note after it is booked. */
const subjectFor = (job: Pick<DragJob, "id" | "customerName" | "serviceName">): PlacementSubject =>
  ({ kind: "job", id: job.id, label: `${job.customerName}, ${job.serviceName}`, customerName: job.customerName });

/**
 * Takes a work order in for the customer whose page is open, beside the day of the Schedule it goes on. "Find Times"
 * saves it and finds its places the way the Schedule does: striped on the technicians' routes, each with the drive it
 * adds. One is clicked, or the work order is dragged onto a route, as often as needed; only Book Appointment books it.
 * Nothing is held meanwhile, so booking checks the place again. Closed once saved, it asks whether to keep the job waiting.
 * With a `visit` it books that due visit of a recurring work order, filled in as its plan has it.
 */
export function WorkOrderDialog({ accountNumber, who, contact, located, metro, services, zone, balance, visit, onClose, onDone }: WorkOrderFor & { visit?: VisitStart["visit"]; onClose: () => void; onDone: (message: string) => void }) {
  const id = useId();
  const [first] = useState<Draft>({ ...contact, reasonCodes: [""], allotted: null, workOrderType: "", purchaseOrder: "", customerRequest: "", callFirst: false, showBalance: false, ...visit?.draft });
  const [draft, setDraft] = useState(first);
  // The same request sent again, after an answer that was lost, returns the job it made; an edit makes a new one.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const refresh = useLiveRefresh();
  const finish = (message: string) => { refresh(); onDone(message); };
  /** What is said once the place is booked: the day and time read as Book Appointment was pressed. */
  const told = useRef<string | null>(null);
  const timezone = metro?.timezone ?? zone, today = todayInTz(timezone);
  const [date, setDate] = useState(visit !== undefined && visit.dueDate > today ? visit.dueDate : today);
  /** Which week Find Times is looking in for the best place, whose day it then opens; null once found, or once the user goes elsewhere. */
  const seeking = useRef<"week" | "next" | null>(null);

  const codes = draft.reasonCodes.filter(code => code !== "");
  const chosen = codes.flatMap(code => services.find(item => item.code === code) ?? []);
  const suggested = chosen.length === 0 ? null : suggestedMinutes(chosen);
  const allotted = allottedTime(draft, suggested);
  const ready = allotted !== null && "minutes" in allotted ? allotted : null;
  const timing = JSON.stringify([codes, ready?.minutes ?? null]);

  const { loaded, reload } = useCustomerDay(accountNumber, date);
  const known = loaded !== null && "day" in loaded ? loaded.day : null, day = known?.date === date ? known : null;
  const appointments = day?.appointments ?? NONE, technicians = known?.technicians ?? NONE;
  const drive = useScheduleDrive(metro?.id ?? null, date, day !== null, useMemo(() => visitsKey(appointments, date), [appointments, date]));
  const monday = mondayOfWeek(date);
  /** Opens the best place's day after Find Times; with none in the week, the next week is looked in once. */
  const openBest = ({ answer }: PlacementPreview, week: string) => {
    if (seeking.current === null) return;
    const best = recommendation(answer, null, today);
    const onward = best === null && seeking.current === "week";
    seeking.current = onward ? "next" : null;
    if (best !== null) setDate(best.spot.serviceDate);
    else if (onward) setDate(addCalendarDays(week, 7));
  };
  const places = usePlacement(metro?.id ?? null, monday, useMemo(() => [date], [date]), () => finish(told.current ?? "The work order is booked."), openBest);
  const { placement } = places;
  const [lead] = chosen;
  const job: DragJob | null = saved === null || placement === null || lead === undefined || ready === null ? null
    : { id: saved.jobId, customerName: placement.subject.customerName, serviceName: lead.name, serviceColor: serviceColor(lead.category), durationMin: ready.minutes };
  const overlay = usePlacementOverlay({ places, technicians, appointments, timezone, drive, subjectItem: job === null ? null : { kind: "job", job }, onDetails: null,
    // Only the work order is ever dragged here.
    subjectOf: item => { if (item.kind !== "job") throw new Error("Only the work order can be dragged from this window"); return subjectFor(item.job); },
    onStart: () => { seeking.current = null; } });
  const { drag, cancelDrag, chosenVerdict, placeOptions } = overlay;

  // The place picked, once it is one that holds: what is booked is always what is read here.
  const spot = placement?.status === "ready" && placement.chosen !== null && placement.chosen.plannedStart !== null ? placement.chosen.spot : null;
  const gap = spot === null || placement?.status !== "ready" ? undefined : findGap(placement.preview.answer, spot)?.gap;
  const pick = spot === null || gap === undefined || chosenVerdict?.kind !== "NEW" ? null
    : { date: spot.serviceDate, start: chosenVerdict.start, drive: addedDriveText(gap), technician: technicians.find(item => item.id === spot.technicianId)?.name ?? null };
  type Pick = NonNullable<typeof pick>;
  const arrival = ({ start }: Pick) => offerWindow({ windowStart: start.window.start, windowEnd: start.window.end }, timezone);
  const inFull = (item: Pick) => `${dayText(item.date)}, ${arrival(item)}${item.technician === null ? "" : `, with ${item.technician}`}`;
  const onToday = pick?.date === today;
  const booking = placement?.status === "ready" && placement.saving;
  const savable = pick !== null && placement?.status === "ready" && saveGate({ verdict: chosenVerdict, plannedStart: pick.start.plannedStart, onToday, acknowledged: placement.acknowledged, sameDayAcknowledged: placement.sameDayAcknowledged, saving: placement.saving }).savable;
  const locked = busy !== null || booking, dragging = drag !== null;
  useLiveHold(locked || dragging);

  // Escape lets go of the work order in hand. It is taken before the window hears it, which would ask to close.
  useEffect(() => {
    if (!dragging) return;
    const onKey = (event: KeyboardEvent) => { if (event.key !== "Escape") return; event.preventDefault(); event.stopPropagation(); cancelDrag(); };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cancelDrag, dragging]);

  /** Shows another day. A place picked is one of its own week's, so it is let go of in another. */
  const goTo = (next: string) => { seeking.current = null; if (mondayOfWeek(next) !== monday) places.unchoose(); setDate(next); };

  const set = (changed: Partial<Draft>) => {
    const next = { ...draft, ...changed };
    // Places found for other codes or another length no longer hold.
    if (saved !== null && ("reasonCodes" in changed || "allotted" in changed)) { seeking.current = null; places.cancel(); }
    setDraft(next); setRequestId(crypto.randomUUID()); setError(null);
  };
  const changeOrder = <K extends keyof WorkOrderDraft>(field: K, value: WorkOrderDraft[K]) => { const changed: Partial<WorkOrderDraft> = {}; changed[field] = value; set(changed); };

  const problem = draft.firstName.trim() === "" || draft.lastName.trim() === "" ? "Enter the contact's first and last name." : tenDigitPhone(draft.phone) === null ? "Enter the contact's 10-digit phone number."
    : draft.email.trim() === "" ? "Enter the contact's email." : codes.length === 0 ? "Choose a reason code." : ready === null ? "Enter the time allotted." : null;

  /** Saves the work order as it is now, taking it in the first time; the saved job, or null when it was refused. */
  async function save(followUp = false): Promise<Saved | null> {
    const phone = tenDigitPhone(draft.phone);
    if (problem !== null || ready === null || phone === null) { setError(problem); return null; }
    setBusy(followUp ? "followUp" : "saving"); setError(null);
    let current = saved;
    const given = (key: string, value: string) => value.trim() === "" ? {} : { [key]: value.trim() };
    const orNull = (value: string) => value.trim() === "" ? null : value.trim();
    try {
      if (current === null) {
        const order = { requestId, accountNumber, firstName: draft.firstName, lastName: draft.lastName, email: draft.email, phone, ...(followUp ? { followUp: true } : {}),
          serviceCode: codes[0], ...(codes.length > 1 ? { extraReasonCodes: codes.slice(1) } : {}), ...(ready.overridden ? { durationMin: ready.minutes } : {}),
          ...given("workOrderType", draft.workOrderType), ...given("purchaseOrder", draft.purchaseOrder), ...given("customerRequest", draft.customerRequest), callFirst: draft.callFirst === true };
        const { jobId } = visit === undefined ? await send("/api/schedule/placement/job", "POST", order, newWorkOrderResponse)
          : await send("/api/recurring/outreach/visit", "POST", { seriesId: visit.seriesId, dueDate: visit.dueDate, by: staffName().trim() || null, order }, visitTaken);
        current = { jobId, timing, details: details(draft), showBalance: false };
        setSaved(current);
      } else if (current.timing !== timing || current.details !== details(draft)) {
        await send(`/api/work-orders/${encodeURIComponent(current.jobId)}`, "PATCH", { workOrderType: orNull(draft.workOrderType), purchaseOrder: orNull(draft.purchaseOrder), technicianMessage: null, customerRequest: orNull(draft.customerRequest),
          callFirst: draft.callFirst === true, timing: { reasonCodes: codes, durationMin: ready.overridden ? ready.minutes : null } }, workOrderSaved);
        current = { ...current, timing, details: details(draft) };
        setSaved(current);
      }
      if (current.showBalance !== draft.showBalance) {
        await send(customerApi(accountNumber, `work-orders/${encodeURIComponent(current.jobId)}`), "PATCH", { showBalance: draft.showBalance }, workOrderSaved);
        current = { ...current, showBalance: draft.showBalance };
        setSaved(current);
      }
      return current;
    } catch (cause) { setError(errorMessage(cause, "The work order could not be saved. Try again.")); return null; }
    finally { setBusy(null); }
  }

  async function findTimes() {
    const current = await save();
    if (current === null || lead === undefined) return;
    // Nothing can be placed on a day that is over, so the search starts today at the earliest.
    if (date < today) setDate(today);
    seeking.current = "week";
    places.start(subjectFor({ id: current.jobId, customerName: `${draft.firstName.trim()} ${draft.lastName.trim()}`, serviceName: lead.name }));
  }
  /** Any change made to the work order since is saved first. The place is checked once more as it is booked. */
  async function bookTime() {
    if (pick === null || !savable) return;
    told.current = `The work order is booked for ${inFull(pick)}.`;
    if (await save() !== null) places.save();
  }
  async function followUp() { if (await save(true) !== null) finish("The work order was sent to follow-up."); }
  async function keep() { if (await save() !== null) finish("The work order is waiting in Unassigned."); }
  async function discard() {
    if (saved === null) return;
    setBusy("discarding"); setError(null);
    try { await send(`/api/work-orders/${encodeURIComponent(saved.jobId)}`, "DELETE", undefined, workOrderDiscarded); finish("The work order was discarded."); }
    catch (cause) { setError(errorMessage(cause, "The work order could not be discarded. Try again.")); setBusy(null); }
  }
  const leave = () => { if (locked || dragging) return; if (saved === null && sameDraft(draft, first)) onClose(); else { setError(null); setClosing(true); } };

  const status = !located ? "WaterFlex has no location for this account, so it can only be sent to follow-up."
    : metro === null ? "This dealership has no branch yet, so there is no schedule to find a time on."
      : busy === "saving" ? "Saving the work order..."
        : saved === null ? "Find Times shows the best places on the calendar."
          : placement === null ? "The work order changed since these places were found. Find times again."
            : placement.status === "loading" ? "Finding places..."
              : placement.status === "error" ? null
                : placement.pickGone ? placement.notice
                  : placeOptions.length === 0 ? "Nothing fits this week without breaking an arrival window, a shift or the paid limit. Try another week."
                    : "Choose a striped place, or drag the work order onto a technician.";
  /** The days that have places, each a way to its calendar. */
  const days = [...new Set(placeOptions.map(({ option }) => option.spot.serviceDate))].sort();
  const dayChoices = days.length === 0 ? null : <div className={styles.timeDays} role="group" aria-label="Days with places">{days.map(item => { const count = placeOptions.filter(({ option }) => option.spot.serviceDate === item).length;
    return <button key={item} type="button" aria-pressed={item === date} disabled={locked} onClick={() => goTo(item)}>{dayText(item)}<span>{count} {count === 1 ? "Place" : "Places"}</span></button>; })}</div>;
  /** What will be booked, or why the place it was dropped on cannot be. */
  const summary = pick !== null ? <><strong>{dayText(pick.date)}, {formatTime(pick.start.plannedStart, timezone)}{pick.technician !== null && ` with ${pick.technician}`}</strong><br />Arrival window {arrival(pick)}, {pick.drive}</>
    : chosenVerdict?.kind === "CANNOT_HOLD" ? <span className={styles.cannotHold} role="alert">{chosenVerdict.reason} Pick another place.</span> : undefined;

  const about = visit === undefined ? who : <>{who}. {visit.service}, due {shortDate(visit.dueDate)}.{visit.prefers !== null && ` Prefers ${visit.prefers}.`}</>;
  return <Modal title={visit === undefined ? "Add Work Order" : "Book Visit for Customer"} note={about} onClose={leave} size="full">
    <div className={styles.order}>
      <div className={styles.orderForm}>
        <fieldset className={form.column} disabled={locked || saved !== null} aria-label="Customer"><h3 className={form.columnTitle}>1. Contact</h3><div className={styles.fieldPair}>
          <InputField label="First Name" required value={draft.firstName} onChange={firstName => set({ firstName })} />
          <InputField label="Last Name" required value={draft.lastName} onChange={lastName => set({ lastName })} />
          <InputField label="Phone" required type="tel" value={draft.phone} onChange={value => set({ phone: formatTenDigitPhone(value) })} />
          <InputField label="Email" required type="email" value={draft.email} onChange={email => set({ email })} />
        </div></fieldset>
        <WorkOrderColumn fieldId={id} services={services} draft={draft} suggested={suggested} allotted={allotted} locked={locked} onChange={changeOrder} />
        <RequestNote value={draft.customerRequest} locked={locked} onChange={changeOrder} />
        <CheckField label="Display Current Outstanding Balance on the Ticket" checked={draft.showBalance} disabled={locked} onChange={showBalance => set({ showBalance })}
          note={balance === null ? "No balance has been imported for this customer, so the ticket will say it is not given." : `The balance is ${balance} now. The ticket shows it as of the day it is printed.`} />
      </div>
      <div className={styles.orderTimes}>
        <div className={styles.timesHead}><h3 className={form.columnTitle}>3. Time</h3><p className={styles.hint} role="status">{status}</p></div>
        {placement?.status === "error" && <p className={styles.error} role="alert">{placement.message}</p>}
        {placement?.status === "ready" && placement.saveError !== null && <p className={styles.error} role="alert">{placement.saveError}</p>}
        {job !== null && <div className={styles.timesBar}><PlacingCard job={job} service={reasonCodesLabel(chosen.map(code => code.name)) ?? job.serviceName} onPress={event => { if (!locked) overlay.press({ kind: "job", job }, event); }} />{dayChoices}</div>}
        <DayCalendar date={date} monday={monday} loaded={loaded} timezone={timezone} drive={drive} overlay={overlay} locked={locked} timingError={placement?.status === "ready" ? placement.timingError : null}
          onDate={goTo} onChange={() => { reload(); places.refresh(); }} />
      </div>
    </div>
    {error !== null && !closing && <p className={styles.error} role="alert">{error}</p>}
    <WindowFoot summary={summary}>
      {onToday && placement?.status === "ready" && <div className={styles.sameDay} role="alert" data-same-day-warning><span><strong>This is today.</strong> The route is already out.</span>
        <label><input type="checkbox" checked={placement.sameDayAcknowledged} disabled={locked} onChange={event => places.acknowledgeSameDay(event.target.checked)} />I will contact the technician about this change.</label></div>}
      <Button variant="text" onClick={leave} disabled={locked}>Cancel</Button>
      {!located ? <Button onClick={() => void followUp()} disabled={locked}>{busy === "followUp" ? "Sending..." : "Request Follow-Up"}</Button>
        : placement?.status === "ready" ? <Button onClick={() => void bookTime()} disabled={locked || !savable}>{booking ? "Booking..." : busy === "saving" ? "Saving..." : pick === null ? "Choose a Time" : "Book Appointment"}</Button>
          : <Button onClick={() => void findTimes()} disabled={locked || metro === null || placement?.status === "loading"}>{busy === "saving" ? "Saving..." : placement?.status === "loading" ? "Finding Times..." : "Find Times"}</Button>}
    </WindowFoot>
    {drag !== null && <HandCard item={drag.item} x={drag.x} y={drag.y} grip={drag.grip} />}
    {closing && (saved === null ? <QuitConfirm what={visit === undefined ? "adding this work order" : "booking this visit"} stay={visit === undefined ? "Continue Adding Work Order" : "Continue Booking Visit"} onStay={() => setClosing(false)} onQuit={onClose} />
      : <Modal title="Keep this work order?" note="It was saved when you asked for times. Keep it waiting in Unassigned to place later, or discard it." onClose={() => { if (!locked) setClosing(false); }} layout="confirm">
        {error !== null && <p className={styles.error} role="alert">{error}</p>}
        <WindowFoot>
          <Button variant="text" onClick={() => setClosing(false)} disabled={locked}>Go Back</Button>
          <Button variant="text" onClick={() => void discard()} disabled={locked}>{busy === "discarding" ? "Discarding..." : "Discard Work Order"}</Button>
          <Button onClick={() => void keep()} disabled={locked}>Keep in Unassigned</Button>
        </WindowFoot></Modal>)}
  </Modal>;
}

/** Opens the Add Work Order window: "Add New" on the board, or the page's button. */
export function AddWorkOrderButton({ compact = false, ...order }: WorkOrderFor & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const { tell, note } = useNotice();
  return <>
    <Button variant="text" onClick={() => setOpen(true)}>{compact ? <><Plus size={13} aria-hidden />Add New<span className="sr-only"> Work Order</span></> : "Add Work Order"}</Button>
    {open && <WorkOrderDialog {...order} onClose={() => setOpen(false)} onDone={message => { setOpen(false); tell(message); }} />}
    {note}
  </>;
}
