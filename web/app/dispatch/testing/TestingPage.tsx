"use client";

import { z } from "zod";
import { readResponse, testRun, testHistory, testConfig, testRadiusMi, errorMessage, type testAttempt, type testHorizon, type testInput, type testSetup } from "@/lib/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { calendarDateInTz } from "@/lib/date";
import { DEFAULT_TEST_CONFIG, TEST_RADIUS_PRESETS, type SlotOffer, type TestConfig, type TestConfigInput } from "@/lib/bookingTestCore";
import { FAKE_SERVICE_CODES } from "@/lib/fakeDataCore";
import type { OptimizationRun } from "@/lib/savedEngineRun";
import ApiProposalReview, { type ApiProposal } from "@/app/dispatch/ApiProposalReview";
import type { BoardAppointment, BoardTechnician } from "@/app/dispatch/types";
import Link from "next/link";
import { PageHeader } from "@/app/portal/ui";
import styles from "./testing.module.css";

const DispatchMap = dynamic(() => import("@/app/dispatch/DispatchMap"), { ssr: false, loading: () => <p>Loading road routes...</p> });
const NO_TECHNICIANS: BoardTechnician[] = [];
const NO_APPOINTMENTS: BoardAppointment[] = [];
interface GenerationProgress { acceptedCount: number; targetCount: number; candidatesTried: number; batches: number; elapsedMs: number;
  completedAt: string | null; consecutiveNoProgressBatches: number }
interface RunSummary { id: string; status: string; createdAt: string; config: TestConfig; purgedAt: string | null; purgedCount: number | null;
  generation: GenerationProgress | null }
type Attempt = z.infer<typeof testAttempt>;
type Horizon = z.infer<typeof testHorizon>;
type Setup = z.infer<typeof testSetup>;
interface Run extends RunSummary {
  revision: number; error: string | null; horizon: string[]; currentHorizon: Horizon; timeZone: string;
  requests: Array<{ id: string; ordinal: number; input: z.infer<typeof testInput>; status: string;
    offers: SlotOffer[]; selected: SlotOffer | null; elapsedMs: number; serviceDate: string | null;
    startedAt: string | null; error: string | null; attempts: Attempt[] }>;
  previews: Array<{ id: string; serviceDate: string; optimizationId: string | null; result: OptimizationRun | ApiProposal | null; error: string | null }>;
}
async function api<T>(schema: z.ZodType<T>, body?: object, id?: string) {
  const response = await fetch(`/api/dispatch/testing${id ? `?id=${encodeURIComponent(id)}` : ""}`, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
  } : { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  return readResponse(response, schema);
}
/** An offered window on the run's metro's clock. */
function windowLabel(offer: SlotOffer, timeZone: string) {
  const format = (value: string) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(value));
  return `${offer.date}: ${format(offer.windowStart)} to ${format(offer.windowEnd)}`;
}
/** The stages of a request's latest search, or null when none of its attempts recorded them (a run from before they were). */
function lastStages(attempts: readonly Attempt[]) {
  return [...attempts].reverse().find(attempt => attempt.stages)?.stages ?? null;
}
function searchedDays(stages: Attempt["stages"]) {
  if (!stages) return "not measured";
  const first = stages.searchedDates[0], last = stages.searchedDates.at(-1), count = stages.searchedDates.length;
  return first === last ? `${first} (1 day)` : `${first} to ${last} (${count} days)`;
}
function refinementTime(stages: Attempt["stages"]) {
  if (stages?.refinementMs !== undefined) return `${stages.refinementMs} ms${stages.refinement && stages.refinement !== "COMPLETE" ? ` (${stages.refinement.toLowerCase()})` : ""}`;
  // A refinement that never started has no time; one the scheduler did not time is not measured.
  if (stages?.refinement === "SKIPPED" || stages?.refinement === "SHED") return `not run (${stages.refinement.toLowerCase()})`;
  return "not measured";
}
function horizonLabel(horizon: Horizon | undefined, timeZone: string | null) {
  if (horizon === undefined) return "loading";
  if (horizon === null) return "unavailable (the client has no branch, or its booking settings or schedule could not be read; see the web log)";
  return `${horizon.dates.join(", ")} (${horizon.mode === "DYNAMIC" ? "dynamic" : "fixed"} horizon${timeZone === null ? "" : `, ${timeZone}`})`;
}
const mean = (values: number[]) => values.length ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(1) : "n/a";
function duration(ms: number) {
  const seconds = Math.floor(ms / 1000), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m ${seconds % 60}s` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}
function generationStatus(run: Run) {
  if (!run.generation) return "Address generation was completed by the legacy runner.";
  const accounts = run.config.source === "ACCOUNTS";
  if (run.generation.completedAt) return `${accounts ? "Accounts chosen" : "Address generation complete"}. Booking is underway or ready to continue.`;
  if (run.status === "RUNNING") return accounts ? "Choosing accounts." : "Searching for routable addresses.";
  if (run.status === "STOPPED") return "Address generation stopped.";
  if (run.status === "PAUSED") return run.error ? "Address generation failed and is paused." : "Address generation paused.";
  return `Address generation ${run.status.toLowerCase()}.`;
}
export default function TestingPage() {
  const [config, setConfig] = useState<TestConfigInput>({ ...DEFAULT_TEST_CONFIG, weights: [...DEFAULT_TEST_CONFIG.weights] });
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [horizon, setHorizon] = useState<Horizon | undefined>(undefined);
  // What a new run for the active client books, and on which clock; null while it has no branch.
  const [setup, setSetup] = useState<Setup | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [driving, setDriving] = useState(false);
  const continueRef = useRef(false), mounted = useRef(true), newId = useRef<string | null>(null);
  const pollingRunId = run?.status === "RUNNING" ? run.id : null;
  const refreshHistory = useCallback(async () => { const data = await api(testHistory); setRuns(data.runs); setHorizon(data.horizon); setSetup(data.setup); }, []);
  useEffect(() => {
    mounted.current = true;
    void api(testHistory).then(async data => {
      setRuns(data.runs); setHorizon(data.horizon); setSetup(data.setup);
      const id = new URLSearchParams(window.location.search).get("run"); if (id) setRun(await api(testRun, undefined, id));
    }).catch(e => setError(errorMessage(e)));
    const halt = () => { continueRef.current = false; }; window.addEventListener("pagehide", halt);
    return () => { mounted.current = false; halt(); window.removeEventListener("pagehide", halt); };
  }, []);
  useEffect(() => {
    if (!pollingRunId) return;
    const timer = setInterval(() => { void api(testRun, undefined, pollingRunId).then(data => { if (mounted.current) setRun(data); }).catch(e => setError(errorMessage(e))); }, 2000);
    return () => clearInterval(timer);
  }, [pollingRunId]);
  async function drive(initial: Run) {
    continueRef.current = true; setDriving(true); let current = initial;
    try { while (continueRef.current && mounted.current && current.status === "RUNNING") { current = await api(testRun, { id: current.id, action: "advance", revision: current.revision }); if (mounted.current) setRun(current); } }
    catch (e) { setError(`${errorMessage(e)} Progression halted. Reload progress and explicitly Resume to reconcile before retrying.`); continueRef.current = false; }
    finally { if (mounted.current) { setDriving(false); void refreshHistory(); } }
  }
  async function start() {
    setBusy(true); setError(null);
    try {
      newId.current ??= crypto.randomUUID();
      const created = await api(testRun, { id: newId.current, action: "create", config }); setRun(created);
      window.history.replaceState(null, "", `?run=${created.id}`); void refreshHistory(); newId.current = null;
      const current = await api(testRun, { id: created.id, action: "resume" }); setRun(current); void drive(current);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  async function control(action: "resume" | "pause" | "stop") {
    if (!run) return; if (action !== "resume") continueRef.current = false; setBusy(true); setError(null);
    try { const current = await api(testRun, { id: run.id, action }); setRun(current); if (action === "resume") void drive(current); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  async function purge() {
    if (!run || !window.confirm("Delete only the generated appointments and booking records for this saved run? Open days are re-timed without the deleted visits.")) return;
    setBusy(true); setError(null);
    try { const current = await api(testRun, { id: run.id, action: "purge" }); setRun(current); await refreshHistory(); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  async function load(id: string) { setError(null); try { setRun(await api(testRun, undefined, id)); window.history.replaceState(null, "", `?run=${id}`); } catch (e) { setError(errorMessage(e)); } }
  const booked = run?.requests.filter(request => request.status === "BOOKED") ?? [];
  const noOffer = run?.requests.filter(request => request.status === "NO_OFFER") ?? [];
  const completed = [...booked, ...noOffer];
  const routeDates = [...new Set(booked.flatMap(request => request.serviceDate ? [request.serviceDate] : []))].sort();
  const stagesByRequest = new Map(run?.requests.map(request => [request.id, lastStages(request.attempts)]) ?? []);
  const measured = (pick: (stages: NonNullable<Attempt["stages"]>) => number | undefined) => {
    const values = [...stagesByRequest.values()].flatMap(stages => { const value = stages ? pick(stages) : undefined; return value === undefined ? [] : [value]; });
    return values.length ? `${mean(values)} ms (${values.length})` : "not measured";
  };
  const daysUntil = run === null ? [] : booked.flatMap(request => request.serviceDate && request.startedAt
    ? [(Date.parse(request.serviceDate) - Date.parse(calendarDateInTz(new Date(request.startedAt), run.timeZone))) / 86400000] : []);
  const accountsSetup = setup?.source === "ACCOUNTS";
  return <div className={styles.page}>
    <PageHeader crumbs={["Booking test", "Sequential booking test"]} title="Sequential booking test"
      description="Book distinct real addresses across the active client's service area with the current booking search, then review the road routes those bookings produce. Runs never optimize." />
    <p><strong>Booking horizon today:</strong> {horizonLabel(run ? run.currentHorizon : horizon, run ? run.timeZone : setup?.timeZone ?? null)}.</p>
    {setup === null && <p role="status" className={styles.warning}>The active client has no branch yet, so it has no service area to test. Add a branch first.</p>}
    <section className={styles.panel}><h2>New run</h2><fieldset disabled={busy || driving} className={styles.controls}>
      <label>Requests<input type="number" min="1" max="100" value={config.count} onChange={event => setConfig({ ...config, count: Number(event.target.value) })} /></label>
      <label>Random seed (optional)<input type="number" min="0" max="4294967295" value={config.seed ?? ""} placeholder="Generated securely" onChange={event => setConfig({ ...config, seed: event.target.value === "" ? null : Number(event.target.value) })} /></label>
      <label>Generation radius<select value={config.radiusMi} onChange={event => setConfig({ ...config, radiusMi: testRadiusMi.parse(Number(event.target.value)) })}>
        {TEST_RADIUS_PRESETS.map(radius => <option key={radius} value={radius}>{radius} miles</option>)}</select></label>
      <label>Offer selection<select value={config.policy} onChange={event => setConfig({ ...config, policy: testConfig.shape.policy.parse(event.target.value) })}>
        <option value="earliest">Earliest offered window</option><option value="first">Scheduler&apos;s first offer</option><option value="random">Seeded random</option></select></label>
      {!accountsSetup && FAKE_SERVICE_CODES.map((code, index) => <label key={code}>{code.replaceAll("_", " ")} weight<input type="number" min="0" max="100" value={config.weights[index]} onChange={event => setConfig({ ...config, weights: config.weights.map((weight, item) => item === index ? Number(event.target.value) : weight) })} /></label>)}
      <button onClick={() => void start()}>Start new run</button>
    </fieldset>
      {accountsSetup && <p>Each request books a different one of this client&apos;s {setup.locatedAccounts.toLocaleString()} located WaterFlex accounts, chosen at random within the radius of its branches, and asks for a reason code drawn in the proportions of its work order history.</p>}
      <p>A blank seed generates and saves a cryptographically random unsigned seed. An explicit seed reproduces {accountsSetup ? "the accounts chosen" : "candidate order"} when the map, Nominatim data, and database state are unchanged.</p></section>
    <section className={styles.panel}><label>Run history<select aria-label="Run history" value={run?.id ?? ""} disabled={busy || driving} onChange={event => { if (event.target.value) void load(event.target.value); }}>
      <option value="">Choose a saved run</option>{runs.map(item => <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString()} | {item.status} | {item.config.radiusMi} mi | {item.generation && !item.generation.completedAt ? `${item.generation.acceptedCount}/${item.generation.targetCount} addresses | ` : ""}seed {item.config.seed} | {item.id.slice(0, 8)}</option>)}</select></label>
      {run && <><h2>{run.status} {driving ? "(progressing in this tab)" : ["COMPLETED", "STOPPED", "PURGED"].includes(run.status) ? "(saved history)" : "(read-only until Resume)"}</h2>
        <p>Run {run.id} | {run.config.source === "ACCOUNTS" ? "WaterFlex accounts" : "generated addresses"} | {run.config.policy} | {run.config.radiusMi}-mile generation radius | seed {run.config.seed}</p>
        <div className={styles.controls}>
          <button disabled={busy || driving || ["COMPLETED", "STOPPED", "PURGED"].includes(run.status)} onClick={() => void control("resume")}>Resume</button>
          <button disabled={busy || run.status !== "RUNNING"} onClick={() => void control("pause")}>Pause</button>
          <button disabled={busy || ["COMPLETED", "STOPPED", "PURGED"].includes(run.status)} onClick={() => void control("stop")}>Stop</button>
          <button disabled={busy} onClick={() => void load(run.id)}>Reload progress</button>
          <button className={styles.danger} disabled={busy || driving || !["PAUSED", "STOPPED", "COMPLETED", "PURGED"].includes(run.status)} onClick={() => void purge()}>Delete generated appointments</button>
        </div>
        {run.purgedAt && <p>Purged {run.purgedCount ?? 0} generated appointment(s) at {new Date(run.purgedAt).toLocaleString()}. This cleanup is complete and idempotent.</p>}
        <p>Pause and Stop finish the current operation. Stop is final. Purge removes only this run&apos;s generated booking records.</p>
        {run.generation && <section className={styles.generation} aria-labelledby="generation-heading"><h3 id="generation-heading">{run.config.source === "ACCOUNTS" ? "Choosing accounts" : "Finding routable addresses"}</h3>
          <progress aria-label={run.config.source === "ACCOUNTS" ? "Choosing accounts" : "Finding routable addresses"} max={run.generation.targetCount} value={run.generation.acceptedCount} />
          <p aria-live="polite"><strong>{run.generation.acceptedCount} of {run.generation.targetCount} addresses ready.</strong> {generationStatus(run)}</p>
          <p>{run.generation.candidatesTried} candidates examined in {run.generation.batches} batches. Active elapsed time: {duration(run.generation.elapsedMs)}.</p>
          {run.generation.consecutiveNoProgressBatches >= 3 && !run.generation.completedAt && <p role="status" className={styles.warning}>No new addresses were found in the last {run.generation.consecutiveNoProgressBatches} batches. Searching will continue until you Pause or Stop the run.</p>}
        </section>}
        <div className={styles.stats}><span>Requested <strong>{run.config.count}</strong></span><span>Booked <strong>{booked.length}</strong></span><span>No offer <strong>{noOffer.length}</strong></span>
          <span>Errors <strong>{run.requests.filter(request => request.status === "ERROR").length}</strong></span><span>Offer availability <strong>{completed.length ? `${(100 * booked.length / completed.length).toFixed(1)}%` : "n/a"}</strong></span>
          <span>Mean offers / completed request <strong>{mean(completed.map(request => request.offers.length))}</strong></span><span>Mean booking latency <strong>{mean(booked.map(request => request.elapsedMs / 1000))} s</strong></span><span>Mean days until service <strong>{mean(daysUntil)}</strong></span>
          <span>Mean insertion <strong>{measured(stages => stages.insertionMs)}</strong></span><span>Mean refinement <strong>{measured(stages => stages.refinementMs)}</strong></span></div>
        {run.error && <p role="alert" className={styles.error}>{run.error}</p>}
        <div className={styles.scroll}><table><thead><tr><th>#</th><th>Location</th><th>Service</th><th>Offered windows</th><th>Chosen window</th><th>Outcome</th><th>Searched days</th><th>Insertion</th><th>Refinement</th><th>Elapsed</th></tr></thead><tbody>
          {run.requests.map(request => <tr key={request.id}><td>{request.ordinal + 1}</td><td>{request.input.location.accountNumber !== undefined && <>Account {request.input.location.accountNumber}<br /></>}{request.input.location.line1}<br />{request.input.location.city}, {request.input.location.state} {request.input.location.postalCode}</td><td>{request.input.serviceCode.replaceAll("_", " ")}</td>
            <td>{request.offers.map(offer => <div key={offer.offerId}>{windowLabel(offer, run.timeZone)}</div>)}</td><td>{request.selected ? windowLabel(request.selected, run.timeZone) : "None"}</td><td>{request.status}{request.error && <div className={styles.error}>{request.error}</div>}</td>
            <td>{searchedDays(stagesByRequest.get(request.id) ?? null)}</td>
            <td>{stagesByRequest.get(request.id)?.insertionMs !== undefined ? `${stagesByRequest.get(request.id)?.insertionMs} ms` : "not measured"}</td>
            <td>{refinementTime(stagesByRequest.get(request.id) ?? null)}</td><td>{(request.elapsedMs / 1000).toFixed(1)} s</td></tr>)}</tbody></table></div>
        <h2>Routes</h2><p>Each booked day&apos;s current road routes, as the booking search placed every visit. They follow the live schedule.</p>
        {!routeDates.length && <p>Routes appear after requests are booked.</p>}
        {routeDates.map(date => <article key={date} className={styles.preview} aria-label={`Routes for ${date}`}><h3>{date}</h3>
          <div className={styles.testMap}><DispatchMap technicians={NO_TECHNICIANS} appointments={NO_APPOINTMENTS} timezone={run.timeZone} metroId={run.config.metroId} date={date} /></div>
          <Link href={`/work-orders/schedule?date=${date}`}>View schedule</Link>{" | "}<Link href={`/work-orders/optimize?date=${date}`}>Open the day in Optimize</Link>
        </article>)}
        {run.previews.length > 0 && <><h2>Saved proposals</h2><p>This run predates booking-only tests and saved a daily optimization proposal per day.</p>
          {run.previews.map(preview => {
            const saved = preview.result;
            // An older run's preview is the client's daily proposal for the day, applied as on the dispatch board.
            if (saved !== null && "proposalId" in saved) return <article key={preview.id} className={styles.preview}><h3>{preview.serviceDate}</h3>
              {preview.error && <p className={styles.error}>{preview.error}</p>}
              <ApiProposalReview proposal={saved} timezone={run.timeZone} technicianName={id => id} onApplied={async () => setRun(await api(testRun, undefined, run.id))} />
            </article>;
            // A run saved before the public API holds an engine optimization run, which can no longer be applied.
            return <article key={preview.id} className={styles.preview}><h3>{preview.serviceDate}</h3>{preview.error && <p className={styles.error}>{preview.error}</p>}
              {saved && <p>Saved engine preview {saved.run_id}: {saved.status.toLowerCase()}, {saved.appointments_moved} appointment(s) moved. Engine previews can no longer be applied.</p>}
            </article>;
          })}</>}</>}
    </section>{error && <p role="alert" className={styles.error}>{error}</p>}
  </div>;
}
