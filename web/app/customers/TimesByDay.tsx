"use client";

import { useId, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { GripVertical } from "lucide-react";
import type { ServiceColor } from "@/lib/categoryColors";
import type { Spot } from "@/lib/placementRules";
import type { DragJob } from "@/app/work-orders/schedule/DayGrid";
import { dayParts, dayText } from "@/app/work-orders/schedule/offerText";
import styles from "./customers.module.css";

/** A time the visit could be booked at, as it is read out to the customer. */
export interface TimeChoice {
  key: string; spot: Spot; plannedStart: string;
  /** "Arrival 12 to 4 PM", what the customer is told. */
  arrival: string;
  /** "3:24 PM with 11F, +4 min drive", for whoever is booking. */
  detail: string;
  best: boolean; picked: boolean;
}

type Tint = CSSProperties & Record<"--svc" | "--svc-tint" | "--svc-text", string>;
const tintOf = (color: ServiceColor): Tint => ({ "--svc": color.color, "--svc-tint": color.tint, "--svc-text": color.text });

/** A date as a tile beside its times, all of them colored alike. Pressed, it opens that day on the calendar. */
function DateTile({ date, disabled, onOpen }: { date: string; disabled: boolean; onOpen: () => void }) {
  const { weekday, day, month } = dayParts(date);
  return <button type="button" className={styles.dateTile} disabled={disabled} aria-label={`Show ${dayText(date)}`} onClick={onOpen}><span>{weekday}</span><strong>{day}</strong><span>{month}</span></button>;
}

/**
 * The times found for a work order, beside the date each falls on: the least added drive first, as they are given. One of
 * them, or a place on the calendar beside them, is picked; a place the work order was dragged to is a time here too. The
 * one picked is in the work order's color, as its visit is on the calendar. Over them is the work order itself (`card`).
 */
export function TimesByDay({ color, times, card, note, locked, onPick, onDay }: {
  color: ServiceColor; times: readonly TimeChoice[]; card: ReactNode; /** What is said in place of times, or before them. */ note: string | null; locked: boolean;
  onPick: (time: TimeChoice) => void; /** Opens a day on the calendar without picking a time on it. */ onDay: (date: string) => void;
}) {
  const id = useId(), days = [...new Set(times.map(time => time.spot.serviceDate))].sort();
  return <div className={styles.times} style={tintOf(color)}>
    {card}
    <p role="status" data-no-times={times.length === 0 || undefined}>{note}</p>
    {days.length > 0 && <div role="radiogroup" aria-label="Appointment Times">{days.map(day => <div key={day} role="group" aria-label={dayText(day)} data-times-day={day}>
      <DateTile date={day} disabled={locked} onOpen={() => onDay(day)} />
      <div>{times.filter(time => time.spot.serviceDate === day).map(time => <label key={time.key} className={styles.timeChoice} data-time={time.key}>
        <input type="radio" name={id} checked={time.picked} disabled={locked} onChange={() => onPick(time)} />
        <span><strong>{time.arrival}{time.best && <> <em>Best</em></>}</strong> <small>{time.detail}</small></span>
      </label>)}</div>
    </div>)}</div>}
  </div>;
}

/**
 * The work order to drag onto a technician, in its category's color as its visit will be. Once it is `placed` it is only
 * an outline that says where, and it can still be dragged somewhere else from here.
 */
export function PlacingCard({ job, placed, onPress }: { job: DragJob; /** "3:00 PM with 11F"; null until it has a place. */ placed: string | null; onPress: (event: ReactPointerEvent) => void }) {
  return <div className={styles.placingCard} style={tintOf(job.serviceColor)} onPointerDown={onPress} title={placed === null ? "Drag onto a technician" : "Drag to try another place"} data-placing-card={job.id} data-placed={placed !== null || undefined}>
    <GripVertical size={15} aria-hidden /><span><strong>{job.customerName}</strong><small>{placed === null ? `${job.serviceName}, ${job.shownMin} min` : `On the calendar, ${placed}`}</small></span>
  </div>;
}
