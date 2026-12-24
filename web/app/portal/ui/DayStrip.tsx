import type { CSSProperties, ReactNode } from "react";
import { Check, Minus, X } from "lucide-react";
import { firstShown, shortDay } from "@/lib/dayStripCore";
import styles from "./dayStrip.module.css";

/** A day on the strip: gone well, passed over, gone wrong, being worked on, or still to come. */
export type DayState = "done" | "skipped" | "failed" | "now" | "next";
export interface StripDay {
  key: string; date: string; state: DayState;
  /** What became of it, for a pointer that rests on it and for a screen reader. */
  note?: string | null;
  /** Makes the day a button, named by `note`. */
  onPress?: () => void;
}

const MARKS: Readonly<Record<DayState, ReactNode>> = { done: <Check size={13} strokeWidth={3.5} aria-hidden />, skipped: <Minus size={12} strokeWidth={3.5} aria-hidden />, failed: <X size={12} strokeWidth={3.5} aria-hidden />, now: null, next: null };
/** The middle of a day on a strip of `total` days, in percent. */
export const dayAt = (index: number, total: number) => `${(index + 0.5) / total * 100}%`;

/**
 * A row of days with something riding along them as each is dealt with, and the road it has covered in blue. More days
 * than `size` slide along under it, so that day number `near` stays in sight.
 */
export function DayStrip({ label, days, done, size, near, road, rider, className }: {
  label: string; days: readonly StripDay[]; done: number; size: number; near: number;
  road: { left: string; width: string; /** How much of it there is when the strip first shows, before it grows to `width`. */ from?: string };
  rider: { at: string; /** Where it sets off from when the strip first shows. */ from?: string; children: ReactNode };
  className?: string;
}) {
  const total = days.length, long = total > size, first = long ? firstShown(total, near, size) : 0;
  const track: CSSProperties = long ? { width: `${total / size * 100}%`, transform: `translateX(${-first / total * 100}%)` } : {};
  // Read by the stylesheet rather than set here: what an element itself says would win over where it sets off from.
  const roadStyle: CSSProperties & Record<"--at" | "--from", string> = { left: road.left, "--at": road.width, "--from": road.from ?? road.width };
  const riderStyle: CSSProperties & Record<"--at" | "--from", string> = { "--at": rider.at, "--from": rider.from ?? rider.at };
  return (
    <div className={className === undefined ? styles.strip : `${styles.strip} ${className}`} data-long={long || undefined}>
      <div style={track}>
        <div className={styles.lane} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}><i style={roadStyle} /></div>
        <span className={styles.rider} style={riderStyle} aria-hidden>{rider.children}</span>
        {days.map(({ key, date, state, note, onPress }, index) => {
          const look = { className: styles.day, "data-state": state, "data-out": index < first || index >= first + size || undefined, style: { left: dayAt(index, total) }, title: note ?? undefined };
          const text = <><i>{MARKS[state]}</i><span>{shortDay(date).slice(0, 3)}</span><strong>{Number(date.slice(8))}</strong></>;
          return onPress === undefined ? <span key={key} {...look}>{text}{note != null && <span className="sr-only">{note}</span>}</span>
            : <button key={key} type="button" {...look} aria-label={note ?? undefined} onClick={onPress}>{text}</button>;
        })}
      </div>
    </div>
  );
}
