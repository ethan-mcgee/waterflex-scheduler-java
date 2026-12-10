"use client";

import { apiProposal, apiProposals, cancelOutcome, errorMessage, readResponse } from "@/lib/contracts";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import styles from "@/app/dispatch/dispatch.module.css";
import { PageHeader } from "@/app/portal/ui";
import type { BoardAppointment, BoardTechnician } from "@/app/dispatch/types";
import type { ApiProposal } from "@/app/dispatch/ApiProposalReview";
import type { GeometryResult, MapView } from "@/app/dispatch/DispatchMap";
import type { GeometryResponse } from "@/lib/dispatchGeometry";
import OptimizePanel, { type Phase } from "@/app/dispatch/OptimizePanel";
import type { Metric, PlanMetrics } from "@/app/dispatch/PlanTiles";
import MapViewSwitch from "@/app/dispatch/MapViewSwitch";
import MapLegend from "@/app/dispatch/MapLegend";
import ChangesPanel from "@/app/dispatch/ChangesPanel";
import StopDetail, { type StopPlacement } from "@/app/dispatch/StopDetail";
import { longDate, shiftDate, shortDate } from "@/app/dispatch/format";
import { changedAppointmentIds, changedRouteTechnicianIds } from "@/lib/planDiff";
import { DISPATCH_DAY_COOKIE, DISPATCH_PLAN_COOKIE, DISPATCH_VIEW_COOKIE, forgottenCookie, planToOpen, sessionCookie, type DispatchPlanView } from "@/lib/dispatchMemoryCore";

const DispatchMap = dynamic(() => import("@/app/dispatch/DispatchMap"), { ssr: false, loading: () => <div className={styles.mapLoading}>Loading map...</div> });

type BoardProps = { metroId: string; metroName: string; timezone: string; date: string; searchSeconds: number | null;
  technicians: BoardTechnician[]; appointments: BoardAppointment[];
  /** The optimized plan left on the board earlier this session, and the map view it was shown in, to open again. */
  rememberedPlan: string | null; rememberedView: DispatchPlanView | null };

const LOADING: Metric = { state: "loading" };
const committable = (proposal: ApiProposal) => proposal.decision === "IMPROVED" && proposal.state === "OPEN";

/** Tile numbers from a plan's geometry: loading until it arrives, unavailable with the reason when it cannot be drawn or priced. */
function metricsOf(result: GeometryResult | null, knownCost?: number): PlanMetrics {
  const cost: Metric | null = knownCost === undefined ? null : { state: "known", value: knownCost };
  if (result === null) return { costCents: cost ?? LOADING, seconds: LOADING, meters: LOADING };
  if ("error" in result) {
    const unavailable: Metric = { state: "unavailable", reason: result.error };
    return { costCents: cost ?? unavailable, seconds: unavailable, meters: unavailable };
  }
  const { totals } = result.geometry;
  if (totals === undefined) {
    const unreported: Metric = { state: "unavailable", reason: "The server did not report route totals." };
    return { costCents: cost ?? unreported, seconds: unreported, meters: unreported };
  }
  return { seconds: { state: "known", value: totals.seconds }, meters: { state: "known", value: totals.meters },
    costCents: cost ?? (totals.costCents === null ? { state: "unavailable", reason: totals.costUnavailableReason ?? "The day could not be priced." } : { state: "known", value: totals.costCents }) };
}

/** Which anchors the shown plan's routes use, so the legend lists only what the map draws. */
function anchorsShown(geometry: GeometryResponse | null): { homes: boolean; depot: boolean } {
  if (geometry === null) return { homes: false, depot: false };
  const anchors = (geometry.endpoints ?? []).flatMap(endpoint => [endpoint.departure, endpoint.returnTo]);
  return { homes: anchors.includes("HOME"), depot: anchors.includes("DEPOT") };
}

function DateStepper({ metroId, date }: { metroId: string; date: string }) {
  const router = useRouter();
  const go = (next: string) => { if (next) router.push(`/work-orders/optimize?metroId=${encodeURIComponent(metroId)}&date=${next}`); };
  return <div className={styles.stepper}>
    <button type="button" aria-label="Previous day" onClick={() => go(shiftDate(date, -1))}>
      <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
    </button>
    <label className={styles.stepperDate}><span className={styles.visuallyHidden}>Dispatch date</span><span aria-hidden="true">{shortDate(date)}</span>
      <input type="date" value={date} onChange={event => go(event.target.value)} /></label>
    <button type="button" aria-label="Next day" onClick={() => go(shiftDate(date, 1))}>
      <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
    </button>
  </div>;
}

/** The map-first dispatch board: the day's routes, and optimizing them through the public scheduling API. */
export default function DispatchBoard({ metroId, metroName, timezone, date, searchSeconds, technicians, appointments, rememberedPlan, rememberedView }: BoardProps) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "ready" });
  // What to open on arrival, as the board mounted: a later refresh does not open a plan again.
  const [arrival] = useState({ plan: rememberedPlan, view: rememberedView });
  const phaseKind = useRef<Phase["kind"]>(phase.kind);
  useEffect(() => { phaseKind.current = phase.kind; }, [phase.kind]);
  const [error, setError] = useState<string | null>(null);
  const [currentGeometry, setCurrentGeometry] = useState<GeometryResult | null>(null);
  const [proposalGeometry, setProposalGeometry] = useState<GeometryResult | null>(null);
  const [view, setView] = useState<MapView>("current");
  const [focus, setFocus] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ id: string; plan: "current" | "proposal" } | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  /** The running optimization's scheduler request, so the dispatcher can cancel it; null when none is running. */
  const [running, setRunning] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const showResult = useCallback((proposal: ApiProposal) => {
    setProposalGeometry(null); setCommitError(null); setFocus(null); setSelected(null);
    setView(committable(proposal) ? "compare" : "current");
    // An improved proposal is mapped before its result shows; anything else has no optimized routes to draw.
    setPhase(committable(proposal) ? { kind: "running", step: "mapping", startedAt: Date.now(), proposal } : { kind: "result", proposal });
  }, []);

  // The day on screen is remembered for this session, so the board reopens on it after the dispatcher leaves.
  useEffect(() => { document.cookie = sessionCookie(DISPATCH_DAY_COOKIE, date); }, [date]);

  useEffect(() => {
    const request = new AbortController();
    void fetch(`/api/dispatch/proposals?${new URLSearchParams({ metroId, date })}`, { cache: "no-store", signal: request.signal })
      .then(response => readResponse(response, apiProposals))
      .then(({ proposals }) => {
        // The plan the dispatcher left here, in the view they left it in; else an overnight improvement waiting for a
        // dispatcher, compared with the current plan. Nothing opens over a run the dispatcher has already started.
        const open = planToOpen(proposals, arrival.plan);
        if (open === null || request.signal.aborted || phaseKind.current !== "ready") return;
        setPhase({ kind: "result", proposal: open.proposal });
        setView(open.left ? arrival.view ?? "compare" : "compare");
      })
      .catch((cause: unknown) => { if (!request.signal.aborted) setError(errorMessage(cause)); });
    return () => request.abort();
  }, [metroId, date, arrival]);

  // An optimized plan on the board is remembered for this session, so it opens again on return; Discard, Commit and a
  // new run forget it.
  const leftPlan = phase.kind === "result" && committable(phase.proposal) ? phase.proposal.proposalId : null;
  useEffect(() => { if (leftPlan !== null) document.cookie = sessionCookie(DISPATCH_PLAN_COOKIE, leftPlan); }, [leftPlan]);
  const forgetPlan = () => { document.cookie = forgottenCookie(DISPATCH_PLAN_COOKIE); };
  /** Shows a plan on the map as the dispatcher chose, and remembers the choice for this session. */
  const chooseView = (next: MapView) => { setView(next); document.cookie = sessionCookie(DISPATCH_VIEW_COOKIE, next); };

  const proposal = phase.kind === "result" ? phase.proposal : phase.kind === "running" ? phase.proposal : null;
  const mappedProposalId = proposal !== null && committable(proposal) ? proposal.proposalId : null;
  const changes = useMemo(() => proposal?.changes ?? [], [proposal]);
  const changedStops = useMemo(() => changedAppointmentIds(changes), [changes]);
  const changedRoutes = useMemo(() => changedRouteTechnicianIds(changes), [changes]);
  const names = useMemo(() => new Map(technicians.map(tech => [tech.id, tech.name])), [technicians]);

  const onCurrentGeometry = useCallback((result: GeometryResult) => setCurrentGeometry(result), []);
  const onProposalGeometry = useCallback((result: GeometryResult) => {
    setProposalGeometry(result);
    setPhase(current => current.kind === "running" && current.step === "mapping" && current.proposal !== null ? { kind: "result", proposal: current.proposal } : current);
  }, []);
  const onSelectStop = useCallback((id: string, plan: "current" | "proposal") => setSelected({ id, plan }), []);

  async function optimize() {
    const startedAt = Date.now();
    setError(null); setCommitError(null); setProposalGeometry(null); setView("current"); setFocus(null); setSelected(null);
    forgetPlan();
    setPhase({ kind: "running", step: "optimizing", startedAt, proposal: null });
    const requestId = crypto.randomUUID();
    setRunning(requestId); setCancelling(false);
    try {
      const response = await fetch("/api/dispatch/proposals", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ metroId, date, requestId }) });
      setRunning(null);
      setPhase({ kind: "running", step: "checking", startedAt, proposal: null });
      showResult(await readResponse(response, apiProposal));
    } catch (cause) {
      setError(errorMessage(cause));
      setPhase({ kind: "ready" });
    } finally {
      setRunning(null); setCancelling(false);
    }
  }

  /** Asks the scheduler to stop the running optimization; the optimize call then ends with the cancellation. */
  async function cancel() {
    if (running === null) return;
    setCancelling(true);
    try {
      const response = await fetch("/api/dispatch/proposals/cancel", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: running }) });
      await readResponse(response, cancelOutcome);
    } catch (cause) {
      setError(errorMessage(cause));
      setCancelling(false);
    }
  }

  async function commit() {
    if (proposal === null || !committable(proposal)) return;
    if (!window.confirm(`Commit the optimized plan? ${proposal.changes.length} visit(s) change.`)) return;
    setCommitting(true); setCommitError(null); setError(null);
    try {
      const response = await fetch("/api/dispatch/proposals/commit", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposalId: proposal.proposalId }) });
      const applied = await readResponse(response, apiProposal);
      forgetPlan();
      setPhase({ kind: "result", proposal: applied });
      setView("current"); setFocus(null); setSelected(null); setProposalGeometry(null); setCurrentGeometry(null);
      setRevision(value => value + 1);
      router.refresh();
    } catch (cause) { setCommitError(errorMessage(cause)); }
    finally { setCommitting(false); }
  }

  function discard() {
    forgetPlan();
    setPhase({ kind: "ready" }); setProposalGeometry(null); setView("current"); setFocus(null); setSelected(null); setCommitError(null);
  }

  const blockers: ReactNode[] = [];
  if (technicians.length === 0) blockers.push("No technicians are assigned to this metro on this day.");
  else if (appointments.length === 0) blockers.push("No visits are booked on this day.");
  for (const appointment of appointments)
    if (appointment.lat === null || appointment.lng === null)
      blockers.push(<><strong>{appointment.customerName}</strong>: <span>Location data missing. Routing is blocked.</span></>);
  const skipped = currentGeometry !== null && "geometry" in currentGeometry ? currentGeometry.geometry.skippedTechnicianDays ?? [] : [];
  const warnings = skipped.map(day => `${names.get(day.technicianId) ?? day.technicianId}'s day will be left out: ${day.message}`);

  const proposalDrawn = proposalGeometry !== null && "geometry" in proposalGeometry ? proposalGeometry.geometry : null;
  const switchable = phase.kind === "result" && committable(phase.proposal) && proposalDrawn !== null;
  const shownView: MapView = switchable ? view : "current";
  const currentDrawn = currentGeometry !== null && "geometry" in currentGeometry ? currentGeometry.geometry : null;
  const shownGeometry = shownView === "current" ? currentDrawn : proposalDrawn;
  const legend = anchorsShown(shownGeometry);

  const commitBlockedReason = commitError
    ?? (proposalGeometry !== null && "error" in proposalGeometry && proposalGeometry.status === 409 ? proposalGeometry.error : null)
    ?? (blockers.length > 0 ? "Resolve the problems listed below before committing." : null);
  const proposalNotice = proposalGeometry !== null && "error" in proposalGeometry && proposalGeometry.status !== 409
    ? `Optimized routes could not be drawn: ${proposalGeometry.error}` : null;

  const optimized: PlanMetrics | null = phase.kind === "result" && committable(phase.proposal) ? metricsOf(proposalGeometry, phase.proposal.costCents) : null;
  const current = metricsOf(currentGeometry);

  const placement = selected === null ? null : placementOf(selected.id, selected.plan, appointments, technicians, proposal);
  const selectedAppointment = selected === null ? undefined : appointments.find(item => item.id === selected.id);

  const title = shownView === "current" ? "Current plan" : shownView === "proposal" ? "Optimized plan" : "Current vs. optimized";
  const caption = shownView === "compare" ? "Gray dashed lines are current routes; colored lines are the optimized routes"
    : shownGeometry === null ? null
    : `${shownGeometry.stops.length} visit${shownGeometry.stops.length === 1 ? "" : "s"} on ${new Set(shownGeometry.stops.map(stop => stop.technicianId)).size} route${new Set(shownGeometry.stops.map(stop => stop.technicianId)).size === 1 ? "" : "s"}`;

  const reviewed = phase.kind === "result" && committable(phase.proposal) && phase.proposal.changes.length > 0 ? phase.proposal : null;

  return <div className={styles.board} data-fit-screen>
    <PageHeader crumbs={["Work Orders", "Optimize"]} title="Optimize routes" description={`${metroName} · ${longDate(date)} · ${timezone}`}
      actions={<DateStepper metroId={metroId} date={date} />} />
    {error && <p role="alert" className={styles.banner}>{error}</p>}
    <OptimizePanel phase={phase} timezone={timezone} current={current} optimized={optimized} searchSeconds={searchSeconds} blockers={blockers} warnings={warnings}
      commitBlockedReason={commitBlockedReason} committing={committing} onOptimize={() => void optimize()} onDiscard={discard} onCommit={() => void commit()}
      onCancel={running === null ? null : () => void cancel()} cancelling={cancelling} />
    <div className={styles.workspace} data-dispatch-workspace>
    <section aria-labelledby="map-heading" className={`${styles.card} ${styles.mapCard}`}>
      <div className={styles.cardHeader}>
        <div className={styles.titleRow}><h2 id="map-heading">{title}</h2>{caption && <span className={styles.caption}>{caption}</span>}</div>
      </div>
      {proposalNotice && <p role="status" className={styles.bannerQuiet}>{proposalNotice}</p>}
      <div className={styles.mapLayout}>
        {reviewed !== null && <ChangesPanel proposal={reviewed} appointments={appointments} technicians={technicians} timezone={timezone} focusTechnicianId={focus}
          onFocus={technicianId => { setFocus(technicianId); if (technicianId !== null && view === "current") chooseView("compare"); }}
          selectedId={selected?.id ?? null} onSelectVisit={id => setSelected({ id, plan: shownView === "current" ? "current" : "proposal" })} />}
        <div className={styles.mapPane}>
          <DispatchMap technicians={technicians} appointments={appointments} timezone={timezone} metroId={metroId} date={date} revision={revision}
            proposalId={mappedProposalId} view={shownView} focusTechnicianId={focus} changedAppointmentIds={changedStops} changedTechnicianIds={changedRoutes}
            dimmed={phase.kind === "running"} notice={phase.kind === "running" ? "Showing the current plan while the optimizer searches" : null}
            overlay={<>
              {switchable && <MapViewSwitch view={view} onChange={next => { chooseView(next); setSelected(null); }} />}
              <MapLegend currentRoute={shownView === "compare"} homes={legend.homes} depot={legend.depot} changed={shownView !== "current" && changedStops.size > 0} />
            </>}
            onSelectStop={onSelectStop} onCurrentGeometry={onCurrentGeometry} onProposalGeometry={onProposalGeometry} cameraMemory="dispatch" />
        </div>
        {placement !== null && selectedAppointment !== undefined &&
          <StopDetail appointment={selectedAppointment} placement={placement} timezone={timezone} onClose={() => setSelected(null)} />}
      </div>
    </section>
    </div>
  </div>;
}

/** A visit's place in the plan the map showed when it was selected; null when that plan does not route it. */
function placementOf(id: string, plan: "current" | "proposal", appointments: BoardAppointment[], technicians: BoardTechnician[], proposal: ApiProposal | null): StopPlacement | null {
  const byId = new Map(appointments.map(item => [item.id, item]));
  const techOf = (technicianId: string) => technicians.find(item => item.id === technicianId);
  if (plan === "proposal") {
    const route = proposal?.routes.find(item => item.stops.some(stop => stop.appointmentId === id));
    if (route === undefined) return null;
    const stops = [...route.stops].sort((a, b) => a.sequence - b.sequence);
    const index = stops.findIndex(stop => stop.appointmentId === id);
    const stop = stops[index], before = stops[index - 1], tech = techOf(route.technicianId);
    if (stop === undefined || tech === undefined) return null;
    const previous = before === undefined ? null : { customerName: byId.get(before.appointmentId)?.customerName ?? before.appointmentId, plannedEnd: before.plannedEnd };
    return { technicianName: tech.name, technicianColor: tech.color, stopNumber: stop.sequence + 1, stopCount: stops.length,
      plannedStart: stop.plannedStart, plannedEnd: stop.plannedEnd, previous, plan };
  }
  const appointment = byId.get(id);
  if (appointment === undefined) return null;
  const tech = techOf(appointment.technicianId);
  if (tech === undefined) return null;
  const route = appointments.filter(item => item.technicianId === appointment.technicianId).sort((a, b) => a.sequence - b.sequence);
  const before = route[route.findIndex(item => item.id === id) - 1];
  return { technicianName: tech.name, technicianColor: tech.color, stopNumber: appointment.sequence + 1, stopCount: route.length,
    plannedStart: appointment.plannedStart, plannedEnd: appointment.plannedEnd,
    previous: before === undefined ? null : { customerName: before.customerName, plannedEnd: before.plannedEnd }, plan };
}
