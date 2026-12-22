"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import type { AccountContact } from "@/lib/accountName";
import { errorMessage, newWorkOrderResponse, workOrderDiscarded, workOrderSaved } from "@/lib/contracts";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { formatTimeRange } from "@/lib/date";
import { minuteOn } from "@/lib/dayColumnsCore";
import { visitTaken, type VisitStart } from "@/lib/outreachContracts";
import { formatTenDigitPhone, tenDigitPhone } from "@/lib/phone";
import { suggestedMinutes } from "@/lib/reasonCodesCore";
import { sameDraft } from "@/lib/syncedDraftCore";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { Button } from "@/app/portal/ui";
import { dayText, heldFor, offerWindow } from "@/app/work-orders/schedule/offerText";
import type { ReasonCodeOption } from "@/app/work-orders/schedule/ReasonCodePicker";
import { useJobOffers, type JobOffer } from "@/app/work-orders/schedule/useJobOffers";
import { allottedTime, RequestNote, WorkOrderColumn, type WorkOrderDraft } from "@/app/work-orders/schedule/WorkOrderColumns";
import { customerApi, send, staffName } from "./browser";
import { DayCalendar, useCustomerDay, type TimeSlots } from "./DayCalendar";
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
  services: ReasonCodeOption[];
  today: string;
  zone: string;
  /** What the customer owes, as a ticket would show it; null when it was not imported. */
  balance: string | null;
}

const details = (draft: Draft) => JSON.stringify([draft.workOrderType.trim(), draft.purchaseOrder.trim(), draft.customerRequest.trim(), draft.callFirst === true]);

/** The work order once taken in, with what it was saved as, so an edit since can be told apart. */
interface Saved { jobId: string; timing: string; details: string; showBalance: boolean }
type Busy = "saving" | "followUp" | "discarding";

/**
 * Takes a work order in for the customer whose page is open, beside a small version of the Schedule. "Find Times" saves
 * it and asks the booking service for its recommended times, which stand on the calendar to choose from; only Book
 * Appointment books one. "Place on Schedule" opens the full Schedule to place it by hand. Closed once saved, it asks
 * whether to keep the job waiting.
 * With a `visit` it books that due visit of a recurring work order, filled in as its plan has it.
 */
export function WorkOrderDialog({ accountNumber, who, contact, located, services, today, zone, balance, visit, onClose, onDone }: WorkOrderFor & { visit?: VisitStart["visit"]; onClose: () => void; onDone: (message: string) => void }) {
  const router = useRouter();
  const id = useId();
  const [first] = useState<Draft>({ ...contact, reasonCodes: [""], allotted: null, workOrderType: "", purchaseOrder: "", customerRequest: "", callFirst: false, showBalance: false, ...visit?.draft });
  const [draft, setDraft] = useState(first);
  // The same request sent again, after an answer that was lost, returns the job it made; an edit makes a new one.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  /** The day looked at; null follows the time chosen. */
  const [looked, setLooked] = useState<string | null>(null);
  const { offers, now, search, book, release } = useJobOffers();
  const refresh = useLiveRefresh();

  const codes = draft.reasonCodes.filter(code => code !== "");
  const chosen = codes.flatMap(code => services.find(item => item.code === code) ?? []);
  const suggested = chosen.length === 0 ? null : suggestedMinutes(chosen);
  const allotted = allottedTime(draft, suggested);
  const ready = allotted !== null && "minutes" in allotted ? allotted : null;
  const timing = JSON.stringify([codes, ready?.minutes ?? null]);
  const stale = saved !== null && saved.timing !== timing;
  // Times found for other codes or another length no longer hold.
  const times = saved !== null && !stale && offers !== null && offers.jobId === saved.jobId ? offers : null;
  const held = times?.status === "ready" ? times.offers : [];
  const live = held.filter(item => Date.parse(item.expiresAt) > now);
  // The service's first time is chosen to begin with. Whichever is chosen stays so: one whose hold ran out, or that is
  // no longer offered, is not swapped for another, so what gets booked is always what was read.
  const chosenOffer = picked === null ? held[0] : held.find(item => item.offerId === picked), selected = chosenOffer !== undefined && live.includes(chosenOffer) ? chosenOffer : null;
  const days = [...new Set(held.map(item => item.date))].sort();
  const booking = times?.status === "ready" && times.booking !== null;
  const locked = busy !== null || booking;
  useLiveHold(locked);

  const date = looked ?? chosenOffer?.date ?? days[0] ?? (visit !== undefined && visit.dueDate > today ? visit.dueDate : today);
  const loaded = useCustomerDay(accountNumber, date);
  const metro = loaded !== null && "day" in loaded ? loaded.day.metro : null;
  const timezone = metro?.timezone ?? zone;
  const inFull = (item: JobOffer) => `${dayText(item.date)}, ${offerWindow(item, timezone)}`;
  const slots: TimeSlots | null = held.length === 0 ? null : { picked: selected?.offerId ?? null, locked, onPick: setPicked,
    slots: held.filter(item => item.date === date).map(item => ({ offerId: item.offerId, startMin: minuteOn(new Date(item.windowStart), date, timezone), endMin: minuteOn(new Date(item.windowEnd), date, timezone),
      time: formatTimeRange(item.windowStart, item.windowEnd, timezone, "en-US"), name: inFull(item), held: live.includes(item) ? heldFor(item.expiresAt, now) : null })) };

  const set = (changed: Partial<Draft>) => {
    const next = { ...draft, ...changed };
    if (saved !== null && ("reasonCodes" in changed || "allotted" in changed)) release();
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

  const finish = (message: string) => { refresh(); onDone(message); };
  async function findTimes() {
    const job = await save();
    if (job === null) return;
    setPicked(null); setLooked(null);
    search(job.jobId);
  }
  async function bookTime() {
    if (selected === null) return;
    // Held to this one, so times found after a refusal never put another in its place.
    setPicked(selected.offerId);
    if (await save() === null) return;
    const booked = await book(selected.offerId);
    if (booked !== null) finish(`The work order is booked for ${dayText(booked.offer.date)}, ${offerWindow(booked.offer, timezone)}.`);
  }
  /** Its held times are kept: the schedule asks for them again as it opens the job. */
  async function placeMyself() {
    const job = await save();
    if (job !== null) router.push(`/work-orders/schedule?${new URLSearchParams({ ...(metro === null ? {} : { metroId: metro.id }), date, placeJob: job.jobId }).toString()}`);
  }
  async function followUp() { if (await save(true) !== null) finish("The work order was sent to follow-up."); }
  async function keep() { if (await save() === null) return; release(); finish("The work order is waiting in Unassigned."); }
  async function discard() {
    if (saved === null) return;
    release(); setBusy("discarding"); setError(null);
    try { await send(`/api/work-orders/${encodeURIComponent(saved.jobId)}`, "DELETE", undefined, workOrderDiscarded); finish("The work order was discarded."); }
    catch (cause) { setError(errorMessage(cause, "The work order could not be discarded. Try again.")); setBusy(null); }
  }
  const leave = () => { if (locked) return; if (saved === null && sameDraft(draft, first)) onClose(); else { setError(null); setClosing(true); } };

  const none = "Choose Place on Schedule to place it yourself.";
  const status = saved === null ? located ? "Find Times shows the booking service's best times on the calendar." : "WaterFlex has no location for this account, so it can only be sent to follow-up."
    : stale ? "The work order changed since these times were found. Find times again."
      : times === null ? "The held times were given back. Find times again."
        : times.status === "searching" ? "Searching the booking service..."
          : times.status === "failed" ? times.message
            : times.offers.length === 0 ? times.noCandidate ? `The booking service found no time within the dealer's booking horizon. ${none}` : times.message ?? `The booking service found no time. ${none}`
              : live.length === 0 ? "The held times ran out. Search again to see what is open now." : null;
  /** The days that have times, each a way to its calendar; gone once every hold ran out, when none can be booked. */
  const dayChoices = live.length === 0 ? null : <div className={styles.timeDays} role="group" aria-label="Days with open times">{days.map(item => { const count = held.filter(offer => offer.date === item).length;
    return <button key={item} type="button" aria-pressed={item === date} onClick={() => setLooked(item)}>{dayText(item)}<span>{count} {count === 1 ? "Time" : "Times"}</span></button>; })}</div>;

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
        <h3 className={form.columnTitle}>3. Time</h3>
        <div className={styles.timesBar}>{status !== null && <p className={styles.hint} role="status">{status}</p>}{dayChoices}</div>
        {times?.status === "ready" && times.error !== null && <p className={styles.error} role="alert">{times.error}</p>}
        <DayCalendar date={date} loaded={loaded} timezone={timezone} times={slots} onDate={setLooked} />
      </div>
    </div>
    {error !== null && !closing && <p className={styles.error} role="alert">{error}</p>}
    <WindowFoot summary={selected === null ? undefined : <><strong>{inFull(selected)}</strong><br />Held for {heldFor(selected.expiresAt, now)}</>}>
      <Button variant="text" onClick={leave} disabled={locked}>Cancel</Button>
      {!located ? <Button onClick={() => void followUp()} disabled={locked}>{busy === "followUp" ? "Sending..." : "Request Follow-Up"}</Button> : <>
        <Button variant="outlined" onClick={() => void placeMyself()} disabled={locked}>Place on Schedule</Button>
        {held.length > 0 ? <><Button variant="outlined" onClick={() => void findTimes()} disabled={locked}>Search Again</Button>
          <Button onClick={() => void bookTime()} disabled={locked || selected === null}>{booking ? "Booking..." : selected === null ? "Choose a Time" : "Book Appointment"}</Button></>
          : <Button onClick={() => void findTimes()} disabled={locked || times?.status === "searching"}>{busy === "saving" ? "Saving..." : "Find Times"}</Button>}</>}
    </WindowFoot>
    {closing && (saved === null ? <QuitConfirm what={visit === undefined ? "adding this work order" : "booking this visit"} stay={visit === undefined ? "Continue Adding Work Order" : "Continue Booking Visit"} onStay={() => setClosing(false)} onQuit={onClose} />
      : <Modal title="Keep this work order?" note="It was saved when you asked for times. Keep it waiting in Unassigned to place later, or discard it. The held times are given back either way." onClose={() => { if (!locked) setClosing(false); }} layout="confirm">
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
