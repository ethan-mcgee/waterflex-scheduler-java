"use client";

import { useLayoutEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { addCalendarDays, todayInTz } from "@/lib/date";
import { scheduleHref, type ScheduleViewName } from "./scheduleHref";
import styles from "./schedule.module.css";

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** "Tuesday, 10/15/24", as the design heads the day. */
export function dayHeading(date: string): string {
  const instant = new Date(`${date}T12:00:00.000Z`);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(instant);
  const short = new Intl.DateTimeFormat("en-US", { month: "2-digit", day: "2-digit", year: "2-digit", timeZone: "UTC" }).format(instant);
  return `${weekday}, ${short}`;
}

/**
 * The day on screen and the ways to change it: a day back or forward, a date from the picker, or today in the metro's
 * time zone. The day keeps the width of the longest one, so the arrows stay where they are. With an `earliest` day there
 * is no going before it, and no Today: a window that books from tomorrow on has no use for it. `moving` says that a day
 * asked for is still on its way, for a page that takes a moment to follow.
 */
export function DaySteps({ date, timezone, onDate, level: Title = "h2", earliest, moving = false }: { date: string; timezone: string; onDate: (date: string) => void; level?: "h2" | "h3"; earliest?: string; moving?: boolean }) {
  // The day a click asked for. The page may take a moment to follow, so a second click before it does counts from the
  // first click's day rather than from the one still on screen; quick clicks add up instead of repeating. A day that is
  // drawn on the way to a later one never sets it back, and it follows the page before another click can fall.
  const target = useRef(date);
  useLayoutEffect(() => { if (!moving) target.current = date; }, [date, moving]);
  const go = (next: string) => { if (earliest !== undefined && next < earliest) return; target.current = next; onDate(next); };

  return (
    <div className={styles.dayStepper}>
      <button type="button" className={styles.stepButton} aria-label="Previous day" title="Previous day" disabled={earliest !== undefined && date <= earliest}
        onClick={() => go(addCalendarDays(target.current, -1))}><ChevronLeft size={16} aria-hidden /></button>
      <Title className={styles.dayTitle} data-schedule-date={date}>{dayHeading(date)}</Title>
      <button type="button" className={styles.stepButton} aria-label="Next day" title="Next day"
        onClick={() => go(addCalendarDays(target.current, 1))}><ChevronRight size={16} aria-hidden /></button>
      {/* The browser's own date picker, opened from the calendar button; the field itself stays out of sight. */}
      <label className={styles.pickDate} title="Go to date">
        <CalendarDays size={14} aria-hidden />
        <span className={styles.srOnly}>Go to date</span>
        <input type="date" value={date} min={earliest}
          onClick={event => { try { event.currentTarget.showPicker(); } catch { /* Older browsers open it themselves. */ } }}
          onChange={event => { if (DATE_KEY.test(event.target.value)) go(event.target.value); }} />
      </label>
      {earliest === undefined && <button type="button" className={styles.todayButton} onClick={() => go(todayInTz(timezone))}>Today</button>}
    </div>
  );
}

/** The Schedule's day, which is its address. Every view uses it, so the day reads and moves the same way on the calendar, the map and the two side by side. */
export default function DayStepper({ metroId, view, date, timezone }: { metroId: string; view: ScheduleViewName; date: string; timezone: string }) {
  const router = useRouter(), [moving, startMoving] = useTransition();
  return <DaySteps date={date} timezone={timezone} moving={moving} onDate={next => startMoving(() => router.push(scheduleHref({ metroId, view, date: next })))} />;
}
