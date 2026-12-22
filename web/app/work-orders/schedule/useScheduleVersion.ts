"use client";

import { useLiveVersion } from "@/app/portal/LiveChanges";
import type { LiveTopic } from "@/lib/liveChangesCore";

/** A week's schedule version as a page was rendered with it. */
export interface ScheduleVersionStamp { monday: string; version: string }

const SCHEDULE_TOPICS: readonly LiveTopic[] = ["schedule", "reason_codes"];

/**
 * Tells the page when the schedule it shows has changed underneath it: another dispatcher, a booking or the overnight
 * run changed the week, or a reason code or its category's color changed in Settings. It checks the week's version when
 * the database announces such a change (see
 * app/portal/LiveChanges.tsx), when the tab is returned to and on a slow timer, and calls `onChange` when the answer
 * differs from `version`, the one the page was rendered with.
 */
export function useScheduleVersion(metroId: string, monday: string, version: string, onChange: () => void) {
  useLiveVersion({ topics: SCHEDULE_TOPICS, url: `/api/schedule/version?metroId=${encodeURIComponent(metroId)}&monday=${monday}`, version, onChange });
}
