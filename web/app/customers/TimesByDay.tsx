"use client";

import { useId, type CSSProperties, type ReactNode, type Ref } from "react";
import type { ServiceColor } from "@/lib/categoryColors";
import type { Spot } from "@/lib/placementRules";
import { dayText } from "@/app/work-orders/schedule/offerText";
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

/**
 * The times found for a work order, under the day each falls on: the least added drive first, as they are given. One of
 * them, or a place on the calendar beside them, is picked; a place the work order was dragged to is a time here too. The
 * one picked is in the work order's color, as its visit is on the calendar.
 */
export function TimesByDay({ color, times, note, weeks, locked, onPick, ref }: {
  color: ServiceColor; times: readonly TimeChoice[]; /** What is said in place of times, or before them. */ note: ReactNode; /** The ways to another week's times. */ weeks: ReactNode; locked: boolean; onPick: (time: TimeChoice) => void; ref?: Ref<HTMLElement>;
}) {
  const id = useId();
  const tint: CSSProperties & Record<"--svc" | "--svc-tint", string> = { "--svc": color.color, "--svc-tint": color.tint };
  const days = [...new Set(times.map(time => time.spot.serviceDate))].sort();
  return <section ref={ref} className={styles.times} style={tint} aria-labelledby={id}>
    <header><h3 id={id}>Times</h3>{weeks}</header>
    <p role="status">{note}</p>
    {days.length > 0 && <div role="radiogroup" aria-labelledby={id}>{days.map(day => <div key={day} role="group" aria-labelledby={`${id}-${day}`} data-times-day={day}>
      <h4 id={`${id}-${day}`}>{dayText(day)}</h4>
      {times.filter(time => time.spot.serviceDate === day).map(time => <label key={time.key} className={styles.timeChoice} data-time={time.key}>
        <input type="radio" name={id} checked={time.picked} disabled={locked} onChange={() => onPick(time)} />
        <span><strong>{time.arrival}{time.best && <> <em>Best</em></>}</strong> <small>{time.detail}</small></span>
      </label>)}
    </div>)}</div>}
  </section>;
}
