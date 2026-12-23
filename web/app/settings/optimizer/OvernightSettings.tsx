"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { z } from "zod";
import { errorMessage, overnightRun, overnightRunRequested, overnightSettings, overnightTimesSaved, readResponse } from "@/lib/contracts";
import { MAX_RUN_TIMES, runActive } from "@/lib/overnightCore";
import { PortalUnreachable, portalFetch } from "@/lib/portalFetch";
import CancelOvernightRun from "@/app/components/CancelOvernightRun";
import { useLiveHint } from "@/app/portal/LiveChanges";
import type { LiveTopic } from "@/lib/liveChangesCore";
import ui from "@/app/components/ui.module.css";
import styles from "./settings.module.css";

const OVERNIGHT_TOPICS: readonly LiveTopic[] = ["overnight"];
/** How often the runs are read while one is waiting or running, besides each change the database announces. */
const RUN_CHECK_MS = 30_000;
/** How soon a read that failed is tried again: the portal is unreachable, so no change hint will come either. */
const RETRY_MS = 5_000;

type Run = z.infer<typeof overnightRun>;
type Settings = z.infer<typeof overnightSettings>;

const STATUS_LABEL: Record<Run["status"], string> = { QUEUED: "Waiting for the Overnight Worker", RUNNING: "Running", FINISHED: "Finished",
  ABANDONED: "Stopped Before It Finished", CANCELLED: "Cancelled" };
/** What a queued run says when no worker has reported lately, so it would never start. */
export const NO_WORKER = "No overnight worker is running. Start the stack with docker compose up.";
const LOST_CONTACT = "Lost contact with the portal. Retrying.";

function statusLabel(run: Run, workerSilent: boolean): string {
  return run.status === "QUEUED" && workerSilent ? NO_WORKER : STATUS_LABEL[run.status];
}

function summary(run: Run): string {
  const waiting = run.days.filter(day => day.proposal?.state === "WAITING").length;
  const skipped = run.days.filter(day => day.outcome === "SKIPPED").length;
  const failed = run.days.filter(day => day.outcome === "FAILED").length;
  return `${run.days.length} day(s): ${waiting} waiting for approval, ${skipped} skipped, ${failed} failed`;
}

function dayText(day: Run["days"][number]): string {
  if (day.proposal === null) return `${day.outcome === "SKIPPED" ? "Skipped" : "Failed"}: ${day.message ?? "no reason recorded"}`;
  const state = { WAITING: "improvement waiting for approval", APPLIED: "applied", REFUSED: "can no longer be applied", DENIED: "denied", NOTHING_TO_APPLY: "no improvement found" };
  return state[day.proposal.state];
}

/** The card's settings, or why they could not be read. */
async function fetchSettings(): Promise<{ settings: Settings } | { error: string }> {
  try { return { settings: await readResponse(await portalFetch("/api/clients/overnight", { cache: "no-store" }), overnightSettings) }; }
  catch (error) { return { error: error instanceof PortalUnreachable ? LOST_CONTACT : errorMessage(error) }; }
}

/** A client's overnight optimization: when it runs, "Run Now", and what the latest runs proposed. */
/** `zoneLabel` names the client's clock, which run times are in; null while the client has no branch to take it from. */
export default function OvernightSettings({ initialTimes, zoneLabel }: { initialTimes: string[]; zoneLabel: string | null }) {
  // The run times as the page last loaded them, which a change made elsewhere reloads; a save's own answer shows until
  // that reload arrives.
  const [saved, setSaved] = useState<{ from: string[]; times: string[] } | null>(null);
  const times = saved !== null && saved.from === initialTimes ? saved.times : initialTimes;
  const [added, setAdded] = useState("");
  const [runs, setRuns] = useState<Run[]>([]);
  // Unknown until the first answer: no run is called stuck before the portal has said whether a worker is running.
  const [workerSilent, setWorkerSilent] = useState(false);
  const [status, setStatus] = useState<{ kind: "saved" | "error"; text: string } | null>(null);
  // Why the last refresh failed; cleared by the next one that works, so a portal restart does not leave a stale error.
  const [pollError, setPollError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((read: Awaited<ReturnType<typeof fetchSettings>>) => {
    if ("error" in read) { setPollError(read.error); return; }
    setRuns(read.settings.runs); setWorkerSilent(read.settings.workerSilent); setPollError(null);
  }, []);
  const load = useCallback(() => fetchSettings().then(apply), [apply]);
  useEffect(() => { void fetchSettings().then(apply); }, [apply]);
  const current = runs.find(run => runActive(run.status)) ?? null;
  // The runs are read again when the database announces an overnight change, so a run's days appear as it makes them.
  // While a run is queued or running, a slow timer reads them too: whether a worker is running changes with time, not
  // with a write, and a hint is lost while the stream is down. After a failed read the page tries again soon.
  useLiveHint(OVERNIGHT_TOPICS, () => { void load(); });
  const every = pollError !== null ? RETRY_MS : current !== null ? RUN_CHECK_MS : null;
  useEffect(() => {
    if (every === null) return;
    const timer = setInterval(() => { void load(); }, every);
    return () => clearInterval(timer);
  }, [every, load]);

  async function save(next: string[]) {
    setBusy(true); setStatus(null);
    try {
      const response = await portalFetch("/api/clients/overnight", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ times: next }) });
      const answer = await readResponse(response, overnightTimesSaved);
      setSaved({ from: initialTimes, times: answer.times }); setAdded("");
      setStatus({ kind: "saved", text: answer.times.length === 0 ? "Overnight runs are manual only." : "Run times saved." });
    } catch (error) { setStatus({ kind: "error", text: errorMessage(error) }); }
    finally { setBusy(false); }
  }

  async function runNow() {
    setBusy(true); setStatus(null);
    try {
      const requested = await readResponse(await portalFetch("/api/clients/overnight/run", { method: "POST" }), overnightRunRequested);
      setStatus({ kind: "saved", text: requested.alreadyActive ? "A run is already queued or running." : "Run queued." });
      await load();
    } catch (error) { setStatus({ kind: "error", text: errorMessage(error) }); }
    finally { setBusy(false); }
  }

  return (
    <section className={ui.card} aria-label="Overnight Optimization">
      <h2>Overnight Optimization</h2>
      <p className={ui.sectionLabel}>
        Proposes an optimized day for every day with a visit booked, from the day after the run, in each of this client&apos;s metros: ten weekdays, or the booking horizon and any later booked day when the horizon follows the schedule. Improvements wait on the
        dispatch board for a dispatcher to apply them. A run re-plans booked visits only: work orders in Unassigned are placed by a dispatcher. {zoneLabel === null ? "Times follow the client's time zone, which comes from its main branch; add a branch to set it." : `Times are ${zoneLabel}.`}
      </p>
      <div className={styles.times}>
        {times.length === 0 && <span>Manual only: runs start with Run Now.</span>}
        {times.map(time => <span key={time} className={styles.time}>{time}
          <button type="button" className={ui.iconButton} aria-label={`Remove ${time}`} disabled={busy} onClick={() => void save(times.filter(item => item !== time))}>x</button>
        </span>)}
      </div>
      <div className={styles.actions}>
        <label>Add a Run Time <input type="time" value={added} onChange={event => setAdded(event.target.value)} /></label>
        <button type="button" className={ui.button} disabled={busy || added === "" || times.includes(added) || times.length >= MAX_RUN_TIMES}
          onClick={() => void save([...times, added].sort())}>Add</button>
        <button type="button" className={`${ui.button} ${ui.buttonBrand}`} disabled={busy || current !== null} onClick={() => void runNow()}>Run Now</button>
        {current !== null && <CancelOvernightRun key={current.runId} runId={current.runId} buttonClass={ui.button} confirmButtonClass={`${ui.button} ${ui.buttonBrand}`}
          questionClass={styles.actions}
          onDone={message => { setStatus({ kind: "saved", text: message }); void load(); }}
          onError={message => setStatus({ kind: "error", text: message })} />}
        {status && <p role={status.kind === "error" ? "alert" : "status"} className={status.kind === "error" ? styles.error : styles.saved}>{status.text}</p>}
        {pollError && <p role="alert" className={styles.error}>{pollError}</p>}
      </div>
      <div className={styles.runs}>
        {runs.length === 0 && <span>No runs yet.</span>}
        {runs.map(run => <details key={run.runId} open={run.status === "RUNNING"}>
          <summary>
            {run.trigger === "MANUAL" ? "Run Now" : `Scheduled ${new Date(run.scheduledFor ?? run.createdAt).toLocaleString()}`}
            {" | "}{statusLabel(run, workerSilent)}{" | "}{summary(run)}
          </summary>
          <ul>{run.days.map(day => <li key={`${day.metroId}|${day.serviceDate}`}>
            <Link href={`/work-orders/optimize?metroId=${encodeURIComponent(day.metroId)}&date=${day.serviceDate}`}>{day.metroId} {day.serviceDate}</Link>: {dayText(day)}
          </li>)}</ul>
        </details>)}
      </div>
    </section>
  );
}
