"use client";

import { useCallback, useEffect, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { GripVertical } from "lucide-react";
import { errorMessage, readResponse } from "@/lib/contracts";
import { customerDay, type CustomerDay } from "@/lib/customerContracts";
import { timelineHours, visitsByCell } from "@/app/work-orders/schedule/calendarDay";
import { DayGrid, DriveNotice, type DragJob } from "@/app/work-orders/schedule/DayGrid";
import { DaySteps } from "@/app/work-orders/schedule/DayStepper";
import type { usePlacementOverlay } from "@/app/work-orders/schedule/usePlacementOverlay";
import type { DriveState } from "@/app/work-orders/schedule/useScheduleDrive";
import { useScheduleVersion } from "@/app/work-orders/schedule/useScheduleVersion";
import { customerApi } from "./browser";
import styles from "./customers.module.css";

export type LoadedDay = { date: string; day: CustomerDay } | { date: string; error: string };

/** The day of the schedule nearest the customer, and a way to read it again. Null until the first answer. */
export function useCustomerDay(accountNumber: string, date: string): { loaded: LoadedDay | null; reload: () => void } {
  const [loaded, setLoaded] = useState<LoadedDay | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${customerApi(accountNumber, "day")}?date=${date}`, { signal: controller.signal }).then(response => readResponse(response, customerDay))
      .then(day => { if (!controller.signal.aborted) setLoaded({ date, day }); })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        const error = errorMessage(cause, "The schedule could not be read. Try another day, or close this window and try again.");
        // A day already on screen stays when reading it again fails: it is asked for once more at the next check.
        setLoaded(current => current !== null && current.date === date && "day" in current ? current : { date, error });
      });
    return () => controller.abort();
  }, [accountNumber, date, asked]);
  return { loaded, reload: useCallback(() => setAsked(count => count + 1), []) };
}

/** Tells the window when the week it shows changed elsewhere. It is drawn with a loaded day, whose version it compares, and draws nothing itself. */
function DayWatch({ day, monday, onChange }: { day: CustomerDay; monday: string; onChange: () => void }) {
  useScheduleVersion(day.metro.id, monday, day.version, onChange);
  return null;
}

/** The narrowest a technician's column gets in the window, where a card still says who and when: with more than fit, they scroll. */
const COLUMN_PX = 104;

/**
 * The day of the Schedule a work order is placed on, drawn by the Schedule's own grid: every visit with its drive, the
 * lunches and time off, the striped places the work order could go, and the place picked. It goes back no further than the
 * `earliest` day that can be booked, and `card` is the work order to drag from its head. Only the work order moves:
 * other customers' visits are looked at, never picked up. While something is saving (`locked`) nothing on it can be used.
 */
export function DayCalendar({ date, monday, loaded, timezone, drive, overlay, locked, timingError, earliest, card, onDate, onChange }: {
  date: string; monday: string; loaded: LoadedDay | null; timezone: string; drive: DriveState; overlay: ReturnType<typeof usePlacementOverlay>; locked: boolean;
  /** Why the day's visits could not be timed around the work order, when they could not. */
  timingError: string | null;
  earliest: string; card: ReactNode;
  onDate: (date: string) => void; onChange: () => void;
}) {
  const current = loaded !== null && loaded.date === date ? loaded : null;
  const day = current !== null && "day" in current ? current.day : null;
  return <section className={styles.day} aria-label="Schedule" data-day={date} data-day-ready={day !== null} inert={locked}>
    <div className={styles.dayHead}><DaySteps date={date} timezone={timezone} onDate={onDate} level="h3" earliest={earliest} />{card}{day !== null && <span className={styles.quiet}>{day.metro.name}</span>}</div>
    {day === null || day.technicians.length === 0 ? <p className={styles.dayNote} role="status">{day !== null ? `No technician works from ${day.metro.name} on this day.` : current !== null && "error" in current ? current.error : "Loading the day..."}</p>
      : <>
        <DayGrid date={date} technicians={day.technicians} byCell={visitsByCell(day.appointments)} absences={day.absences} {...timelineHours(day.technicians, date)} timezone={timezone} onSelect={null}
          drag={overlay.cardDrag} dropState={overlay.dropState} overlay={overlay.overlay} drive={drive} visitDrives={drive.status === "ready" ? drive.visits : undefined} ifSaved={overlay.ifSaved} minColumnPx={COLUMN_PX} />
        <div className={styles.dayNotes}>
          {timingError !== null && <p role="status">This day&apos;s visits show their booked times: {timingError}</p>}
          <DriveNotice drive={drive} technicians={day.technicians} />
        </div>
      </>}
    {day !== null && <DayWatch day={day} monday={monday} onChange={onChange} />}
  </section>;
}

/** The work order waiting to be placed, in its category's color, as its visit will be: dragged from here onto a technician. */
export function PlacingCard({ job, onPress }: { job: DragJob; onPress: (event: ReactPointerEvent) => void }) {
  const tint: CSSProperties & Record<"--svc", string> = { "--svc": job.serviceColor.color, color: job.serviceColor.text };
  return <div className={styles.placingCard} style={tint} onPointerDown={onPress} title="Drag onto a technician" data-placing-card={job.id}>
    <GripVertical size={14} aria-hidden /><span><strong>{job.customerName}</strong><small>{job.serviceName}, {job.shownMin} min</small></span>
  </div>;
}
