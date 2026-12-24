import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { Check, ChevronRight } from "lucide-react";
import { DayStrip, dayAt } from "@/app/portal/ui/DayStrip";
import type { OvernightRun } from "@/lib/contracts";
import type { RunExample } from "@/lib/overnightDraftCore";
import { progressText, runDays, runNotes, runWords, timeLeftText, usualDayMs, type RunPhase } from "@/lib/overnightRunCore";
import { GraphicFrame } from "./GraphicFrame";
import styles from "./overnight.module.css";

const WEEK = ["M", "T", "W", "T", "F"];

/**
 * What a run does, in three steps on made-up days. It keeps its place while a run is shown over it, so the frame is as
 * tall whatever the run comes to.
 */
export function RunSteps({ example, covered }: { example: RunExample; covered: boolean }) {
  return (
    <div className={styles.frame} data-covered={covered || undefined}>
      <GraphicFrame title="What a Run Does">
        <ol className={styles.steps}>
          <Step number={1} title="Takes the Booked Days" when={example.when} text="Starts with the day after the run.">
            <span className={styles.month}>{WEEK.map((name, index) => <span key={`${name}${index}`}>{name}</span>)}{example.days.map((day, index) => day === null ? <span key={index} /> : <i key={index}>{day}</i>)}</span>
          </Step>
          <Step number={2} title="Looks for a Better Plan" when="One day at a time" text="Same visits and arrival windows, at a lower cost."><Routes /></Step>
          <Step number={3} title="Waits for a Dispatcher" when="In the morning" text="Nothing changes until someone approves it.">
            <span className={styles.ask}><strong>{example.firstDay}</strong><span><b>Approve</b><b>Deny</b></span></span>
          </Step>
        </ol>
      </GraphicFrame>
    </div>
  );
}

function Step({ number, title, when, text, children }: { number: number; title: string; when: string; text: string; children: ReactNode }) {
  return (
    <li>
      {number > 1 && <ChevronRight size={14} aria-hidden />}
      <span className={styles.stepHead}><b aria-hidden>{number}</b><span><strong>{title}</strong><small>{when}</small></span></span>
      <span className={styles.art} aria-hidden>{children}</span>
      <span className={styles.stepText}>{text}</span>
    </li>
  );
}

const STOPS = [[14, 58], [24, 16], [46, 50], [58, 14], [72, 56]] as const;
const CROSSED = [0, 3, 2, 1, 4] as const, STRAIGHT = [1, 0, 2, 4, 3] as const;
/** A route that crosses itself becomes one that does not. */
function Routes() {
  const route = (order: readonly (0 | 1 | 2 | 3 | 4)[], x: number, name: string) => <g data-route={name}>
    <polyline points={order.map(stop => `${STOPS[stop][0] + x},${STOPS[stop][1]}`).join(" ")} />{STOPS.map(([left, top]) => <circle key={left} cx={left + x} cy={top} r="4" />)}
  </g>;
  return <svg className={styles.routes} width="152" height="64" viewBox="0 0 172 72">{route(CROSSED, -6, "before")}<path d="M78 36h10m-4-4 4 4-4 4" />{route(STRAIGHT, 88, "after")}</svg>;
}

/** The days a strip shows at a time. */
const STRIP_DAYS = 10;
/** Half of the van, which waits at the very start of the road. */
const VAN_START = "22px";

/** A run that waits, goes or has ended: its days in a row, with the van driving to each as it is optimized. */
export function RunProgress({ run, phase, lost, searchSeconds, onClose }: {
  run: OvernightRun; phase: RunPhase; lost: boolean;
  /** How long the client's settings let a day take, for the van's first day, before the run has one to go by. */
  searchSeconds: number; onClose: () => void;
}) {
  const days = runDays(run), words = runWords(run, phase), notes = runNotes(run), left = timeLeftText(run), over = phase === "finished" || phase === "empty" || phase === "stopped";
  const made = days.filter(day => day.state !== "now" && day.state !== "next").length, driving = phase === "running" && made < days.length;
  const at = (index: number) => index < 0 || days.length === 0 ? VAN_START : dayAt(index, days.length);
  // On its way to the day being optimized; it waits there when the day takes longer than those before it.
  const van = at(driving ? made : made - 1), from = driving ? at(made - 1) : van, whole = phase === "finished", start = (place: string) => place === VAN_START ? "0px" : place;
  const pace: CSSProperties & Record<"--day", string> = { "--day": `${Math.round(usualDayMs(run) ?? searchSeconds * 1000)}ms` };
  return (
    <div className={styles.frame} data-phase={phase} style={pace}>
      <GraphicFrame title={words.title} mark={phase === "finished" || phase === "empty" ? <span className={styles.mark}><Check size={12} strokeWidth={3.5} aria-hidden /></span>
        : phase === "silent" || phase === "stalled" || phase === "stopped" ? <span className={styles.mark} data-bad aria-hidden>!</span> : undefined}
      onClose={over ? onClose : undefined}
      lead={<span aria-live="polite">{words.line}{words.review !== null && <> {words.review.text} <Link href={`/work-orders/optimize?metroId=${encodeURIComponent(words.review.metroId)}&date=${words.review.date}`}>Optimize</Link> page.</>}</span>}>
        {phase !== "empty" && <DayStrip className={styles.trip} label="Days optimized" days={days.map(({ key, date, state, message }) => ({ key, date, state, note: message }))} done={made} size={STRIP_DAYS} near={made}
          road={{ left: "0%", width: whole ? "100%" : start(van), from: whole ? "100%" : start(from) }} rider={{ at: van, from, children: <Van driving={driving} /> }} />}
        {days.length > 0 && !over && <p className={styles.status}><strong>{progressText(run)}</strong>{phase === "running" && left !== null && <span>{left}</span>}</p>}
        {notes.map(({ state, text }) => <p key={state} className={styles.note} data-state={state}>{text}</p>)}
        {lost && !over && <p className={styles.note} data-state="failed" role="alert">Lost contact with the portal. Retrying.</p>}
      </GraphicFrame>
    </div>
  );
}

function Van({ driving }: { driving: boolean }) {
  const wheel = (x: number) => <g data-wheel><circle cx={x} cy="21" r="4.5" /><path d={`M${x} 18.8v4.4M${x - 2.2} 21h4.4`} /></g>;
  return (
    <svg className={styles.van} data-driving={driving || undefined} viewBox="0 0 44 26" width="44" height="26">
      <path data-part="body" d="M3 4.5A2.5 2.5 0 0 1 5.5 2H27v18H3z" /><path data-part="cab" d="M27 6h7.5a3 3 0 0 1 2.5 1.34L41 13v7H27z" />
      <path data-part="light" d="M30 8.5h4.2a1 1 0 0 1 .84.46L37.6 13H30z" /><path data-part="light" d="M15 6.2s4 4.15 4 6.9a4 4 0 0 1-8 0c0-2.75 4-6.9 4-6.9z" />
      {wheel(11)}{wheel(33)}
    </svg>
  );
}
