import type { ScheduleViewName } from "@/lib/scheduleMemoryCore";

export type { ScheduleViewName };

/**
 * A link to the schedule for one metro, view and day. It always names its view, the day calendar too: a link that names
 * none opens the view remembered from earlier in the session.
 */
export function scheduleHref({ metroId, view, date }: { metroId: string; view: ScheduleViewName; date: string }): string {
  const params = new URLSearchParams({ metroId });
  params.set("view", view);
  params.set("date", date);
  return `/work-orders/schedule?${params.toString()}`;
}
