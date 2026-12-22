"use client";

import { useEffect } from "react";
import { useLiveRefresh } from "@/app/portal/LiveChanges";

/** A browser's timer holds at most about 24 days; a visit further off is looked for again after one. */
const LONGEST_MS = 86_400_000;

/** Reloads the page's data once `at` has passed: a visit becomes outstanding by the clock, which no write announces. */
export default function RefreshAt({ at }: { at: string | null }) {
  const refresh = useLiveRefresh();
  useEffect(() => {
    if (at === null) return;
    const timer = setTimeout(refresh, Math.min(Math.max(new Date(at).getTime() - Date.now(), 0) + 1_000, LONGEST_MS));
    return () => clearTimeout(timer);
  }, [at, refresh]);
  return null;
}
