"use client";

import { useRef, type CSSProperties, type ReactNode } from "react";
import { Check, Clock3, Utensils, X } from "lucide-react";
import { Modal, WindowFoot } from "@/app/customers/Modal";
import { Button } from "@/app/portal/ui";
import { TechnicianAvatar } from "@/app/work-orders/schedule/CalendarParts";
import { UNHELD_REASON_TEXT } from "@/lib/lunchBreak";
import type { BlockedTechnician, DayPart, LunchCheckDay, LunchCheckProgress } from "@/lib/lunchCheck";
import { axisMarks, blockedText, checkWords, firstShown, shortDay, STRIP_DAYS, type CheckedChange, type CheckPhase } from "@/lib/lunchCheckText";
import { timeRange } from "@/lib/lunchExampleCore";
import styles from "./lunch.module.css";

const PART_NAMES: Readonly<Record<DayPart["kind"], string>> = { visit: "Appointment", drive: "Drive", free: "Free" };
const percent = (value: number) => `${value}%`;

/**
 * Checks a lunch change against every booked day, and says why it has to wait when one has no room for it. Checking
 * saves nothing: the change starts, or is cancelled, only with this window's last button.
 */
export function LunchCheck({ change, progress, phase, failure, saving, error, onClose, onStart, onAgain }: {
  change: CheckedChange; progress: LunchCheckProgress; phase: CheckPhase; failure: { message: string; busy: boolean } | null; saving: boolean; error: string | null;
  onClose: () => void; onStart: () => void; onAgain: () => void;
}) {
  const list = useRef<HTMLDivElement>(null), { start, days } = progress, { to } = change, cancel = change.kind === "CANCEL";
  const words = checkWords(change, progress, phase, failure), shown = phase === "running" || phase === "wait" || phase === "failed" ? days.filter(day => day.blocked.length > 0) : [];
  const stuck = phase === "failed" || phase === "stale" || phase === "replaced" || (phase === "wait" && cancel);
  function show(date: string) {
    const row = list.current?.querySelector(`[data-day="${date}"]`);
    if (row === null || row === undefined || list.current === null) return;
    const by = row.getBoundingClientRect().top - list.current.getBoundingClientRect().top - HEAD_PX;
    list.current.scrollBy({ top: by, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  return (
    <Modal size="medium" corner={{ disabled: saving }} onClose={() => { if (!saving) onClose(); }}
      title={<span className={styles.title}>{phase !== "running" && <Mark kind={stuck ? "stuck" : phase === "wait" ? "wait" : "good"} />}{words.title}</span>}>
      <div className={styles.check} data-phase={phase}>
        <p aria-live="polite">{words.line}</p>
        {start !== null && start.dates.length > 0 && <Strip dates={start.dates} days={days} phase={phase} cancel={cancel} startDate={progress.end?.kind === "done" ? progress.end.startDate : null} onShow={show} />}
        {start !== null && (shown.length > 0 || phase === "running") && <div ref={list} className={styles.list} role="table" aria-label="Technicians who hold the change back" tabIndex={0}>
          {shown.length > 0 && <div className={styles.rows}>
            <div className={styles.listHead} role="row">
              <span role="columnheader">Day</span><span role="columnheader">Technician</span>
              <span role="columnheader" aria-label="Around Lunch" className={styles.axis}>{axisMarks(start.axis).map(({ at, text, side }) => <span key={at} data-side={side} style={{ left: percent(at) }}>{text}</span>)}</span>
              <span role="columnheader">{to.enabled ? "Free Time" : "Result"}</span>
            </div>
            {shown.map(day => <Day key={day.serviceDate} day={day} axis={start.axis} lunchMinutes={to.durationMinutes} />)}
          </div>}
        </div>}
        {error !== null && <p className={styles.error} role="alert">{error}</p>}
      </div>
      <WindowFoot summary={shown.some(day => day.blocked.some(each => each.line !== null)) ? <Key free={to.enabled} /> : undefined}>
        {/* One button through the whole check, so the keyboard keeps its place when the answer comes. */}
        <Button variant={phase === "running" || (words.action === null && phase === "wait") || phase === "replaced" ? "outlined" : "text"} onClick={onClose} disabled={saving}>
          {phase === "running" ? "Stop Checking" : phase === "replaced" || (phase === "wait" && cancel) ? "Close" : cancel ? "Keep the Change" : "Keep Editing"}</Button>
        {words.action !== null && <Button onClick={onStart} disabled={saving}>{saving ? words.action.busy : words.action.text}</Button>}
        {(phase === "failed" || phase === "stale") && <Button onClick={onAgain}>Check Again</Button>}
      </WindowFoot>
    </Modal>
  );
}

/** The height of the list's head, which stays over the rows. */
const HEAD_PX = 28;

function Mark({ kind }: { kind: "good" | "wait" | "stuck" }) {
  return <span className={styles.mark} data-kind={kind} aria-hidden>{kind === "good" ? <Check size={12} strokeWidth={3.5} /> : kind === "wait" ? <Clock3 size={13} strokeWidth={2.75} /> : "!"}</span>;
}

/**
 * The booked days in a row, with the lunch riding along them as each is checked. Where the change can start, the road
 * from there on is blue. More days than fit slide along under it.
 */
function Strip({ dates, days, phase, cancel, startDate, onShow }: { dates: readonly string[]; days: readonly LunchCheckDay[]; phase: CheckPhase; cancel: boolean; startDate: string | null; onShow: (date: string) => void }) {
  const total = dates.length, middle = (index: number) => (index + 0.5) / total * 100, answered = phase === "clear" || phase === "wait", past = phase === "stale" || phase === "replaced";
  // The change's first day among the booked ones; after the last of them when they are all in the way.
  const first = startDate === null ? -1 : dates.findIndex(date => date >= startDate), starts = first === -1 ? 100 : middle(first);
  const at = past || days.length === 0 ? 0 : answered && !cancel ? starts : middle(days.length - 1);
  const road = answered ? cancel ? { left: 0, width: 100 } : { left: starts, width: 100 - starts } : { left: 0, width: at };
  const from = firstShown(total, answered && !cancel ? first === -1 ? total : first : days.length);
  const track: CSSProperties = { width: percent(Math.max(1, total / STRIP_DAYS) * 100), transform: `translateX(${-from / total * 100}%)` };
  return (
    <div className={styles.strip} data-long={total > STRIP_DAYS || undefined} data-answered={answered || undefined}>
      <div style={track}>
        <div className={styles.lane} role="progressbar" aria-label="Booked days checked" aria-valuemin={0} aria-valuemax={total} aria-valuenow={days.length}><i style={{ left: percent(road.left), width: percent(road.width) }} /></div>
        <span className={styles.fork} style={{ left: percent(at) }} aria-hidden><Utensils size={14} strokeWidth={2.25} /></span>
        {dates.map((date, index) => {
          const day = past ? undefined : days[index], missed = day !== undefined && day.blocked.length > 0, state = missed ? "missed" : day !== undefined ? "done" : phase === "running" && index === days.length ? "now" : "next";
          const text = <><i>{missed ? <X size={12} strokeWidth={3.5} aria-hidden /> : day !== undefined && <Check size={13} strokeWidth={3.5} aria-hidden />}</i><span>{shortDay(date).slice(0, 3)}</span><strong>{Number(date.slice(8))}</strong></>;
          const out = index < from || index >= from + STRIP_DAYS || undefined;
          return missed ? <button key={date} type="button" className={styles.stop} data-state={state} data-out={out} style={{ left: percent(middle(index)) }} aria-label={`Show ${shortDay(date)}`} title={`Show ${shortDay(date)}`} onClick={() => onShow(date)}>{text}</button>
            : <span key={date} className={styles.stop} data-state={state} data-out={out} style={{ left: percent(middle(index)) }}>{text}</span>;
        })}
      </div>
    </div>
  );
}

/** A booked day's technicians without room, under one name for the day. */
function Day({ day, axis, lunchMinutes }: { day: LunchCheckDay; axis: { start: number; end: number }; lunchMinutes: number }) {
  return (
    <div className={styles.listDay} role="rowgroup" data-day={day.serviceDate}>
      <strong aria-hidden><span>{shortDay(day.serviceDate)}</span></strong>
      <div>{day.blocked.map(blocked => <Technician key={blocked.technicianId} date={day.serviceDate} blocked={blocked} axis={axis} lunchMinutes={lunchMinutes} />)}</div>
    </div>
  );
}

function Technician({ date, blocked, axis, lunchMinutes }: { date: string; blocked: BlockedTechnician; axis: { start: number; end: number }; lunchMinutes: number }) {
  const { line, reason } = blocked, at = (minute: number) => (minute - axis.start) / (axis.end - axis.start) * 100;
  const look: CSSProperties & Record<"--svc", string> = { "--svc": blocked.color };
  return (
    <div className={styles.row} role="row" style={look} data-technician={blocked.technicianId}>
      <span className="sr-only" role="rowheader">{shortDay(date)}</span>
      <span className={styles.who} role="cell"><TechnicianAvatar technician={blocked} /><span title={blocked.name}>{blocked.name}</span></span>
      {/* Without its drives the day cannot be drawn, and nothing is made up for it: only the scheduler's reason shows. */}
      {line === null ? <span className={styles.reason} role="cell">{UNHELD_REASON_TEXT[reason]}</span> : <>
        <span className={styles.line} role="cell" aria-label={line.parts.map(part => `${PART_NAMES[part.kind]} ${timeRange(part)}`).join(", ")}>
          {line.parts.map(part => <i key={`${part.kind}-${part.start}`} data-kind={part.kind} style={{ left: percent(at(part.start)), width: percent(at(part.end) - at(part.start)) }} />)}
        </span>
        <span className={styles.free} role="cell">{blockedText(blocked, lunchMinutes)}</span>
      </>}
    </div>
  );
}

function Key({ free }: { free: boolean }): ReactNode {
  return <span className={styles.key}><span><i data-kind="visit" />Appointment</span><span><i data-kind="drive" />Drive</span>{free && <span><i data-kind="free" />Free</span>}</span>;
}
