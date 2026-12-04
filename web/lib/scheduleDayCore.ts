import { date as dateContract } from "./contracts";

/**
 * The cookie that keeps the schedule's last viewed day, so leaving the schedule and coming back by a link that names no
 * day opens the day the user was on. A session cookie: a new browser session opens on today again.
 */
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
