"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, readResponse } from "@/lib/contracts";
import { shortDay } from "@/lib/dayStripCore";
import { INITIAL_LUNCH_RULE, lunchRuleStateResponse, type LunchRule, type LunchRuleStateResponse } from "@/lib/lunchBreak";
import { NOT_STARTED, readLunchCheck, type LunchCheckProgress } from "@/lib/lunchCheck";
import type { CheckedChange, CheckPhase } from "@/lib/lunchCheckText";
import { countedLunch, lunchDraftOf } from "@/lib/lunchDraftCore";
import { PortalUnreachable, portalFetch } from "@/lib/portalFetch";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";

const NOT_SAVED = "The change could not be saved. Try again.";
/** A day is shown at least this long, and a whole check of quick days at most this long, so the check can be followed. */
const DAY_MS = 150, CHECK_MS = 2_000;

/** Where a check stands, but for the rule it is about, which may change under it. */
interface Check { change: CheckedChange; about: string; progress: LunchCheckProgress; ended: "no" | "answered" | "failed" | "stale"; failure: { message: string; busy: boolean } | null; saving: boolean; error: string | null }

const versions = (state: LunchRuleStateResponse) => [state.current, ...state.upcoming];
const send = (url: string, method: "POST" | "PUT" | "DELETE", body: unknown, signal?: AbortSignal) => portalFetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
/** The rule in effect, or the last change still to come, which a new change would follow. */
const latestOf = (state: LunchRuleStateResponse | null): LunchRule => state?.upcoming.at(-1)?.rule ?? state?.current.rule ?? INITIAL_LUNCH_RULE;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }, timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * The client's lunch break: the rule as it is typed, and the check every change goes through before it can start. A
 * check only reads; starting the change is a press of its own, and the server refuses it when a booking, an edit or the
 * rule itself changed since. `loaded` is null for a client that has no rule yet.
 */
export function useLunchSettings(loaded: LunchRuleStateResponse | null, tell: (message: string) => void) {
  // A save's own answer shows until the reload that follows it arrives.
  const [answer, setAnswer] = useState<{ from: LunchRuleStateResponse | null; state: LunchRuleStateResponse } | null>(null);
  const state = answer !== null && answer.from === loaded ? answer.state : loaded, about = state === null ? "" : JSON.stringify(versions(state));
  const latest = useMemo(() => lunchDraftOf(latestOf(state)), [state]), draft = useSyncedDraft(latest, latest, countedLunch);
  const [check, setCheck] = useState<Check | null>(null), running = useRef<AbortController | null>(null), refresh = useLiveRefresh();
  useLiveHold(check?.saving === true);
  useEffect(() => () => running.current?.abort(), []);

  const close = useCallback(() => { running.current?.abort(); running.current = null; setCheck(null); }, []);

  async function run(change: CheckedChange) {
    if (state === null) return;
    running.current?.abort();
    const stopped = running.current = new AbortController(), { signal } = stopped;
    const update = (changed: Partial<Check>) => { if (!signal.aborted) setCheck(current => current === null ? null : { ...current, ...changed }); };
    setCheck({ change, about, progress: NOT_STARTED, ended: "no", failure: null, saving: false, error: null });
    try {
      const response = await send("/api/clients/lunch-rule/check", "POST", { ...change.kind === "CANCEL" ? { change: "CANCEL" } : { change: "RULE", rule: change.to }, seen: versions(state) }, signal);
      if (response.status === 409) { update({ ended: "stale" }); refresh(); return; }
      if (!response.ok || response.body === null) { update({ ended: "failed", failure: { message: errorMessage(await response.json().catch(() => undefined), "The check could not be started."), busy: false } }); return; }
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const last = await readLunchCheck(response.body, async progress => {
        // The answer comes with the last day, not a beat after it.
        update({ progress, ended: progress.end?.kind === "done" ? "answered" : progress.end?.kind === "refused" ? "failed" : "no", failure: progress.end?.kind === "refused" ? progress.end : null });
        const total = progress.start?.dates.length ?? 0;
        if (!still && progress.end === null && total > 0) await wait(Math.min(DAY_MS, CHECK_MS / total), signal);
      });
      if (last.end === null) update({ ended: "failed" });
    } catch (cause) {
      if (!signal.aborted) console.error("Lunch check failed", cause);
      update({ ended: "failed", failure: cause instanceof PortalUnreachable ? { message: cause.message, busy: false } : null });
    }
  }

  /** Saves the checked change from the day it can start on, or cancels the one still to come. */
  async function start() {
    if (state === null || check === null || check.progress.end?.kind !== "done") return;
    const { change, progress: { days } } = check, seen = versions(state), date = check.progress.end.startDate;
    setCheck({ ...check, saving: true, error: null });
    const failed = (changed: Partial<Check>) => setCheck(current => current === null ? null : { ...current, saving: false, ...changed });
    try {
      const response = change.kind === "CANCEL" ? await send("/api/clients/lunch-rule", "DELETE", { seen })
        : await send("/api/clients/lunch-rule", "PUT", { rule: change.to, seen, ...days.some(day => day.blocked.length > 0) ? { when: "SOONEST", date } : { when: "NOW" } });
      if (response.status === 409) { failed({ ended: "stale" }); refresh(); return; }
      const saved = await readResponse(response, lunchRuleStateResponse), since = (saved.upcoming.at(-1) ?? saved.current).effectiveDate;
      setAnswer({ from: loaded, state: saved });
      draft.markSaved(lunchDraftOf(latestOf(saved)));
      setCheck(null);
      tell(change.kind === "CANCEL" ? "The lunch change was cancelled." : `The lunch change was saved. ${change.to.enabled ? "It starts" : "Lunch stops"} ${shortDay(since)}.`);
      refresh();
    } catch (cause) { failed({ error: cause instanceof PortalUnreachable ? cause.message : NOT_SAVED }); }
  }

  const upcoming = state?.upcoming.at(-1) ?? null, before = state === null || upcoming === null ? null : state.upcoming.at(-2) ?? state.current;
  const phase: CheckPhase | null = check === null ? null
    // Whatever the check said, it was about a rule that is no longer the one in effect.
    : check.about !== about && !check.saving ? "replaced" : check.ended === "stale" ? "stale" : check.ended === "failed" ? "failed" : check.ended === "no" ? "running"
    : check.progress.days.some(day => day.blocked.length > 0) ? "wait" : "clear";
  return {
    state, draft, check, phase, close,
    /** Checks what is typed, once it makes a rule. */
    verify: (rule: LunchRule) => { if (state !== null) void run({ kind: "RULE", from: state.current.rule, to: rule, toToday: true }); },
    /** Checks taking back the last change still to come; null while there is none. */
    cancel: state === null || upcoming === null || before === null ? null : () => void run({ kind: "CANCEL", from: upcoming.rule, to: before.rule, toToday: state.upcoming.length === 1 }),
    again: () => { if (check !== null) void run(check.change); },
    start: () => void start(),
  };
}
export type LunchSettings = ReturnType<typeof useLunchSettings>;
