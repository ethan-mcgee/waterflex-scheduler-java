"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { overnightRunRequested, overnightSchedule, overnightState, readResponse, type OvernightRun, type OvernightSchedule, type OvernightState } from "@/lib/contracts";
import { changedOvernight, countedOvernight, overnightDraftOf, overnightInputOf, overnightProblem, type OvernightDraft } from "@/lib/overnightDraftCore";
import { cancelOvernightRun } from "@/lib/overnightCancel";
import { runActive } from "@/lib/overnightCore";
import { runPhase } from "@/lib/overnightRunCore";
import { PortalUnreachable, portalFetch } from "@/lib/portalFetch";
import type { LiveTopic } from "@/lib/liveChangesCore";
import { useLiveHint, useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import { CHANGED, keepSaved, NOT_SAVED, type Section } from "./section";

const TOPICS: readonly LiveTopic[] = ["overnight"];
/** How often a run is read while it waits or runs, besides each change the database announces. */
const RUN_CHECK_MS = 30_000;
/** How soon a read that failed is tried again: the portal is unreachable, so no change hint will come either. */
const RETRY_MS = 5_000;

const NOT_STARTED = "The run could not start. Try again.", NOT_CANCELLED = "The run could not be cancelled. Try again.";
const sectionOf = (schedule: OvernightSchedule | null): Section<OvernightDraft> => ({ values: overnightDraftOf(schedule), version: schedule?.version ?? null, savedAt: schedule?.savedAt ?? null });
const count = (section: Section<OvernightDraft>) => countedOvernight(section.values);
const messageOf = (cause: unknown, otherwise: string) => cause instanceof PortalUnreachable ? cause.message : otherwise;

/**
 * The client's overnight run: when it starts, as it is typed, and the run that is waiting or going now. `loaded` is null
 * for a client whose days cannot be planned yet.
 *
 * A run is shown from the moment this page sees it until it is over, and then how it ended until that is closed. A run
 * that ended before the page was opened is not: what it found is on the Optimize page.
 */
export function useOvernightSettings(loaded: OvernightState | null, tell: (message: string) => void) {
  const latest = useMemo(() => sectionOf(loaded?.schedule ?? null), [loaded]), draft = useSyncedDraft(latest, latest, count), refresh = useLiveRefresh();
  const [saving, setSaving] = useState(false), [failed, setFailed] = useState<string | null>(null);
  const values = draft.draft.values, saved = draft.base.values, { version, savedAt } = draft.draft;

  // What the page last heard of the run; until then, what it was loaded with.
  const [heard, setHeard] = useState<Pick<OvernightState, "run" | "workerSilent"> | null>(null), [lost, setLost] = useState(false);
  const [watched, setWatched] = useState<string | null>(() => loaded?.run != null && runActive(loaded.run.status) ? loaded.run.runId : null);
  const [asking, setAsking] = useState<"starting" | "cancelling" | null>(null), [refused, setRefused] = useState<string | null>(null);
  const run = heard === null ? loaded?.run ?? null : heard.run, workerSilent = (heard ?? loaded)?.workerSilent ?? false;
  const active = run !== null && runActive(run.status), shown = run !== null && (active || run.runId === watched) ? run : null;
  useLiveHold(saving || asking !== null);

  // Only the answer to the newest question counts: a slow one would take the run back to an earlier day.
  const asked = useRef(0), mine = useRef<string | null>(null), latestWatched = useRef(watched);
  useEffect(() => { latestWatched.current = watched; }, [watched]);
  const hear = useCallback((next: Pick<OvernightState, "run" | "workerSilent">) => {
    setHeard(next);
    if (next.run === null) return;
    if (runActive(next.run.status)) setWatched(next.run.runId);
    else if (next.run.status === "CANCELLED" && next.run.runId === latestWatched.current && next.run.runId !== mine.current) {
      setWatched(null);
      tell("The run was cancelled elsewhere.");
    }
  }, [tell]);
  const load = useCallback(async () => {
    const question = ++asked.current;
    try {
      const answer = await readResponse(await portalFetch("/api/clients/overnight", { cache: "no-store" }), overnightState);
      if (question !== asked.current) return;
      setLost(false);
      hear(answer);
    } catch (cause) {
      if (question !== asked.current) return;
      if (!(cause instanceof PortalUnreachable)) console.error("The overnight run could not be read", cause);
      setLost(true);
    }
  }, [hear]);
  // Whether a worker is running changes with time, not with a write, so a run is also read on a slow timer.
  useLiveHint(TOPICS, () => { if (loaded !== null) void load(); });
  const every = loaded === null ? null : lost ? RETRY_MS : active ? RUN_CHECK_MS : null;
  useEffect(() => {
    if (every === null) return;
    const timer = setInterval(() => void load(), every);
    return () => clearInterval(timer);
  }, [every, load]);

  async function save(input: { enabled: boolean; time: string }) {
    setSaving(true);
    setFailed(null);
    try {
      const response = await portalFetch("/api/clients/overnight", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, expectedVersion: version }) });
      // Someone saved them first. The reload brings their values, and the bar then offers them.
      if (response.status === 409) { setFailed(CHANGED); refresh(); return; }
      keepSaved(draft, values, sectionOf(await readResponse(response, overnightSchedule)));
      tell("The overnight settings were saved.");
      refresh();
    } catch (cause) { setFailed(messageOf(cause, NOT_SAVED)); }
    finally { setSaving(false); }
  }

  async function start() {
    setAsking("starting");
    setRefused(null);
    try {
      const { run: queued } = await readResponse(await portalFetch("/api/clients/overnight/run", { method: "POST" }), overnightRunRequested);
      // An answer still on its way was asked for before this run was there.
      asked.current++;
      hear({ run: queued, workerSilent });
      void load();
    } catch (cause) { setRefused(messageOf(cause, NOT_STARTED)); }
    finally { setAsking(null); }
  }

  /** Cancels the run that is shown, and says whether it is over, by this or before it. */
  async function cancel(current: OvernightRun): Promise<boolean> {
    setAsking("cancelling");
    setRefused(null);
    mine.current = current.runId;
    try {
      const { run: over, ended } = await cancelOvernightRun(current.runId);
      asked.current++;
      hear({ run: over, workerSilent });
      if (over.status === "CANCELLED") setWatched(null);
      tell(ended ? over.status === "CANCELLED" ? "The run was already cancelled." : over.status === "FINISHED" ? "The run had already finished." : "The run had already stopped."
        : over.days.some(day => day.outcome === "PROPOSED") ? "The run was cancelled. Days already optimized stay for review." : "The run was cancelled.");
      return true;
    } catch (cause) { setRefused(messageOf(cause, NOT_CANCELLED)); return false; }
    finally { mine.current = null; setAsking(null); }
  }

  const changed = changedOvernight(values, saved), input = overnightInputOf(values, saved);
  return {
    schedule: {
      values, saved, savedAt, changed, problem: overnightProblem(values), failed, saving, edited: draft.edited, changedElsewhere: draft.changedElsewhere,
      change: (next: Partial<OvernightDraft>) => { setFailed(null); draft.setDraft(current => ({ ...current, values: { ...current.values, ...next } })); },
      discard: () => { setFailed(null); draft.setDraft(() => draft.base); },
      loadTheirs: () => { setFailed(null); draft.loadLatest(); },
      /** Saves what is typed; null while there is nothing to save, or it cannot be saved as it is. */
      save: saving || draft.changedElsewhere || changed.length === 0 || overnightProblem(values) !== null || input === null ? null : () => void save(input),
    },
    run: {
      shown, phase: shown === null ? null : runPhase(shown, workerSilent), active, lost, asking, refused, cancel,
      start: () => void start(),
      /** Puts away how a run ended. */
      close: () => setWatched(null),
    },
  };
}
export type OvernightSettings = ReturnType<typeof useOvernightSettings>;
