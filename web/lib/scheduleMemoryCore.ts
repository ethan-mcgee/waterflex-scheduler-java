import { date as dateContract } from "./contracts";

/*
 * What the schedule remembers for this browser session, so leaving it for another part of the portal and coming back
 * by a link that names neither opens the same view on the same day. Session cookies: a new browser session opens the
 * calendar on today again.
 */

/** The schedule views: the day calendar, the day's routes on a map, and the two side by side. */
export const SCHEDULE_VIEWS = ["day", "map", "dual"] as const;
export type ScheduleViewName = (typeof SCHEDULE_VIEWS)[number];

/** The cookie that keeps the schedule's last viewed view. */
export const SCHEDULE_VIEW_COOKIE = "wf_schedule_view";

/** The remembered view, or null when none is kept or the cookie holds something that is not a view. */
export function rememberedView(raw: string | undefined): ScheduleViewName | null {
  return SCHEDULE_VIEWS.find(view => view === raw) ?? null;
}

/** The `document.cookie` assignment that remembers a view for the whole portal, for this browser session. */
export function scheduleViewCookie(view: ScheduleViewName): string {
  return `${SCHEDULE_VIEW_COOKIE}=${view}; Path=/; SameSite=Lax`;
}

/**
 * The view to open. A link's own view wins: an unknown one, and the weekly grid's `view=week` or `week` kept from older
 * links, open the day calendar. A link that names none opens the remembered view, except that one that places a job
 * or opens the new work order form needs the calendar, so a remembered map opens the calendar instead.
 */
export function openingView({ asked, legacyWeek, needsCalendar, remembered }: {
  asked: string | undefined; legacyWeek: boolean; needsCalendar: boolean; remembered: ScheduleViewName | null;
}): ScheduleViewName {
  if (asked !== undefined || legacyWeek) return asked === "map" || asked === "dual" ? asked : "day";
  if (remembered === null || (needsCalendar && remembered === "map")) return "day";
  return remembered;
}

/** The cookie that keeps the schedule's last viewed day. */
export const SCHEDULE_DAY_COOKIE = "wf_schedule_day";

/** The remembered day, or null when none is kept or the cookie holds something that is not a calendar date. */
export function rememberedDay(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const parsed = dateContract.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The `document.cookie` assignment that remembers a day for the whole portal, for this browser session. */
export function scheduleDayCookie(day: string): string {
  const parsed = dateContract.safeParse(day);
  if (!parsed.success) throw new Error(`Not a calendar date: ${day}`);
  return `${SCHEDULE_DAY_COOKIE}=${parsed.data}; Path=/; SameSite=Lax`;
}
