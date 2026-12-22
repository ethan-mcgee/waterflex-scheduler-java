"use client";

import Link from "next/link";
import { errorMessage } from "@/lib/contracts";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAbortOnUnmount } from "@/app/portal/useAbortOnUnmount";
import styles from "./calendar.module.css";
import { AppointmentCard } from "./AppointmentCard";
import { formatMinuteOfDay, formatTime, localDate, scheduleDay, timelineHours, visitsByCell, visitsKey } from "./calendarDay";
import { DayGrid, DriveNotice, HandCard, type DragItem } from "./DayGrid";
import type { MoveCheckResult } from "@/lib/contracts";
import { moveCheckStart, recordMoveCheck, requestMoveCheck } from "@/lib/moveCheck";
import { usePlacement, type PlacementSubject } from "./usePlacement";
import { usePlacementOverlay } from "./usePlacementOverlay";
import { useScheduleVersion } from "./useScheduleVersion";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { useJobOffers, type JobOffer } from "./useJobOffers";
import { useSaveNotice } from "./useSaveNotice";
import SaveToast from "./SaveToast";
import PlacementPanel from "./PlacementPanel";
import { saveGate } from "@/lib/placementRules";
import { enterConfirms, focusKind, undoPressed } from "@/lib/scheduleKeysCore";
import { useScheduleDrive } from "./useScheduleDrive";
import type { PlacementSaved } from "@/lib/contracts";
import type { ScheduleAbsence, ScheduleAppointment, ScheduleJob, ScheduleService, ScheduleTechnician } from "./types";
import { hasFilters, itemMatches, type CardFilters } from "@/lib/workOrdersDayCore";
import WorkOrderPanel from "./WorkOrderPanel";
import EditWorkOrderDialog from "./EditWorkOrderDialog";
import NewWorkOrderDialog, { type SavedWorkOrder } from "./NewWorkOrderDialog";
import { useNewWorkOrderOpener } from "./NewWorkOrderLauncher";
import { scheduleHref } from "./scheduleHref";

function formatWindow(appointment: ScheduleAppointment, timezone: string): string {
  return `${formatTime(appointment.windowStart, timezone)} - ${formatTime(
    appointment.windowEnd,
    timezone
  )}`;
}

function AppointmentPanel({
  appointment,
  timezone,
  onClose,
  onDeleted,
  onWorkOrderSaved,
  moveTargets,
  onCheckMove,
}: {
  appointment: ScheduleAppointment;
  timezone: string;
  onClose: () => void;
  onDeleted: () => void;
  onWorkOrderSaved: () => void;
  /** Technicians working that day who could take the appointment: the keyboard path to the same check as a drag. */
  moveTargets: Array<{ id: string; name: string }>;
  onCheckMove: (targetTechnicianId: string) => void;
}) {
  const [moveTarget, setMoveTarget] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  async function deleteAppointment() {
    const reason = window.prompt(`Reason for cancelling ${appointment.customerName}'s appointment:`);
    if (!reason?.trim()) return;

    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await fetch("/api/schedule/appointments", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: appointment.id, reason: reason.trim() }),
      });
      const result: unknown = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(errorMessage(result) || "Unable to delete appointment.");
      onDeleted();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Unable to delete appointment.");
      setDeleting(false);
    }
  }

  return (
    <div className={styles.panelBackdrop} role="presentation" onMouseDown={onClose}>
      <aside
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-detail-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className={styles.panelHeader}>
          <h2 id="schedule-detail-title">Appointment Details</h2>
          <button className={styles.close} type="button" aria-label="Close details" onClick={onClose}>
            ×
          </button>
        </div>
        <dl className={styles.detailList}>
          <dt>Customer</dt>
          <dd>{appointment.customerName}</dd>
          <dt>Technician</dt>
          <dd>{appointment.technicianName}</dd>
          <dt>Address</dt>
          <dd>{appointment.addressLine}</dd>
          <dt>Promised Arrival Window</dt>
          <dd>{formatWindow(appointment, timezone)}</dd>
          <dt>Planned Visit</dt>
          <dd>
            {formatTime(appointment.plannedStart, timezone)} - {formatTime(appointment.plannedEnd, timezone)}
          </dd>
          <dt>Appointment ID</dt>
          <dd>{appointment.id}</dd>
        </dl>
        <WorkOrderPanel key={appointment.jobId} jobId={appointment.jobId} workOrder={appointment.workOrder} codeOptions={null} onSaved={onWorkOrderSaved} />
        {moveTargets.length > 0 && (
          <form className={styles.moveCheck} onSubmit={(event) => { event.preventDefault(); if (moveTarget) onCheckMove(moveTarget); }}>
            <label>
              <span>Check a Move To</span>
              <select className={styles.select} value={moveTarget} onChange={(event) => setMoveTarget(event.target.value)}>
                <option value="">Choose a Technician</option>
                {moveTargets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
              </select>
            </label>
            <button className={styles.button} type="submit" disabled={!moveTarget}>Check Move</button>
            <span className={styles.subtle}>Checking saves nothing.</span>
          </form>
        )}
        <div className={styles.panelActions}>
          <Link className={styles.dispatchLink} href={`/work-orders/optimize?date=${appointment.date}`}>
            Optimize This Day
          </Link>
          <button className={styles.deleteButton} type="button" disabled={deleting} onClick={deleteAppointment}>
            {deleting ? "Deleting..." : "Delete Appointment"}
          </button>
        </div>
        {deleteError && <p className={styles.deleteError} role="alert">{deleteError}</p>}
      </aside>
    </div>
  );
}


export default function ScheduleView({
  metroId,
  monday,
  date,
  timezone,
  technicians,
  appointments,
  absences,
  jobs,
  services,
  placeJobId,
  startNew,
  accountsAvailable,
  version,
  filters,
  hiddenTechnicianIds,
  compact,
}: {
  metroId: string;
  /** The Monday of the day's week: places are found across the whole week, so a better day can be offered. */
  monday: string;
  /** The day on screen. */
  date: string;
  timezone: string;
  technicians: ScheduleTechnician[];
  appointments: ScheduleAppointment[];
  absences: ScheduleAbsence[];
  /** Jobs waiting for the calendar, and the services a new job can be for. */
  jobs: ScheduleJob[];
  services: ScheduleService[];
  /** A job to start placing when the page opens, from a "Place on Calendar" link. */
  placeJobId: string | null;
  /** Opens the new work order form when the page opens, from a `?new=1` link. */
  startNew: boolean;
  /** Whether the client has WaterFlex accounts to find a customer by. */
  accountsAvailable: boolean;
  /** The schedule's version when this page was rendered; a different one from the portal means it changed since. */
  version: string;
  /** The page's filters. They hide visits and waiting jobs from view; places are still worked out from every visit. */
  filters: CardFilters;
  /** Technicians taken off the calendar with the picker. */
  hiddenTechnicianIds: ReadonlySet<string>;
  /** Drawn in half the page, beside the map: the Unassigned column starts folded. */
  compact: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<ScheduleAppointment | null>(null);
  const [creating, setCreating] = useState(startNew);
  /** The waiting job whose work order is open in the edit window, over the placement it was opened from. */
  const [editing, setEditing] = useState<ScheduleJob | null>(null);
  // Either window over the schedule takes the keys and clicks the calendar would otherwise act on.
  const overWindow = creating || editing !== null;
  /** Closes the new work order form; a `?new=1` link that opened it is dropped, so a reload does not open it again. */
  const closeNew = () => {
    setCreating(false);
    const url = new URL(window.location.href);
    if (!url.searchParams.has("new")) return;
    url.searchParams.delete("new");
    window.history.replaceState(null, "", url);
  };
  // The day on screen. The time axis covers only its shifts; placement times this day's stops first.
  const shown = useMemo(() => [date], [date]);
  const visibleTechnicians = technicians.filter(technician => !hiddenTechnicianIds.has(technician.id));
  const filtering = hasFilters(filters);
  const shows = (appointment: ScheduleAppointment) => !filtering
    || itemMatches(appointment, filters);
  const shownJobs = filtering ? jobs.filter(job => itemMatches({ ...job, status: null }, filters)) : jobs;
  const { timelineStart, timelineEnd } = timelineHours(technicians, date);
  const byCell = useMemo(() => visitsByCell(appointments), [appointments]);

  // The day view's drive times, asked again whenever the day's visits move.
  const driveVersion = useMemo(() => visitsKey(appointments, date), [appointments, date]);
  const drive = useScheduleDrive(metroId, date, true, driveVersion);

  const [check, setCheck] = useState<MoveCheck | null>(null);
  const checkCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const recorded = useRef(0);

  const takes = useCallback((technicianId: string, date: string) => {
    const technician = technicians.find(item => item.id === technicianId);
    const day = technician?.days[date];
    return day !== undefined && day.member && day.available;
  }, [technicians]);

  /** The form closed having changed the schedule's waiting jobs: they are read again. */
  const taken = () => {
    closeNew();
    router.refresh();
  };
  /** The note in the corner after a save, and the undo it offers by its button and by Ctrl+Z. */
  const notice = useSaveNotice(metroId, useCallback(() => { router.refresh(); }, [router]));
  /** The booking service's recommended times for the waiting job being placed; booking one opens its day. */
  const { offers: jobOffers, now: offersNow, open: openOffers, search: searchOffers, book: bookOffer, release: releaseOffers } =
    useJobOffers();
  const onSaved = (result: PlacementSaved, subject: PlacementSubject) => {
    // Placed by hand: the times the booking service held for it are given back.
    if (subject.kind === "job") releaseOffers();
    notice.saved(result, subject);
  };
  const places = usePlacement(metroId, monday, shown, onSaved);
  const { placement, start: startPlacement, refresh: refreshPlacement, unchoose, acknowledgeSameDay, cancel: cancelPlacement, save } = places;
  const opened = useRef(false);

  /**
   * Starts placing a waiting job: the booking service's recommended times, and the places a drag onto a technician can
   * land, with nothing chosen until a time is booked or the job is dropped.
   */
  const placeJob = (subject: Extract<PlacementSubject, { kind: "job" }>) => {
    notice.dismiss();
    startPlacement(subject);
    openOffers(subject.id);
  };

  /**
   * A recommended time was booked: the placement closes, and the calendar opens the booked day with the visit on it.
   * A job just taken in by the new work order form is not in the list yet, so the form names its customer.
   */
  const afterBooking = ({ jobId, offer }: { jobId: string; offer: JobOffer }, customerName?: string) => {
    const name = customerName ?? jobs.find(item => item.id === jobId)?.customerName;
    const visit = name === undefined ? "The appointment" : `${name}'s appointment`;
    cancelPlacement();
    const day = localDate(offer.date).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    notice.announce(`${visit} has been booked for ${day}.`);
    if (offer.date !== date) goToDay(offer.date);
    else router.refresh();
  };

  // A "Place on Calendar" link opens the page with that job being placed.
  useEffect(() => {
    if (opened.current || placeJobId === null) return;
    opened.current = true;
    const job = jobs.find(item => item.id === placeJobId);
    if (job?.located) {
      startPlacement({ kind: "job", id: job.id, label: `${job.customerName}, ${job.serviceName}`, customerName: job.customerName });
      openOffers(job.id);
    }
  }, [jobs, openOffers, placeJobId, startPlacement]);

  const subjectOf = useCallback((item: DragItem): PlacementSubject => item.kind === "job"
    ? { kind: "job", id: item.job.id, label: `${item.job.customerName}, ${item.job.serviceName}`, customerName: item.job.customerName }
    : { kind: "appointment", id: item.appointment.id, label: `${item.appointment.customerName}, ${item.appointment.serviceName}`,
      customerName: item.appointment.customerName }, []);

  /** What picking the chosen place up again drags: the same appointment or job, so its answer is reused. */
  const subjectItem: DragItem | null = (() => {
    if (placement === null) return null;
    const { subject } = placement;
    if (subject.kind === "appointment") {
      const appointment = appointments.find(item => item.id === subject.id);
      return appointment === undefined ? null : { kind: "appointment", appointment };
    }
    const job = jobs.find(item => item.id === subject.id);
    return job === undefined ? null : { kind: "job", job };
  })();
  const openSubjectDetails = subjectItem?.kind === "appointment" ? () => { if (subjectItem.kind === "appointment") setSelected(subjectItem.appointment); } : null;
  const { today, drag, press, clickSuppressed, cardDrag, dropState, overlay, ifSaved, placeOptions, chosenVerdict, pickedHome, holding, holds } = usePlacementOverlay({
    places, technicians, appointments, timezone, drive, subjectItem, subjectOf, onDetails: openSubjectDetails,
    onStart: item => {
      notice.dismiss();
      if (item.kind === "job") openOffers(item.job.id);
      else releaseOffers();
    },
  });

  /** Asks whether the day still works with the move. A newer check replaces an older one still waiting. */
  const runCheck = useCallback((appointment: ScheduleAppointment, targetTechnicianId: string, started: number) => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const id = ++checkCount.current;
    const targetName = technicians.find(item => item.id === targetTechnicianId)?.name ?? targetTechnicianId;
    const base = { id, appointment, targetTechnicianId, targetName, started };
    setCheck({ ...base, state: "checking" });
    requestMoveCheck({ metroId, serviceDate: appointment.date, appointmentId: appointment.id, targetTechnicianId }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setCheck({ ...base, state: "done", result }); })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setCheck({ ...base, state: "error", message: error instanceof Error ? error.message : "The move could not be checked. Try again." });
      });
  }, [metroId, technicians]);

  // The timing ends once the answer is on screen: two animation frames after React commits it, the frame is painted.
  useEffect(() => {
    if (check === null || check.state === "checking" || recorded.current === check.id) return;
    recorded.current = check.id;
    const detail = { outcome: check.state === "done" ? check.result.outcome : "ERROR" as const,
      appointmentId: check.appointment.id, targetTechnicianId: check.targetTechnicianId };
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => recordMoveCheck(check.started, detail)); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [check]);

  useAbortOnUnmount(useCallback(() => inFlight.current?.abort(), []));

  // Another dispatcher, a booking or the overnight run changed the schedule: the page reloads its visits and asks the
  // open placement's places again, without a note: the cards themselves move. A drag or a save in progress holds the
  // checks; the change is applied when it ends.
  const busy = drag !== null || (placement !== null && placement.status === "ready" && placement.saving) || notice.undoing;
  useLiveHold(busy);
  useScheduleVersion(metroId, monday, version, () => {
    if (busy) return;
    router.refresh();
    refreshPlacement();
  });

  const saving = placement !== null && placement.status === "ready" && placement.saving;
  const shownDrives = drive.status !== "ready" ? undefined : drive.visits;
  // What is drawn: the filters hide visits from view only. The visit being placed stays, so its place can be seen.
  const drawn = (cells: Map<string, ScheduleAppointment[]>) => !filtering ? cells : new Map([...cells].map(([key, entries]) =>
    [key, entries.filter(item => shows(item) || item.id === placement?.subject.id)]));
  const drawnByCell = drawn(byCell);

  /**
   * What a move says over the calendar, only when there is something to say: its places could not be found, it was
   * dropped where no start fits, nothing fits this week, the schedule changed under it, or the day's stops could not be
   * timed. A job says these in its column.
   */
  const moveStatus: { text: string; alert: boolean; notice: boolean } | null = (() => {
    if (placement === null || placement.subject.kind !== "appointment") return null;
    if (placement.status === "error") return { text: placement.message, alert: true, notice: false };
    if (placement.status !== "ready") return null;
    // A drop where no start fits draws no preview to hang its reason on, so the reason is said here.
    if (placement.chosen !== null && placement.chosen.plannedStart === null && chosenVerdict?.kind === "CANNOT_HOLD")
      return { text: `${chosenVerdict.reason} It can be dropped here, but not saved.`, alert: true, notice: false };
    if (placement.notice !== null) return { text: placement.notice, alert: false, notice: true };
    if (placement.timingError !== null) return { text: `This day's visits show their booked times: ${placement.timingError}`, alert: false, notice: false };
    if (placeOptions.length === 0 && placement.chosen === null)
      return { text: "Nothing fits this week without breaking an arrival window, a shift or the paid limit. Try another week.", alert: false, notice: false };
    return null;
  })();

  /** Ends the placement: the subject's places and preview go, and every visit is drawn as booked. */
  const deselect = () => { releaseOffers(); cancelPlacement(); };
  /**
   * A click on empty calendar space lets go of the subject, but never of a place picked and not yet saved: a moved
   * visit is put back first, a job's pick is cancelled.
   */
  const placingAtFirstClick = useRef(false);
  const emptyClick = (detail: number) => {
    // Whether something was being placed when a run of clicks began: a double click then only lets go of it.
    if (detail <= 1) placingAtFirstClick.current = placement !== null;
    if (placement === null || (placement.chosen !== null && !pickedHome) || saving) return;
    deselect();
  };

  /** Opens the new work order form: from the title row, or a double click on open time. A moved visit's pick waits on it. */
  const openNew = () => {
    if (holding) return;
    if (placement !== null) deselect();
    notice.dismiss();
    setSelected(null);
    setCreating(true);
  };
  useNewWorkOrderOpener(openNew, holding);
  /**
   * A double click on open time opens an empty form, never prefilled with that technician or time: the booking service
   * finds the times. While anything is being placed it does nothing, so a click there still only lets go of it.
   */
  const emptyDoubleClick = () => {
    if (placingAtFirstClick.current || placement !== null || drag !== null || overWindow || selected !== null) return;
    openNew();
  };

  // Escape lets go of the subject at any time, picked place and all, unless a save is on its way or a dialog over the
  // schedule (the visit's details, the new or edit work order window) takes the key itself.
  const escapes = placement !== null && !saving && selected === null && !overWindow;
  useEffect(() => {
    if (!escapes) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      releaseOffers();
      cancelPlacement();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancelPlacement, escapes, releaseOffers]);

  // Enter saves the place picked for the subject, but only one that breaks no policy: a changed promise or a place on
  // today's route is saved by a click on Save after its box is ticked. Ctrl+Z (Cmd+Z) undoes the last save, after its
  // note has gone too, while nothing else is being placed. Neither key is taken from a text field or a dialog.
  // While a place is picked, Enter on the schedule is this shortcut's alone: one that may not save does nothing, rather
  // than clicking the focused card or place again and letting go of the pick.
  const enterHeld = placement !== null && placement.status === "ready" && placement.chosen !== null && drag === null
    && selected === null && !overWindow;
  const picked = placement !== null && placement.status === "ready" ? placement.chosen : null;
  const enterSaves = enterHeld && placement !== null && placement.status === "ready" && picked !== null && saveGate({ verdict: chosenVerdict,
    plannedStart: picked.plannedStart, onToday: picked.spot.serviceDate === today, acknowledged: placement.acknowledged,
    sameDayAcknowledged: placement.sameDayAcknowledged, saving: placement.saving }).byEnter;
  const undoesByKey = placement === null && drag === null && selected === null && !overWindow && notice.canUndo;
  const { undo: undoLastSave } = notice;
  useEffect(() => {
    if (!enterHeld && !undoesByKey) return;
    const onKey = (event: KeyboardEvent) => {
      const active = document.activeElement;
      const focus = focusKind(active instanceof HTMLElement ? active : null);
      if (enterHeld && enterConfirms(event, focus)) {
        // Taken before the focused place or card would be clicked again by the same key.
        event.preventDefault();
        if (enterSaves) save();
      } else if (undoesByKey && undoPressed(event, focus)) {
        event.preventDefault();
        undoLastSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enterHeld, enterSaves, save, undoLastSave, undoesByKey]);

  /**
   * A click on a visit starts moving it: one request for every place it could go this week, the same one a drag makes,
   * so the best places are listed at once. Nothing moves until a place is picked; its details are a click away.
   */
  const openAppointment = (appointment: ScheduleAppointment) => {
    // The moved visit's old slot puts it back there, letting go of the place picked; nothing else is asked.
    if (placement !== null && placement.subject.id === appointment.id && placement.chosen !== null) {
      if (!saving) unchoose();
      return;
    }
    if (holds(appointment.id)) return;
    notice.dismiss();
    releaseOffers();
    startPlacement({ kind: "appointment", id: appointment.id, label: `${appointment.customerName}, ${appointment.serviceName}`,
      customerName: appointment.customerName });
  };

  /** Opens another day in the same view, for a place picked on a day that is not on screen. */
  function goToDay(nextDate: string) {
    router.push(scheduleHref({ metroId, view: compact ? "dual" : "day", date: nextDate }));
  }

  return (
    <div className={styles.wrap} data-dragging={drag !== null ? "true" : undefined}>
      {check !== null && <MoveCheckBanner check={check} onDismiss={() => { inFlight.current?.abort(); setCheck(null); }} />}

      <div className={styles.scheduleBody}>
      <PlacementPanel jobs={shownJobs} waitingCount={jobs.length} view={compact ? "dual" : "day"} placement={placement?.subject.kind === "job" ? placement : null} timezone={timezone}
        onPlaceJob={subject => { if (subject.kind === "job" && !holding) placeJob(subject); }}
        onPressJob={(job, event) => { if (!holding) press({ kind: "job", job }, event); }} clickSuppressed={clickSuppressed}
        onAcknowledgeSameDay={acknowledgeSameDay} onSave={save} onCancel={deselect}
        placingJob={placement?.subject.kind === "job" ? jobs.find(job => job.id === placement.subject.id) ?? null : null}
        onEditWorkOrder={setEditing}
        offers={jobOffers} offersNow={offersNow} onBookOffer={offerId => { void bookOffer(offerId).then(booked => { if (booked === null) return; afterBooking(booked); }); }} onSearchOffers={searchOffers} />
      <div className={styles.scheduleMain}>
      {technicians.length === 0 ? (
        <div className={styles.empty}>No active technicians are configured.</div>
      ) : (
        <>
          <DayGrid date={date} technicians={visibleTechnicians} byCell={drawnByCell} absences={absences} timelineStart={timelineStart}
            timelineEnd={timelineEnd} timezone={timezone} onSelect={openAppointment} drag={cardDrag} dropState={dropState} overlay={overlay} drive={drive} visitDrives={shownDrives} ifSaved={ifSaved} onEmptyClick={emptyClick}
            onEmptyDoubleClick={emptyDoubleClick} />
          <div className={styles.calendarNotes}>
            {moveStatus !== null && <p className={styles.calendarNote} role={moveStatus.alert ? "alert" : "status"} data-move-status
              data-placement-notice={moveStatus.notice ? "true" : undefined}>{moveStatus.text}</p>}
            <DriveNotice drive={drive} technicians={technicians} />
          </div>
          <div className={styles.agenda} aria-label="Daily schedule agenda">
            {shown.map((day) => {
              const entries = visibleTechnicians.flatMap(
                (technician) => drawnByCell.get(`${technician.id}:${day}`) ?? []
              );
              const dayAbsences = absences.filter((absence) => absence.date === day && visibleTechnicians.some((tech) => tech.id === absence.technicianId && scheduleDay(tech, day).member));
              return (
                <section className={styles.agendaDay} key={day}>
                  <h2>{localDate(day).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</h2>
                  {dayAbsences.map((absence) => <div key={`${absence.technicianId}-${absence.startMin}`} className={styles.subtle}>
                    {technicians.find((tech) => tech.id === absence.technicianId)?.name}: approved time off {formatMinuteOfDay(absence.startMin)} to {formatMinuteOfDay(absence.endMin)}. Working intervals are split around this block.
                  </div>)}
                  {entries.length === 0 ? (
                    <div className={styles.subtle}>{visibleTechnicians.every(technician => !scheduleDay(technician, day).member) ? "No technicians assigned to this metro." : visibleTechnicians.every(technician => !scheduleDay(technician, day).available) ? "Off shift." : "No visits scheduled."}</div>
                  ) : (
                    entries.map((appointment) => (
                      <AppointmentCard
                        key={appointment.id}
                        appointment={appointment}
                        timezone={timezone}
                        onSelect={setSelected}
                      />
                    ))
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
      </div>
      </div>
      <SaveToast toast={notice.toast} undoable={notice.toastUndoable} undoing={notice.undoing} onUndo={notice.undo} onClose={notice.dismiss} />
      {editing !== null && <EditWorkOrderDialog job={editing} services={services} onClose={() => setEditing(null)}
        onSaved={timingChanged => {
          const jobId = editing.id;
          setEditing(null);
          router.refresh();
          refreshPlacement();
          // New codes or a new time change how long the visit is, so the times held for the old length are found again.
          if (timingChanged && jobOffers !== null && jobOffers.jobId === jobId) searchOffers(jobId);
        }} />}
      {creating && <NewWorkOrderDialog services={services} accountsAvailable={accountsAvailable} timezone={timezone}
        offers={jobOffers} offersNow={offersNow} onSearch={searchOffers} onBook={bookOffer} onRelease={releaseOffers} onClose={closeNew}
        onFollowUp={customerName => { taken(); notice.announce(`${customerName}'s work order has been sent to follow-up.`); }}
        onBooked={(saved, offer) => { closeNew(); afterBooking({ jobId: saved.jobId, offer }, saved.customerName); }}
        onPlaceMyself={saved => {
          // The job goes to the Unassigned column to be placed as any waiting job is, with the times the form holds.
          taken();
          placeJob({ kind: "job", id: saved.jobId, label: saved.label, customerName: saved.customerName });
        }}
        onKept={(saved: SavedWorkOrder) => { taken(); notice.announce(`${saved.customerName}'s work order is waiting in Unassigned.`); }}
        onDiscarded={(saved: SavedWorkOrder) => { taken(); notice.announce(`${saved.customerName}'s work order was discarded.`); }} />}
      {selected && (
        <AppointmentPanel
          appointment={appointments.find(item => item.id === selected.id) ?? selected}
          timezone={timezone}
          onClose={() => setSelected(null)}
          onDeleted={() => {
            setSelected(null);
            router.refresh();
          }}
          onWorkOrderSaved={() => { router.refresh(); }}
          moveTargets={technicians.filter(item => item.id !== selected.technicianId && takes(item.id, selected.date))
            .map(item => ({ id: item.id, name: item.name }))}
          onCheckMove={(targetTechnicianId) => {
            const appointment = selected;
            setSelected(null);
            runCheck(appointment, targetTechnicianId, moveCheckStart());
          }}
        />
      )}
      {drag !== null && <HandCard item={drag.item} x={drag.x} y={drag.y} grip={drag.grip} />}
    </div>
  );
}

type MoveCheck = { id: number; appointment: ScheduleAppointment; targetTechnicianId: string; targetName: string; started: number }
  & ({ state: "checking" } | { state: "done"; result: MoveCheckResult } | { state: "error"; message: string });

const OUTCOME_LABEL: Record<MoveCheckResult["outcome"], string> = { FEASIBLE: "Feasible", NOT_FEASIBLE: "Not Feasible", NOT_CHECKED: "Not Checked" };

/** The answer to the last move check. The card stays where it was: a check never saves the move. */
function MoveCheckBanner({ check, onDismiss }: { check: MoveCheck; onDismiss: () => void }) {
  const who = `${check.appointment.customerName} on ${check.targetName}'s route`;
  const outcomeClass = check.state === "done"
    ? check.result.outcome === "FEASIBLE" ? styles.moveFeasible : styles.moveNotFeasible
    : check.state === "error" ? styles.moveNotFeasible : "";
  return (
    <div className={`${styles.moveBanner} ${outcomeClass}`} data-move-check={check.state === "done" ? check.result.outcome : check.state.toUpperCase()}
      role={check.state === "error" ? "alert" : "status"} aria-live="polite">
      <span>
        {check.state === "checking" && `Checking ${who}...`}
        {check.state === "done" && `${OUTCOME_LABEL[check.result.outcome]}: ${who}. ${check.result.message} Nothing was saved.`}
        {check.state === "error" && `Could not check ${who}: ${check.message}`}
      </span>
      <button className={styles.button} type="button" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
