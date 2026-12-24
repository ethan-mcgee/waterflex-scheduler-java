import type { OvernightSchedule } from "./contracts";
import { minuteOf, timeOf } from "./overnightCore";
import { shortDay } from "./dayStripCore";
import { addCalendarDays, todayInTz } from "./date";
import { formatTime12, parseTimeText } from "./timeText";
import { localMinute } from "./zonedTime";

/**
 * The Overnight tab's settings as they are typed. While the run is off its time cannot be typed in, so turning it off
 * changes that alone: the time stays as it was saved, ready to turn on again.
 */

export interface OvernightDraft { enabled: boolean; at: string }
export type OvernightKey = keyof OvernightDraft;

/** The time the page suggests to a client that never chose one. Nothing runs at it until the run is turned on and saved. */
export const SUGGESTED_RUN_MINUTE = 120;
export const RUN_TIME_PROBLEM = "Enter a time like 2:00 AM.";
const DAY_END = 1440;

export function overnightDraftOf(schedule: OvernightSchedule | null): OvernightDraft {
  const time = schedule?.time ?? null;
  return { enabled: schedule?.enabled ?? false, at: formatTime12(time === null ? SUGGESTED_RUN_MINUTE : minuteOf(time)) };
}

/** What the tab shows and saves: the draft, or the saved time turned off. */
export function overnightInEffect(draft: OvernightDraft, saved: OvernightDraft): OvernightDraft {
  return draft.enabled ? draft : { ...saved, enabled: false };
}

/** Midnight is the start of the day it runs on, however it is written. */
function runMinute(text: string): number | null {
  const minute = parseTimeText(text);
  return minute === DAY_END ? 0 : minute;
}
/** What the time counts as when drafts are compared: "2am" and "2:00 AM" are the same time. */
const counted = (text: string) => runMinute(text) ?? text.trim();

/** The part of a draft that counts: what was typed before the run was turned off is never an unsaved change. */
export function countedOvernight(draft: OvernightDraft) {
  return draft.enabled ? [true, counted(draft.at)] : [false];
}
export function changedOvernight(draft: OvernightDraft, saved: OvernightDraft): OvernightKey[] {
  const shown = overnightInEffect(draft, saved), changed: OvernightKey[] = shown.enabled === saved.enabled ? [] : ["enabled"];
  return counted(shown.at) === counted(saved.at) ? changed : [...changed, "at"];
}

export function overnightProblem(draft: OvernightDraft): string | null {
  return draft.enabled && runMinute(draft.at) === null ? RUN_TIME_PROBLEM : null;
}

/** The settings as they are saved, or null while the time is not one. */
export function overnightInputOf(draft: OvernightDraft, saved: OvernightDraft): { enabled: boolean; time: string } | null {
  const shown = overnightInEffect(draft, saved), minute = runMinute(shown.at);
  return minute === null ? null : { enabled: shown.enabled, time: timeOf(minute) };
}

/** What a run does, on made-up days: the next time the run comes up, and the ten weekdays after that day. */
export interface RunExample {
  when: string;
  /** Five weekdays to a row, from Monday; null for one before the first day the run takes. */
  days: readonly (number | null)[];
  firstDay: string;
}

const EXAMPLE_WEEKDAYS = 10;
const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** `now` is when the page was read. While the time typed is not one, the example keeps to the saved one. */
export function runExample(draft: OvernightDraft, saved: OvernightDraft, now: Date, zone: string): RunExample {
  const minute = runMinute(overnightInEffect(draft, saved).at) ?? runMinute(saved.at) ?? SUGGESTED_RUN_MINUTE, today = todayInTz(zone, now);
  const runDay = localMinute(today, minute, false, zone) > now ? today : addCalendarDays(today, 1), dates: string[] = [];
  for (let date = addCalendarDays(runDay, 1); dates.length < EXAMPLE_WEEKDAYS; date = addCalendarDays(date, 1))
    if (weekdayOf(date) % 6 !== 0) dates.push(date);
  const [first = runDay] = dates, before = Array.from({ length: weekdayOf(first) - 1 }, () => null);
  return { when: `${shortDay(runDay)}, ${formatTime12(minute)}`, days: [...before, ...dates.map(date => Number(date.slice(8)))], firstDay: shortDay(first) };
}
