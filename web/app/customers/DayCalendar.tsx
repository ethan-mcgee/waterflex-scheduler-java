"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { errorMessage, readResponse } from "@/lib/contracts";
import { customerDay, type CustomerDay } from "@/lib/customerContracts";
import { addCalendarDays } from "@/lib/date";
import { hoursOf, hourText, minuteText, placeSpan, type Span } from "@/lib/dayColumnsCore";
import { useLiveHint } from "@/app/portal/LiveChanges";
import { dayHeading } from "@/app/work-orders/schedule/DayStepper";
import { customerApi } from "./browser";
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

/** A visit's place in its column, in its category's color, as the Schedule draws it. */
const visitStyle = (visit: CustomerDay["visits"][number], hours: ReturnType<typeof hoursOf>): CSSProperties & Record<"--svc", string> => ({ ...placeSpan(visit, hours), "--svc": visit.color, color: visit.text });

/** The day's technicians in columns with their visits, only to look at, and the window of the time picked across them. */
export function DayCalendar({ date, loaded, today, offer, onDate }: { date: string; loaded: LoadedDay | null; today: string; offer: Span | null; onDate: (date: string) => void }) {
  const current = loaded !== null && loaded.date === date ? loaded : null;
  const day = current !== null && "day" in current ? current.day : null;
  const hours = hoursOf([...(day === null ? [] : [...day.visits, ...day.technicians.flatMap(technician => technician.shift ?? [])]), ...(offer === null ? [] : [offer])]);
  const marks = Array.from({ length: hours.to - hours.from }, (_, index) => hours.from + index);
  const sizes: CSSProperties & Record<"--hours" | "--columns", number> = { "--hours": marks.length, "--columns": day === null ? 0 : day.technicians.length };
  return <section className={styles.day} aria-label="Schedule" data-day={date} data-day-ready={day !== null}>
    <div className={styles.dayHead}>
      <button type="button" className={styles.iconButton} aria-label="Previous day" onClick={() => onDate(addCalendarDays(date, -1))}><ChevronLeft size={16} aria-hidden /></button>
      <h3>{dayHeading(date)}</h3>
      <button type="button" className={styles.iconButton} aria-label="Next day" onClick={() => onDate(addCalendarDays(date, 1))}><ChevronRight size={16} aria-hidden /></button>
      {date !== today && <button type="button" className={styles.addLine} onClick={() => onDate(today)}>Today</button>}
      {day !== null && <span className={styles.quiet}>{day.metro.name}</span>}
    </div>
    {day === null ? <p className={styles.dayNote} role="status">{current !== null && "error" in current ? current.error : "Loading the day..."}</p>
      : day.technicians.length === 0 ? <p className={styles.dayNote}>No technician works from {day.metro.name} on this day.</p>
        : <div className={styles.dayGrid} style={sizes}>
          <div className={styles.dayHours} aria-hidden>{marks.map(hour => <span key={hour}>{hourText(hour)}</span>)}</div>
          {day.technicians.map(technician => <div key={technician.id} className={styles.dayColumn} data-day-technician={technician.name}>
            <h4 style={{ borderTopColor: technician.color }}>{technician.name}</h4>
            <div className={styles.dayTrack}>
              {technician.shift === null ? <p className={styles.dayOff}>Not Working</p> : <>
                <span className={styles.dayClosed} style={placeSpan({ startMin: hours.from * 60, endMin: technician.shift.startMin }, hours)} />
                <span className={styles.dayClosed} style={placeSpan({ startMin: technician.shift.endMin, endMin: hours.to * 60 }, hours)} /></>}
              {day.absences.filter(absence => absence.technicianId === technician.id).map(absence => <span key={absence.startMin} className={styles.dayClosed}
                style={placeSpan({ startMin: Math.max(absence.startMin, hours.from * 60), endMin: Math.min(absence.endMin, hours.to * 60) }, hours)}>Time Off</span>)}
              {offer !== null && <span className={styles.dayOffer} style={placeSpan(offer, hours)} data-offer-band />}
              {day.visits.filter(visit => visit.technicianId === technician.id).map(visit => <div key={visit.id} className={styles.dayVisit} data-day-visit={visit.id} title={`${minuteText(visit.startMin)} to ${minuteText(visit.endMin)}, ${visit.customerName}, ${visit.reason}, ${visit.place}`}
                style={visitStyle(visit, hours)}><strong>{minuteText(visit.startMin)}</strong> {visit.place}<br />{visit.reason}</div>)}
            </div>
          </div>)}
        </div>}
  </section>;
}
