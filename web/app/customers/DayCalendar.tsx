"use client";

import { Fragment, useCallback, useEffect, useId, useState, type CSSProperties } from "react";
import { CARD_INSET_PX, cardLayout, minCardPx } from "@/lib/calendarFitCore";
import { errorMessage, readResponse } from "@/lib/contracts";
import { customerDay, type CustomerDay } from "@/lib/customerContracts";
import { hoursOf, hourText, minuteText, type Span } from "@/lib/dayColumnsCore";
import { laneLayout } from "@/lib/scheduleLanes";
import { hourMarks } from "@/lib/timeAxisCore";
import { useLiveHint } from "@/app/portal/LiveChanges";
import { laneStyle } from "@/app/work-orders/schedule/AppointmentCard";
import { TechnicianHead, VisitLines } from "@/app/work-orders/schedule/CalendarParts";
import { DaySteps } from "@/app/work-orders/schedule/DayStepper";
import { customerApi } from "./browser";
import calendar from "@/app/work-orders/schedule/calendar.module.css";
import styles from "./customers.module.css";

const TOPICS = ["schedule", "roster", "time_off", "branches", "reason_codes"] as const;
export type LoadedDay = { date: string; day: CustomerDay } | { date: string; error: string };

/** The day of the schedule nearest the customer, read again whenever that schedule changes. Null until the first answer. */
export function useCustomerDay(accountNumber: string, date: string): LoadedDay | null {
  const [loaded, setLoaded] = useState<LoadedDay | null>(null);
  const [asked, setAsked] = useState(0);
  useLiveHint(TOPICS, useCallback(() => setAsked(count => count + 1), []));
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${customerApi(accountNumber, "day")}?date=${date}`, { signal: controller.signal }).then(response => readResponse(response, customerDay))
      .then(day => { if (!controller.signal.aborted) setLoaded({ date, day }); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setLoaded({ date, error: errorMessage(cause, "The schedule could not be read. Try another day, or close this window and try again.") }); });
    return () => controller.abort();
  }, [accountNumber, date, asked]);
  return loaded;
}

/** An offered time on the day shown. */
export interface TimeSlot extends Span { offerId: string; /** "9:00 - 11:00 AM". */ time: string; /** The day and time in full, for a screen reader. */ name: string; /** What is left of its hold, "4:59"; null once it ran out. */ held: string | null }

/** The times the booking service offered, on the calendar: which are on this day, the one chosen, and choosing one. */
export interface TimeSlots { slots: readonly TimeSlot[]; picked: string | null; locked: boolean; onPick: (offerId: string) => void }

/** A day's hours share this height, so the whole day fits the window; a longer day keeps hours that can be read. */
const DAY_PX = 414, MIN_HOUR = 34;
const AXIS = "52px", TIMES = "132px", COLUMN = "minmax(104px, 1fr)";

/**
 * A small version of the Schedule: the day's technicians in columns with their visits, drawn by the Schedule's own
 * parts, and nothing to drag or edit. Offered times have a column of their own, since the booking service does not say
 * whose route each is on; the one chosen is marked across every technician.
 */
export function DayCalendar({ date, loaded, timezone, times, onDate }: { date: string; loaded: LoadedDay | null; timezone: string; times: TimeSlots | null; onDate: (date: string) => void }) {
  const name = useId();
  const current = loaded !== null && loaded.date === date ? loaded : null;
  const day = current !== null && "day" in current ? current.day : null;
  const slots = times?.slots ?? [], chosen = slots.find(item => item.offerId === times?.picked) ?? null;
  const hours = hoursOf([...(day === null ? [] : [...day.visits, ...day.technicians.flatMap(technician => technician.shift ?? [])]), ...slots]);
  const from = hours.from * 60, to = hours.to * 60, hourPx = Math.max(MIN_HOUR, Math.floor(DAY_PX / (hours.to - hours.from))), height = (hours.to - hours.from) * hourPx;
  /** A span's place in its column, less the gap a card leaves around itself. */
  const place = ({ startMin, endMin }: Span, inset = 0) => { const top = (Math.max(startMin, from) - from) / 60 * hourPx + inset; return { top, height: Math.max(0, (Math.min(endMin, to) - from) / 60 * hourPx - top - inset) }; };
  const lanes = laneLayout(slots.map(item => { const box = place(item, CARD_INSET_PX); return { id: item.offerId, top: box.top, bottom: box.top + box.height }; }));
  const lines = Array.from({ length: hours.to - hours.from - 1 }, (_, index) => <span key={index} className={calendar.hourLine} style={{ top: (index + 1) * hourPx }} aria-hidden="true" />);
  const technicians = day?.technicians ?? [];
  return <section className={styles.day} aria-label="Schedule" data-day={date} data-day-ready={day !== null}>
    <div className={styles.dayHead}><DaySteps date={date} timezone={timezone} onDate={onDate} level="h3" />{day !== null && <span className={styles.quiet}>{day.metro.name}</span>}</div>
    {day === null || (technicians.length === 0 && times === null) ? <p className={styles.dayNote} role="status">{day !== null ? `No technician works from ${day.metro.name} on this day.` : current !== null && "error" in current ? current.error : "Loading the day..."}</p>
      : <div className={`${calendar.dayGrid} ${styles.dayGrid}`} style={{ gridTemplateColumns: [AXIS, ...(times === null ? [] : [TIMES]), ...technicians.map(() => COLUMN)].join(" ") }}>
        <div className={calendar.dayCorner} aria-hidden="true" />
        {times !== null && <div className={`${calendar.dayColumnHeader} ${styles.timesHead}`}>Open Times</div>}
        {technicians.map((technician, index) => <TechnicianHead key={technician.id} id={technician.id} technician={technician} closed={technician.shift === null} last={index === technicians.length - 1} />)}
        <div className={calendar.timeAxis} style={{ height }} aria-hidden="true">{hourMarks(from, to, hourPx).map(mark => <Fragment key={mark.minute}>
          {mark.tick && <span className={calendar.hourTick} style={{ top: mark.top }} />}<span className={calendar.timeLabel} style={{ top: mark.top }} data-placement={mark.placement}>{hourText(mark.minute / 60)}</span></Fragment>)}</div>
        {times !== null && <fieldset className={`${calendar.cell} ${styles.times}`} style={{ height }} disabled={times.locked} aria-label="Open times">{lines}
          {slots.length === 0 && <p>No open time on this day</p>}
          {slots.map(item => <label key={item.offerId} className={styles.slot} style={{ ...place(item, CARD_INSET_PX), ...laneStyle(lanes.get(item.offerId)) }} data-offer={item.offerId} data-expired={item.held === null || undefined}>
            <input type="radio" name={name} aria-label={item.name} checked={times.picked === item.offerId} disabled={item.held === null} onChange={() => times.onPick(item.offerId)} />
            <strong>{item.time}</strong><small>{item.held === null ? "Expired" : `Held for ${item.held}`}</small></label>)}
        </fieldset>}
        {technicians.map((technician, index) => <div key={technician.id} className={`${calendar.cell} ${technician.shift === null ? calendar.closedCell : ""} ${index === technicians.length - 1 ? calendar.lastColumn : ""}`} style={{ height }} data-day-technician={technician.name}>
          {technician.shift === null ? <span className={calendar.closedLabel}>Not working</span> : <div className={calendar.shiftBand} style={place(technician.shift)} aria-label={`${technician.name} shift ${minuteText(technician.shift.startMin)} to ${minuteText(technician.shift.endMin)}`} />}
          {lines}
          {day.absences.filter(absence => absence.technicianId === technician.id).map(absence => <div key={absence.startMin} className={calendar.absenceBand} style={place(absence)}>Time Off {minuteText(absence.startMin)} to {minuteText(absence.endMin)}</div>)}
          {chosen !== null && <span className={styles.chosenTime} style={place(chosen)} data-offer-band />}
          {day.visits.filter(visit => visit.technicianId === technician.id).map(visit => { const box = place(visit, CARD_INSET_PX), tall = Math.max(minCardPx(hourPx), box.height);
            const look: CSSProperties & Record<"--svc", string> = { top: box.top, height: tall, "--svc": visit.color, color: visit.text };
            return <div key={visit.id} className={`${calendar.card} ${calendar.visitBlock} ${calendar.timelineCard} ${styles.lookOnly}`} style={look} title={`${visit.time}, ${visit.customerName}, ${visit.label}`} data-day-visit={visit.id}><VisitLines visit={visit} layout={cardLayout(tall, 1)} /></div>; })}
        </div>)}
      </div>}
  </section>;
}
