"use client";

import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AccountContact } from "@/lib/accountName";
import { serviceColor } from "@/lib/categoryColors";
import { errorMessage, newWorkOrderResponse, workOrderDiscarded, workOrderSaved, type PlacementPreview } from "@/lib/contracts";
import type { CustomerMetro } from "@/lib/customerContracts";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { addCalendarDays, arrivalText, mondayOfWeek, todayInTz } from "@/lib/date";
import { visitTaken, type VisitStart } from "@/lib/outreachContracts";
import { tenDigitPhone } from "@/lib/phone";
import { findGap, placeKey, recommendation, saveGate, type Spot } from "@/lib/placementRules";
import { orderTime, plannedMinutes, reasonCodesLabel } from "@/lib/reasonCodesCore";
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
import { customerApi, send, staffName } from "./browser";
import { DayCalendar, useCustomerDay } from "./DayCalendar";
import { Modal, QuitConfirm, WindowFoot } from "./Modal";
import { contactProblem, OrderForm, Step, type OrderDraft } from "./OrderForm";
import { PlacingCard, TimesByDay, type TimeChoice } from "./TimesByDay";
import { useNotice } from "./useNotice";
import styles from "./customers.module.css";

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
  /** The work order types to choose from. */
  types: string[];
  zone: string;
  /** What the customer owes, as a ticket would show it; null when it was not imported. */
  balance: string | null;
}

const details = (draft: OrderDraft) => JSON.stringify([draft.workOrderType.trim(), draft.purchaseOrder.trim(), draft.customerRequest.trim(), draft.callFirst === true]);

/** The work order once taken in, with what it was saved as, so an edit since can be told apart. */
interface Saved { jobId: string; timing: string; details: string; showBalance: boolean }
type Busy = "saving" | "followUp" | "discarding";

/** Nothing on the page yet, the same list every time so what is worked out from it is not worked out again. */
const NONE: never[] = [];

/** Whose work order it is, as the placement names it on its card, on the calendar and in the note after it is booked. */
const subjectFor = (job: Pick<DragJob, "id" | "customerName" | "serviceName">): PlacementSubject =>
  ({ kind: "job", id: job.id, label: `${job.customerName}, ${job.serviceName}`, customerName: job.customerName });

/**
 * Takes a work order in for the customer whose page is open, in three steps beside the day of the Schedule it goes on:
 * the customer, the work order, and its appointment time. "Find Times" saves it and finds its places the way the Schedule
 * does: striped on the technicians' routes, each with the drive it adds, and listed in the third step by date. One is
 * chosen there or clicked, or the work order is dragged onto a route, as often as needed; only Book Appointment books it.
 * Dropped where nothing holds, it goes back to the place it had. Nothing is held meanwhile, so booking checks the place
 * again. A visit is booked from tomorrow on: today's routes are out, and are changed on the Schedule. Escape and the X
 * close it: with something typed it asks first, and once saved it asks whether to keep the job waiting.
 * How long it takes is never typed here: the reason codes say. With a `visit` it books that due visit of a recurring work
 * order, filled in as its plan has it, and the plan's own time holds for as long as its reason codes do.
 */
export function WorkOrderDialog({ accountNumber, who, contact, located, metro, services, types, zone, balance, visit, onClose, onDone }: WorkOrderFor & { visit?: VisitStart["visit"]; onClose: () => void; onDone: (message: string) => void }) {
  const [first] = useState<OrderDraft>({ ...contact, reasonCodes: [""], workOrderType: "", purchaseOrder: "", customerRequest: "", callFirst: false, showBalance: false, ...visit?.draft });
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
  const timezone = metro?.timezone ?? zone, today = todayInTz(timezone), earliest = addCalendarDays(today, 1);
  const [date, setDate] = useState(visit !== undefined && visit.dueDate > earliest ? visit.dueDate : earliest);
  /** Which week Find Times is looking in for the best place, whose day it then opens; null once found, or once the user goes elsewhere. */
  const seeking = useRef<"week" | "next" | null>(null);

  const codes = draft.reasonCodes.filter(code => code !== "");
  const chosen = codes.flatMap(code => services.find(item => item.code === code) ?? []);
  const asPlanned = visit !== undefined && JSON.stringify(visit.draft.reasonCodes.filter(code => code !== "")) === JSON.stringify(codes);
  const time = orderTime(chosen, asPlanned ? visit.draft.allotted : null);
  const ready = time !== null && "minutes" in time ? time : null;
  const timing = JSON.stringify([codes, ready?.minutes ?? null]);

  const { loaded, reload } = useCustomerDay(accountNumber, date);
  const known = loaded !== null && "day" in loaded ? loaded.day : null, day = known?.date === date ? known : null;
  const appointments = day?.appointments ?? NONE, technicians = known?.technicians ?? NONE;
  const drive = useScheduleDrive(metro?.id ?? null, date, day !== null, useMemo(() => visitsKey(appointments, date), [appointments, date]));
  const monday = mondayOfWeek(date);
  /** Opens the best place's day after Find Times; with none in the week, the next week is looked in once. */
  const openBest = ({ answer }: PlacementPreview, week: string) => {
    if (seeking.current === null) return;
    // Today is recommended only when no later day of the week fits, which here is a week with nothing in it.
    const found = recommendation(answer, null, today), best = found !== null && found.spot.serviceDate >= earliest ? found : null;
    const onward = best === null && seeking.current === "week";
    seeking.current = onward ? "next" : null;
    if (best !== null) setDate(best.spot.serviceDate);
    else if (onward) setDate(addCalendarDays(week, 7));
  };
  const places = usePlacement(metro?.id ?? null, monday, useMemo(() => [date], [date]), () => finish(told.current ?? "The work order is booked."), openBest);
  const { placement } = places;
  const [lead] = chosen;
  const service = reasonCodesLabel(chosen.map(code => code.name)), planned = ready === null ? null : plannedMinutes(chosen, ready.minutes);
  const job: DragJob | null = saved === null || placement === null || lead === undefined || service === null || ready === null || planned === null ? null
    : { id: saved.jobId, customerName: placement.subject.customerName, serviceName: service, serviceColor: serviceColor(lead.category), durationMin: planned, shownMin: ready.minutes };
  const overlay = usePlacementOverlay({ places, technicians, appointments, timezone, drive, subjectItem: job === null ? null : { kind: "job", job }, onDetails: null, forCustomer: { earliest },
    // Only the work order is ever dragged here.
    subjectOf: item => { if (item.kind !== "job") throw new Error("Only the work order can be dragged from this window"); return subjectFor(item.job); },
    onStart: () => { seeking.current = null; } });
  const { drag, cancelDrag, chosenVerdict, placeOptions, refused } = overlay;

  // The place picked, once it is one that holds: what is booked is always what is read here.
  const spot = placement?.status === "ready" && placement.chosen !== null && placement.chosen.plannedStart !== null ? placement.chosen.spot : null;
  const gap = spot === null || placement?.status !== "ready" ? undefined : findGap(placement.preview.answer, spot)?.gap;
  const technicianName = (technicianId: string) => known?.names[technicianId] ?? null;
  // A window left open past midnight may hold a place that is on today by now, which is not booked here.
  const pick = spot === null || gap === undefined || chosenVerdict?.kind !== "NEW" || spot.serviceDate < earliest ? null
    : { key: placeKey(spot, chosenVerdict.start.plannedStart), date: spot.serviceDate, spot, start: chosenVerdict.start, drive: addedDriveText(gap) };
  const booking = placement?.status === "ready" && placement.saving;
  const savable = pick !== null && placement?.status === "ready" && saveGate({ verdict: chosenVerdict, plannedStart: pick.start.plannedStart, onToday: false, acknowledged: placement.acknowledged, sameDayAcknowledged: false, saving: placement.saving }).savable;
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

  /** Finds the best places of another week, whose day is then opened. */
  const lookIn = (week: string) => { places.unchoose(); seeking.current = "next"; setDate(week < earliest ? earliest : week); };

  /** Picks a time from the list and opens its day, where it is drawn on the technician's route. */
  const pickTime = ({ spot: place, plannedStart }: TimeChoice) => { seeking.current = null; places.choose(place, plannedStart); setDate(place.serviceDate); };

  const set = (changed: Partial<OrderDraft>) => {
    const next = { ...draft, ...changed };
    // Places found for other codes, which take another time, no longer hold.
    if (saved !== null && "reasonCodes" in changed) { seeking.current = null; places.cancel(); }
    setDraft(next); setRequestId(crypto.randomUUID()); setError(null);
  };

  const problem = contactProblem(draft) ?? (codes.length === 0 ? "Choose a reason code." : time === null ? "A reason code chosen here is no longer offered. Choose another." : "problem" in time ? time.problem : null);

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
    if (current === null || service === null) return;
    // A window left open past midnight still shows a day that can no longer be booked.
    if (date < earliest) setDate(earliest);
    seeking.current = "week";
    places.start(subjectFor({ id: current.jobId, customerName: `${draft.firstName.trim()} ${draft.lastName.trim()}`, serviceName: service }));
  }
  /** Any change made to the work order since is saved first. The place is checked once more as it is booked. */
  async function bookTime() {
    if (pick === null || !savable) return;
    const technician = technicianName(pick.spot.technicianId);
    told.current = `The work order is booked for ${dayText(pick.date)}, ${offerWindow({ windowStart: pick.start.window.start, windowEnd: pick.start.window.end }, timezone)}${technician === null ? "" : `, with ${technician}`}.`;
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

  /** A place as a time to choose: the arrival it promises first, then what it takes to keep it. */
  const timeOf = (place: Spot, start: { plannedStart: string; window: { start: string; end: string } }, added: string, best: boolean): TimeChoice => {
    const key = placeKey(place, start.plannedStart), technician = technicianName(place.technicianId);
    return { key, spot: place, plannedStart: start.plannedStart, arrival: `Arrival ${arrivalText(start.window, timezone)}`, best, picked: pick?.key === key,
      detail: `${formatTime(start.plannedStart, timezone)}${technician === null ? "" : ` with ${technician}`}, ${added}` };
  };
  const offered = placeOptions.map(({ option, drive: added, isBest }) => timeOf(option.spot, option.start, added, isBest));
  // A place the work order was dragged to is one more time of its day.
  const times = pick === null || offered.some(time => time.key === pick.key) ? offered : [...offered, timeOf(pick.spot, pick.start, pick.drive, false)];
  const found = placement?.status === "ready";
  /** What is said with the times, or in their place: why there are none yet, none at all, or none any more. */
  const note = !located ? "WaterFlex has no location for this account, so it can only be sent to follow-up."
    : metro === null ? "This dealership has no branch yet, so there is no schedule to find a time on."
      : placement === null ? saved !== null && busy === null ? "The work order changed since these times were found. Find times again." : "No Times Yet"
        : placement.status === "loading" ? "Finding times..." : placement.status === "error" ? "No Times Yet"
          : placement.pickGone ? placement.notice
            : times.length === 0 ? "Nothing fits this week without breaking an arrival window, a shift or the paid limit. Try another week." : null;
  const step = contactProblem(draft) !== null ? 1 : placement === null || placement.status === "error" ? 2 : 3;
  /** Where the visit is on the calendar, and its day when that is not the one on screen. */
  const placedAt = pick === null ? null : { day: pick.date === date ? null : dayText(pick.date), time: formatTime(pick.start.plannedStart, timezone), who: technicianName(pick.spot.technicianId) };
  const withWho = placedAt === null || placedAt.who === null ? "" : ` with ${placedAt.who}`;
  // Found under a long form or on a short screen, the times are brought into view.
  const list = useRef<HTMLElement>(null);
  useEffect(() => { if (found) list.current?.scrollIntoView({ block: "nearest" }); }, [found]);
  const wrong = closing ? null : error ?? (placement?.status === "error" ? placement.message : placement?.status === "ready" ? placement.saveError : null);

  const about = visit === undefined ? who : <>{who}. {visit.service}, due {shortDate(visit.dueDate)}.{visit.prefers !== null && ` Prefers ${visit.prefers}.`}</>;
  return <Modal title={visit === undefined ? "Add Work Order" : "Book Visit for Customer"} note={about} onClose={leave} size="full" corner={{ disabled: locked }}>
    <div className={styles.order}>
      <div className={styles.orderPane}>
        <div className={styles.orderForm}>
          <OrderForm draft={draft} services={services} types={types} balance={balance} now={step} locked={locked} saved={saved !== null} onChange={set} />
          <Step ref={list} step={3} now={step} name="Appointment Times" action={found && <nav aria-label="Weeks">
            {monday > mondayOfWeek(earliest) && <button type="button" disabled={locked} onClick={() => lookIn(addCalendarDays(monday, -7))}>Previous Week</button>}
            <button type="button" disabled={locked} onClick={() => lookIn(addCalendarDays(monday, 7))}>Next Week</button></nav>}>
            <TimesByDay color={serviceColor(lead?.category ?? null)} times={times} note={note} locked={locked} onPick={pickTime} onDay={goTo}
              card={job !== null && placement?.status !== "error" && <PlacingCard job={job} placed={placedAt === null ? null : `${placedAt.day === null ? "" : `${placedAt.day} at `}${placedAt.time}${withWho}`}
                onPress={event => { if (!locked) overlay.press({ kind: "job", job }, event); }} />} />
          </Step>
        </div>
        <footer className={styles.orderFoot}>
          {wrong !== null && <p className={styles.error} role="alert">{wrong}</p>}
          {!located ? <Button onClick={() => void followUp()} disabled={locked}>{busy === "followUp" ? "Sending..." : "Request Follow-Up"}</Button>
            : found ? <Button onClick={() => void bookTime()} disabled={locked || !savable}>{booking ? "Booking..." : busy === "saving" ? "Saving..." : pick === null ? "Choose a Time" : "Book Appointment"}</Button>
              : <Button onClick={() => void findTimes()} disabled={locked || metro === null || placement?.status === "loading"}>{busy === "saving" ? "Saving..." : placement?.status === "loading" ? "Finding Times..." : "Find Times"}</Button>}
        </footer>
      </div>
      <DayCalendar date={date} monday={monday} loaded={loaded} timezone={timezone} drive={drive} overlay={overlay} locked={locked} earliest={earliest} timingError={placement?.status === "ready" ? placement.timingError : null}
        said={refused === null ? null : <>{refused.reason} <strong>{placedAt === null ? "The visit is back where you picked it up." : `The visit is back ${placedAt.day === null ? "" : `on ${placedAt.day} `}at ${placedAt.time}${withWho}.`}</strong></>}
        onDate={goTo} onChange={() => { reload(); places.refresh(); }} />
    </div>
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
