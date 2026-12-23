"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { MoveVertical, Utensils } from "lucide-react";
import calendar from "@/app/work-orders/schedule/calendar.module.css";
import { exampleLunch, hourStep, shownPart, shownVisit, timeRange, type ExampleLunch, type ExampleRoute, type ExampleVisit } from "@/lib/lunchExampleCore";
import type { LunchRule } from "@/lib/lunchBreak";
import { clockText, hourText } from "@/lib/optimizerExamplesCore";
import { hourMarks } from "@/lib/timeAxisCore";
import { GraphicFrame } from "./GraphicFrame";
import styles from "./lunch.module.css";

/** The hours shown, and the size they are drawn at, which decides what a card has room to say. */
interface Shown { hours: ExampleLunch["hours"]; hourPx: number; columnPx: number }
type Span = ExampleLunch["hours"];
const place = ({ top, height }: { top: number; height: number }) => ({ top: `${top}%`, height: `${height}%` });

/** The shortest a card may be for its time and name in two lines, and for one line; and the widths that hold both in one, a whole time, and a name. */
const TWO_LINES_PX = 31, ONE_LINE_PX = 15, BOTH_IN_ONE_PX = 212, WHOLE_TIME_PX = 165, NAME_PX = 108;
/** A card's time, or only its start in a column too narrow for both ends. */
const timeIn = (span: Span, columnPx: number) => columnPx >= WHOLE_TIME_PX ? timeRange(span) : clockText(span.start);

/** The lunch window with the first and the last lunch it can hold. */
export function LunchWindow({ rule }: { rule: LunchRule }) {
  const example = exampleLunch(rule), { window } = example;
  return (
    <GraphicFrame title="When Lunch Can Be" lead={rule.enabled ? `${rule.durationMinutes} min, inside the window.` : "Lunch is off."}>
      <Day hours={example.hours} heads={[{ name: "Lunch Window" }]} says={window === null ? "Lunch is off" : `Lunch between ${clockText(window.start)} and ${clockText(window.end)}`}>
        {shown => [<Column key="window" shown={shown} window={window}>
          {window !== null && <>
            <Meal shown={shown} span={window.early} name="Earliest Lunch" side={window.split ? "first" : undefined} />
            <Between shown={shown} span={{ start: window.early.end, end: window.late.start }} />
            <Meal shown={shown} span={window.late} name="Latest Lunch" side={window.split ? "second" : undefined} />
          </>}
        </Column>]}
      </Day>
    </GraphicFrame>
  );
}

/** The routes' colors, which the Schedule gives a visit's category: one for the card, and an ink that reads on it. */
const ROUTE_COLORS = [{ color: "#2563eb", ink: "#172554" }, { color: "#0891b2", ink: "#164e63" }, { color: "#059669", ink: "#064e3b" }] as const;

/** Three made-up routes with their lunch where the order puts it, drawn as the Schedule draws a day. */
export function LunchRoutes({ rule }: { rule: LunchRule }) {
  const { hours, window, routes } = exampleLunch(rule);
  const drawn = ROUTE_COLORS.flatMap((look, index) => { const route = routes[index]; return route === undefined ? [] : [{ ...look, ...route }]; });
  return (
    <GraphicFrame title="Three Example Routes" lead={rule.enabled ? "Each route gets the lunch time that fits it best." : "With no lunch, each route runs straight through."}>
      <Day hours={hours} heads={drawn} says={drawn.map(({ name, lunch }) => lunch === null ? `${name} without lunch` : `${name} with lunch ${timeRange(lunch)}`).join(", ")}>
        {shown => drawn.map(route => <Column key={route.name} shown={shown} window={window} last={route === drawn.at(-1)}><Route shown={shown} route={route} /></Column>)}
      </Day>
    </GraphicFrame>
  );
}

/** Columns on one time axis, as the Schedule's day has them. It takes the height it is given and measures it. */
function Day({ hours, heads, says, children }: { hours: Span; heads: readonly { name: string; color?: string }[]; says: string; children: (shown: Shown) => ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ height: 300, width: 240 * heads.length });
  useLayoutEffect(() => {
    const across = body.current;
    if (across === null) return;
    const measure = () => { const { height, width } = across.getBoundingClientRect(); if (height > 0) setSize(was => was.height === height && was.width === width ? was : { height, width }); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(across);
    return () => observer.disconnect();
  }, []);
  const count = (hours.end - hours.start) / 60, hourPx = size.height / count, step = hourStep(hours, size.height);
  const marks = hourMarks(hours.start, hours.end, hourPx).filter((_, index) => index % step === 0);
  const columns: CSSProperties & Record<"--columns", number> = { "--columns": heads.length };
  return (
    <div className={styles.day} style={columns} role="img" aria-label={says} data-lunch-day>
      <div className={calendar.dayCorner} />
      <div className={styles.heads}>
        {heads.map(({ name, color }, index) => <div key={name} className={`${calendar.dayColumnHeader} ${index === heads.length - 1 ? calendar.lastColumn : ""}`} style={{ borderTopColor: color }}>
          <span className={calendar.techWho}>{color !== undefined && <span className={calendar.techAvatar} style={{ background: color }} data-head>{index + 1}</span>}<span className={calendar.techName}>{name}</span></span>
        </div>)}
      </div>
      <div className={calendar.timeAxis}>
        {marks.map(({ minute, placement, tick }) => <span key={minute}>
          {tick && <span className={calendar.hourTick} style={{ top: `${(minute - hours.start) / 60 / count * 100}%` }} />}
          <span className={calendar.timeLabel} data-placement={placement} style={{ top: `${(minute - hours.start) / 60 / count * 100}%` }}>{hourText(minute / 60)}</span>
        </span>)}
      </div>
      <div ref={body} className={styles.columns}>
        {children({ hours, hourPx, columnPx: size.width / heads.length })}
      </div>
    </div>
  );
}

function Column({ shown: { hours }, window, last = true, children }: { shown: Shown; window: ExampleLunch["window"]; last?: boolean; children: ReactNode }) {
  const count = (hours.end - hours.start) / 60, band = window === null ? null : shownPart(window, hours);
  return (
    <div className={`${calendar.cell} ${last ? calendar.lastColumn : ""}`}>
      {Array.from({ length: count - 1 }, (_, index) => <span key={index} className={calendar.hourLine} style={{ top: `${(index + 1) / count * 100}%` }} />)}
      {band !== null && <span className={styles.window} style={place(band)} />}
      {children}
    </div>
  );
}

/** A lunch as the Schedule draws one. Two that overlap stand side by side, each with the one time it is about. */
function Meal({ shown: { hours, hourPx, columnPx }, span, name, side }: { shown: Shown; span: Span; name: string; side?: "first" | "second" }) {
  const box = shownPart(span, hours), px = (span.end - span.start) / 60 * hourPx;
  if (box === null) return null;
  const time = side === undefined ? timeIn(span, columnPx) : side === "first" ? `From ${clockText(span.start)}` : `To ${clockText(span.end)}`;
  const both = px >= TWO_LINES_PX, one = !both && side === undefined && columnPx >= BOTH_IN_ONE_PX;
  return (
    <div className={`${calendar.lunchBlock} ${styles.moves}`} data-meal={name} data-side={side} data-line={both ? undefined : ""} style={place(box)}>
      {px >= ONE_LINE_PX && <span className={calendar.cardTime}>{side === undefined && <Utensils size={11} strokeWidth={2.25} aria-hidden />}<span>{time}</span></span>}
      {(both || (one && px >= ONE_LINE_PX)) && <span className={calendar.cardCustomer}>{name}</span>}
    </div>
  );
}

function Between({ shown: { hours, hourPx }, span }: { shown: Shown; span: Span }) {
  const box = shownPart(span, hours);
  if (box === null || (span.end - span.start) / 60 * hourPx < 20) return null;
  return <div className={`${styles.between} ${styles.moves}`} style={place(box)}><MoveVertical size={16} aria-hidden /><span>Or any time between</span></div>;
}

function Route({ shown, route: { visits, lunch, color, ink } }: { shown: Shown; route: ExampleRoute & { color: string; ink: string } }) {
  return <>
    {visits.map((visit, index) => <Visit key={index} shown={shown} visit={visit} color={color} ink={ink} />)}
    {lunch !== null && <Meal shown={shown} span={lunch} name="Lunch" />}
  </>;
}

/** An appointment and the drives beside it, as one of the Schedule's cards. */
function Visit({ shown: { hours, hourPx, columnPx }, visit, color, ink }: { shown: Shown; visit: ExampleVisit; color: string; ink: string }) {
  const box = shownVisit(visit, hours);
  if (box === null) return null;
  const px = (percent: number) => box.height / 100 * percent / 100 * (hours.end - hours.start) / 60 * hourPx, body = px(box.body);
  const look: CSSProperties & Record<"--svc", string> = { "--svc": color, color: ink, ...place(box) };
  const drive = (minutes: number, percent: number) => percent > 0 && <span className={calendar.driveBand} style={{ height: `${percent}%` }}>
    {px(percent) >= 13 && <span className={calendar.driveLabel} style={{ color: ink }}>{minutes} min</span>}</span>;
  return (
    <div className={`${calendar.card} ${calendar.visitBlock} ${calendar.timelineCard} ${calendar.readOnlyCard} ${styles.moves}`} style={look}>
      {drive(visit.before, box.before)}
      {box.body > 0 && <span className={`${calendar.cardBody} ${styles.visit}`}>
        {body >= ONE_LINE_PX && <span className={calendar.visitLine}><span className={calendar.visitTime}>{timeIn(visit, columnPx)}</span>
          {body < TWO_LINES_PX && columnPx >= BOTH_IN_ONE_PX && <span className={calendar.visitInlineCustomer}>Appointment</span>}</span>}
        {body >= TWO_LINES_PX && columnPx >= NAME_PX && <span className={calendar.visitCustomer}>Appointment</span>}
      </span>}
      {drive(visit.after, box.after)}
    </div>
  );
}
