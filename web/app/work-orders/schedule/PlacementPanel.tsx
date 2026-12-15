"use client";

import { useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { todayInTz } from "@/lib/date";
import { findGap, findStart, saveGate, verdict, type Spot, type Verdict } from "@/lib/placementRules";
import type { InsertionGap, InsertionStart } from "@/lib/insertionContract";
import { workOrderLabel } from "@/lib/workOrdersDayCore";
import styles from "./calendar.module.css";
import { WorkOrderForm } from "./WorkOrderPanel";
import type { PlacementState, PlacementSubject } from "./usePlacement";
import type { JobOffers } from "./useJobOffers";
import { usePanelFold } from "./usePanelFold";
import type { ScheduleJob, ScheduleService, ScheduleTechnician } from "./types";

const METERS_PER_MILE = 1609.344;

function formatTime(value: string, timezone: string): string {
  return new Date(value).toLocaleTimeString(undefined, { timeZone: timezone, hour: "numeric", minute: "2-digit" });
}

function formatDate(dateKey: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

const windowText = (window: { start: string; end: string }, timezone: string) => `${formatTime(window.start, timezone)} to ${formatTime(window.end, timezone)}`;

/** "adds 14 minutes of driving", or "saves 3 minutes" when the job sits on the way; buffered minutes, as the scheduler prices them. */
export function addedDriveText(gap: InsertionGap): string {
  if (gap.addedBufferedMinutes === undefined) return "No road route";
  const minutes = gap.addedBufferedMinutes;
  return minutes >= 0 ? `+${minutes} min drive` : `${minutes} min drive`;
}

function legText(gap: InsertionGap): string | null {
  if (gap.toJob === undefined || gap.fromJob === undefined || gap.addedMeters === undefined) return null;
  const replaced = gap.replaced === undefined ? "" : `, instead of ${gap.replaced.bufferedMinutes} min`;
  return `${gap.toJob.bufferedMinutes} min there and ${gap.fromJob.bufferedMinutes} min on${replaced} (${(gap.addedMeters / METERS_PER_MILE).toFixed(1)} miles added)`;
}

interface JobCardActions {
  onPlace: (job: ScheduleJob) => void; onPress: (job: ScheduleJob, event: ReactPointerEvent) => void; clickSuppressed: () => boolean;
}

/** One waiting job's card: pressed, it is dragged onto a route; clicked, it is placed. */
function JobCard({ job, active, onPlace, onPress, clickSuppressed }: JobCardActions & { job: ScheduleJob; active: boolean }) {
  return (
    <button type="button" className={`${styles.jobCard} ${active ? styles.jobCardActive : ""}`} data-job-id={job.id} data-waiting-order={job.id}
      style={{ borderLeftColor: job.serviceColor.color }} disabled={!job.located} onPointerDown={job.located ? event => onPress(job, event) : undefined}
      onClick={() => { if (!clickSuppressed()) onPlace(job); }}>
      <span className={styles.cardCustomer}>{job.customerName}</span>
      <span className={styles.cardService}>{workOrderLabel(job.workOrder)}, {job.durationMin} min</span>
      <span className={styles.subtle}>{job.addressLine}</span>
      {!job.located && <span className={styles.subtle}>Needs its pin confirmed before it can be placed.</span>}
      {job.followUp !== null && <span className={styles.subtle}>Follow-up: {job.followUp.toLowerCase()}</span>}
    </button>
  );
}

/** The jobs waiting for the calendar: each can be dragged onto a route or clicked to place it. */
function JobList({ jobs, waitingCount, ...actions }: JobCardActions & { jobs: ScheduleJob[]; waitingCount: number }) {
  if (jobs.length === 0) return <p className={styles.subtle}>
    {waitingCount === 0 ? "No jobs are waiting to be scheduled." : "No waiting jobs match these filters."}
  </p>;
  return (
    <ul className={styles.jobList} aria-label="Unscheduled jobs">
      {jobs.map(job => <li key={job.id}><JobCard job={job} active={false} {...actions} /></li>)}
    </ul>
  );
}

/** The verdict for the chosen spot, or null while nothing is chosen or the answer is not in. */
export function currentVerdict(placement: PlacementState | null): Verdict | null {
  if (placement === null || placement.status !== "ready" || placement.chosen === null) return null;
  return verdict(placement.preview.answer, placement.preview.original, placement.chosen.spot, placement.chosen.plannedStart);
}

/** "4:59", the time a held offer has left. */
function heldFor(expiresAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The booking service's recommended times for a waiting job: the same search the booking page runs, under the dealer's
 * solver settings and from tomorrow on, each time held for a few minutes. Booking one writes the appointment; dragging
 * the job onto a technician stays open the whole time, for today and for a search that finds nothing.
 */
function RecommendedTimes({ offers, now, timezone, onBook, onSearch }: {
  offers: JobOffers; now: number; timezone: string; onBook: (offerId: string) => void; onSearch: () => void;
}) {
  const again = (busy: boolean) => <button className={styles.textButton} type="button" disabled={busy} onClick={onSearch}>Search again</button>;
  const body = (() => {
    if (offers.status === "searching") return <>
      <p role="status" className={styles.subtle}>Searching the booking service...</p>
      <ul className={styles.offerList} aria-hidden="true">{[0, 1].map(index => <li key={index} className={styles.optionSkeleton} />)}</ul>
    </>;
    if (offers.status === "failed") return <><p role="status" className={styles.subtle}>{offers.message}</p>{again(false)}</>;
    const busy = offers.booking !== null;
    return <>
      {offers.offers.length === 0
        ? <p role="status" className={styles.subtle}>{offers.message ?? "The booking service found no time. Drag the job onto a technician, or search again."}</p>
        : <ul className={styles.offerList} aria-label="Recommended times">
          {offers.offers.map(item => {
            const left = Date.parse(item.expiresAt) - now;
            return <li key={item.offerId} className={styles.offerRow} data-offer={item.offerId}>
              <strong>{windowText({ start: item.windowStart, end: item.windowEnd }, timezone)}</strong>
              <small>{formatDate(item.date)}, {left > 0 ? `held for ${heldFor(item.expiresAt, now)}` : "hold expired"}</small>
              <button className={styles.button} type="button" disabled={busy || left <= 0} onClick={() => onBook(item.offerId)}>
                {offers.booking === item.offerId ? "Booking..." : left <= 0 ? "Expired" : "Book"}
              </button>
            </li>;
          })}
        </ul>}
      {offers.error !== null && <p className={styles.deleteError} role="alert">{offers.error}</p>}
      {again(busy)}
    </>;
  })();
  return <section className={styles.recommended} data-recommended-times={offers.status} aria-busy={offers.status === "searching"}>
    <h3 className={styles.optionsTitle}>Recommended times</h3>
    {body}
  </section>;
}

/**
 * A waiting job being placed: its recommended times from the booking service, and once it is dragged onto a
 * technician, the place it was dropped on and Save. A visit being moved is never shown here: its places, Save and its
 * warnings are drawn on the calendar.
 */
function PlacementCard({ placement, technicians, timezone, recommended, workOrderForm, onChoose, onAcknowledgeSameDay, onSave, onCancel }: {
  placement: PlacementState; technicians: ScheduleTechnician[]; timezone: string;
  /** A waiting job's recommended times from the booking service, shown above the place it is dragged to. */
  recommended: ReactNode;
  /**
   * A waiting job's work order form, given the way to close it. Its Edit work order button stands in place of the title
   * the job's card above already gives. Null for a new job the calendar has not loaded yet.
   */
  workOrderForm: ((close: () => void) => ReactNode) | null;
  onChoose: (spot: Spot, plannedStart: string | null) => void; onAcknowledgeSameDay: (value: boolean) => void;
  onSave: () => void; onCancel: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const header = (<>
    <div className={styles.placeHeader}>
      {/* The job's card above names it; the heading stays for screen readers. */}
      <h2 className={styles.srOnly}>Placing {placement.subject.label}</h2>
      <div className={styles.placeHeaderActions}>
        {workOrderForm !== null && <button className={styles.button} type="button" aria-expanded={editing} disabled={editing}
          onClick={() => setEditing(true)}>Edit work order</button>}
      </div>
      <div className={styles.placeHeaderActions}>
        <button className={styles.button} type="button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
    {editing && workOrderForm !== null && workOrderForm(() => setEditing(false))}
  </>);
  // The card waits on the booking service's own search; the places a drag can land on load behind it.
  if (placement.status === "loading") return <section aria-busy="true">{header}{recommended}</section>;
  if (placement.status === "error") return <section>{header}{recommended}<p role="alert">{placement.message}</p></section>;
  const { preview, chosen } = placement;
  const decided = currentVerdict(placement);
  // Today's route is already out: saving a place there needs the dispatcher's word.
  const today = todayInTz(timezone);
  const onToday = chosen !== null && chosen.spot.serviceDate === today;
  const name = (id: string) => technicians.find(item => item.id === id)?.name ?? id;
  const found = chosen === null ? undefined : findGap(preview.answer, chosen.spot);
  const chosenStart = chosen === null || chosen.plannedStart === null || found === undefined ? undefined : findStart(found.gap, chosen.plannedStart);
  const starts: InsertionStart[] = found?.gap.starts ?? [];
  const legs = found === undefined ? null : legText(found.gap);
  // The same rule as the Enter key's, so the button and the key cannot disagree.
  const { savable, byEnter } = saveGate({ verdict: decided, plannedStart: chosen?.plannedStart ?? null, onToday,
    acknowledged: placement.acknowledged, sameDayAcknowledged: placement.sameDayAcknowledged, saving: placement.saving });
  return (
    <section data-placement-state={decided?.kind ?? "READY"} aria-live="polite">
      {header}
      {placement.notice !== null && <p className={styles.subtle} role="status" data-placement-notice="true">{placement.notice}</p>}
      {placement.timingError !== null && <p className={styles.subtle} role="status">
        This day&apos;s visits show their booked times: {placement.timingError}</p>}
      {recommended}
      {chosen !== null && <div className={styles.choice}>
        {found !== undefined && <p className={styles.placePromise} data-placement-choice>
          {name(chosen.spot.technicianId)}, {formatDate(chosen.spot.serviceDate)}
          {chosenStart === undefined ? "" : `, ${windowText(chosenStart.window, timezone)}`}, {addedDriveText(found.gap)}</p>}
        {decided?.kind === "CANNOT_HOLD" && <p className={styles.placementProblem} role="alert">{decided.reason} It can be dropped here, but not saved.</p>}
        {legs !== null && <p className={styles.subtle}>{legs}</p>}
        {byEnter && <p className={styles.subtle} data-placement-hint>Enter saves it here.</p>}
        {starts.length > 1 && <fieldset className={styles.startChips}>
          <legend>Start</legend>
          {starts.map(start => (
            <label key={start.plannedStart} className={chosen.plannedStart === start.plannedStart ? styles.startChipChosen : styles.startChip}>
              <input type="radio" name="placement-start" checked={chosen.plannedStart === start.plannedStart}
                onChange={() => onChoose(chosen.spot, start.plannedStart)} />
              {formatTime(start.plannedStart, timezone)}
            </label>
          ))}
        </fieldset>}
        {onToday && decided !== null && decided.kind !== "CANNOT_HOLD" && <div className={styles.policyViolation} role="alert" data-same-day-warning>
          <strong>This is today.</strong> The route is already out: contact the technician before saving.
          <label className={styles.acknowledge}>
            <input type="checkbox" checked={placement.sameDayAcknowledged} onChange={event => onAcknowledgeSameDay(event.target.checked)} />
            I will contact the technician about this change to today&apos;s route.
          </label>
        </div>}
        <div className={styles.panelActions}>
          <button className={styles.primaryButton} type="button" disabled={!savable} onClick={onSave}
            aria-keyshortcuts={byEnter ? "Enter" : undefined}>{placement.saving ? "Saving..." : "Save"}</button>
        </div>
        {placement.saveError !== null && <p className={styles.deleteError} role="alert">{placement.saveError}</p>}
      </div>}
    </section>
  );
}

/**
 * The calendar's Unassigned column. While a job is placed it shows that job alone: its card, the button that edits its
 * work order, and the place being chosen. Otherwise, a visit being moved included, it shows the New work order button
 * and the waiting jobs, each of which can be dragged onto a route; a move is drawn on the calendar alone. It folds to a
 * narrow strip while no job is being placed.
 */
export default function PlacementPanel({ jobs, waitingCount, view, services, placement, technicians, timezone, onPlaceJob, onPressJob,
  clickSuppressed, onNewWorkOrder, newWorkOrderDisabled, onChoose, onAcknowledgeSameDay, onSave, onCancel, placingJob, onWorkOrderSaved,
  offers, offersNow, onBookOffer, onSearchOffers }: {
  /** The waiting jobs the filters show, and how many are waiting in all. */
  jobs: ScheduleJob[]; waitingCount: number;
  /** The view the calendar is in: the column opens on the calendar and folds in Dual, where it has little room, until the user picks otherwise. */
  view: "day" | "dual";
  services: ScheduleService[];
  /** The waiting job being placed; null when nothing is, and while a visit is moved, which the calendar draws alone. */
  placement: PlacementState | null; technicians: ScheduleTechnician[]; timezone: string;
  onPlaceJob: (subject: PlacementSubject) => void; onPressJob: (job: ScheduleJob, event: ReactPointerEvent) => void; clickSuppressed: () => boolean;
  /** Opens the new work order form; disabled while a moved visit holds a picked place. */
  onNewWorkOrder: () => void; newWorkOrderDisabled: boolean;
  onChoose: (spot: Spot, plannedStart: string | null) => void; onAcknowledgeSameDay: (value: boolean) => void;
  onSave: () => void; onCancel: () => void;
  /** The waiting job being placed, whose work order can be edited here, codes and time included. */
  placingJob: ScheduleJob | null;
  onWorkOrderSaved: () => void;
  /** The booking service's recommended times for the job being placed, the clock their holds count down on, and its actions. */
  offers: JobOffers | null; offersNow: number; onBookOffer: (offerId: string) => void; onSearchOffers: (jobId: string) => void;
}) {
  const [unfolded, setUnfolded] = usePanelFold("unassigned", view, view === "day");
  // A job being placed always keeps the column open, so its recommended times and Save stay in reach.
  const open = unfolded || placement !== null;
  const actions: JobCardActions = { clickSuppressed, onPress: onPressJob,
    onPlace: job => onPlaceJob({ kind: "job", id: job.id, label: `${job.customerName}, ${job.serviceName}`, customerName: job.customerName }) };
  // A job being placed has the column to itself: its card leads, above its recommended times, so it is always in
  // reach to drag, and the other waiting jobs and the New work order button come back once it is placed or cancelled.
  const placingAJob = placement?.subject.kind === "job";
  const workOrderForm = placingJob === null ? null : (close: () => void) => <WorkOrderForm jobId={placingJob.id} workOrder={placingJob.workOrder}
    codeOptions={services} onCancel={close} onSaved={() => { close(); onWorkOrderSaved(); }} />;
  return (
    <aside className={`${styles.placementPanel} ${open ? "" : styles.placementFolded}`} aria-label="Place a job">
      <div className={styles.unassignedHead} data-unassigned-head>
        <h2><span className={styles.unassignedLabel} data-unassigned-label>Unassigned</span> <span className={styles.unassignedCount} data-unassigned-count>{waitingCount}</span></h2>
        {placement === null && <button type="button" className={styles.foldButton} aria-expanded={open}
          aria-label={open ? "Collapse unassigned" : "Expand unassigned"} title={open ? "Collapse unassigned" : "Expand unassigned"}
          onClick={() => setUnfolded(!unfolded)}>
          {open ? <ChevronsLeft size={14} aria-hidden /> : <ChevronsRight size={14} aria-hidden />}
        </button>}
      </div>
      {open && <>
        {placingJob !== null && <div data-placing-job={placingJob.id}><JobCard job={placingJob} active {...actions} /></div>}
        {/* Keyed by what is placed, so its work order form opens closed for each placement. */}
        {placement !== null && <PlacementCard key={`${placement.subject.kind}:${placement.subject.id}`} placement={placement} technicians={technicians} timezone={timezone}
          recommended={placement.subject.kind === "job" && offers !== null && offers.jobId === placement.subject.id
            ? <RecommendedTimes offers={offers} now={offersNow} timezone={timezone} onBook={onBookOffer} onSearch={() => onSearchOffers(offers.jobId)} /> : null}
          workOrderForm={placement.subject.kind === "job" ? workOrderForm : null}
          onChoose={onChoose} onAcknowledgeSameDay={onAcknowledgeSameDay} onSave={onSave} onCancel={onCancel} />}
        {!placingAJob && <section data-unassigned-column>
          <button className={styles.button} type="button" disabled={newWorkOrderDisabled} onClick={onNewWorkOrder}>New work order</button>
          <JobList jobs={jobs} waitingCount={waitingCount} {...actions} />
        </section>}
      </>}
    </aside>
  );
}
