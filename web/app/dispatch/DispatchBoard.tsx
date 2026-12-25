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
import OptimizePanel, { type Phase, type ReviewPlace } from "@/app/dispatch/OptimizePanel";
import OvernightDays from "@/app/dispatch/OvernightDays";
import RouteList from "@/app/dispatch/RouteList";
import type { Metric, PlanMetrics } from "@/app/dispatch/PlanTiles";
import MapViewSwitch from "@/app/dispatch/MapViewSwitch";
import MapLegend from "@/app/dispatch/MapLegend";
import ChangesPanel from "@/app/dispatch/ChangesPanel";
import StopDetail, { type StopPlacement } from "@/app/dispatch/StopDetail";
import SaveToast from "@/app/work-orders/schedule/SaveToast";
import { TOAST_MS, type SaveToastState } from "@/app/work-orders/schedule/useSaveNotice";
import { shiftDate, shortDate } from "@/app/dispatch/format";
import { busiest, changedAppointmentIds, changedRouteTechnicianIds, formatDuration, sharePercent, type CostProof, type Workload } from "@/lib/planDiff";
import { columnFolded, columnRunId, foldsByItself, nextToReview, reviewPosition, toReview, type DaysChoice, type OvernightReview } from "@/lib/overnightReviewCore";
import type { ActiveRun } from "@/lib/overnightCore";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { useScheduleVersion, type ScheduleVersionStamp } from "@/app/work-orders/schedule/useScheduleVersion";
import { DISPATCH_DAY_COOKIE, DISPATCH_PLAN_COOKIE, DISPATCH_VIEW_COOKIE, daysChoiceCookie, forgottenCookie, planToOpen, sessionCookie,
  type DispatchPlanView } from "@/lib/dispatchMemoryCore";

const DispatchMap = dynamic(() => import("@/app/dispatch/DispatchMap"), { ssr: false, loading: () => <div className={styles.mapLoading}>Loading map...</div> });

type BoardProps = { metroId: string; timezone: string; date: string; searchSeconds: number | null;
  /** Whether the day is past its 6 a.m. cutoff, so no overnight plan opens on it by itself. */
  dayFrozen: boolean;
  technicians: BoardTechnician[]; appointments: BoardAppointment[];
  /** The latest overnight run's days in this metro from today on, or null when no run covers them; `today` is the metro's date. */
  review: OvernightReview | null; today: string;
  /** The client's overnight run still waiting or running, which may have no days in this metro yet; null when none. */
  activeRun: ActiveRun | null;
  /** The schedule's version for the day's week as the board was rendered with it. */
  schedule: ScheduleVersionStamp;
  /** The optimized plan left on the board earlier this session, and the map view it was shown in, to open again. */
  rememberedPlan: string | null; rememberedView: DispatchPlanView | null;
  /** The dispatcher's choice to fold or open the overnight plans column this session, for the run it was made on. */
  rememberedDaysChoice: DaysChoice | null };

const LOADING: Metric = { state: "loading" };
const committable = (proposal: ApiProposal) => proposal.decision === "IMPROVED" && proposal.state === "OPEN";

/** The share of the working time that a plan's busiest technician works; null when the scheduler does not say. */
function shareOf(most: Workload | null, names: ReadonlyMap<string, string>): Metric | null {
  if (most === null) return null;
  return { state: "known", value: sharePercent(most),
    detail: `${names.get(most.technicianId) ?? most.technicianId} works ${formatDuration(most.paidMinutes * 60)} of ${formatDuration(most.regularMinutes * 60)}.` };
}

/**
 * Tile numbers from a plan's geometry: loading until it arrives, unavailable with the reason when it cannot be drawn or
 * priced. A proposal says its cost and how busy its technicians are itself, before its routes are drawn.
 */
function metricsOf(result: GeometryResult | null, names: ReadonlyMap<string, string>, own?: ApiProposal): PlanMetrics {
  const known: Pick<PlanMetrics, "costCents" | "busiest"> | null = own === undefined ? null
    : { costCents: { state: "known", value: own.costCents }, busiest: shareOf(busiest(own.routes), names) };
  if (result === null) return { seconds: LOADING, meters: LOADING, ...(known ?? { costCents: LOADING, busiest: LOADING }) };
  if ("error" in result) {
    const unavailable: Metric = { state: "unavailable", reason: result.error };
    return { seconds: unavailable, meters: unavailable, ...(known ?? { costCents: unavailable, busiest: unavailable }) };
  }
  const { totals } = result.geometry;
  if (totals === undefined) {
    const unreported: Metric = { state: "unavailable", reason: "The server did not report route totals." };
    return { seconds: unreported, meters: unreported, ...(known ?? { costCents: unreported, busiest: unreported }) };
  }
  const drawn = { seconds: { state: "known", value: totals.seconds }, meters: { state: "known", value: totals.meters } } as const;
  if (known !== null) return { ...drawn, ...known };
  if (totals.costCents === null) {
    const unpriced: Metric = { state: "unavailable", reason: totals.costUnavailableReason ?? "The day could not be priced." };
    return { ...drawn, costCents: unpriced, busiest: unpriced };
  }
  return { ...drawn, costCents: { state: "known", value: totals.costCents }, busiest: shareOf(totals.busiest ?? null, names) };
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

/**
 * The dispatch board: the page header over one card that holds the overnight plans and the plan panel, beside the map,
 * which takes the rest of the window. A metro day's routes are optimized, reviewed and committed through the public
 * scheduling API; an overnight plan is approved or denied, and the column walks the dispatcher through the days.
 */
/** The note when an overnight plan on screen is found out of date. */
const OUT_OF_DATE_WARNING = "This plan is out of date. Re-run the optimization for this day.";

export default function DispatchBoard({ metroId, timezone, date, searchSeconds, dayFrozen, technicians, appointments, review, activeRun, schedule, today, rememberedPlan,
  rememberedView, rememberedDaysChoice }: BoardProps) {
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
  const [denying, setDenying] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  // A refusal (a commit, approval or denial the portal turned down, or a plan found out of date) is a notification in
  // the corner, the schedule's own, staying until it is closed; the plan keeps its button disabled with the reason.
  const [toast, setToast] = useState<SaveToastState | null>(null);
  const toastId = useRef(0);
  const notifyRefused = useCallback((message: string) => setToast({ id: ++toastId.current, message, tone: "error", undoId: null }), []);
  // Every note but an error goes after five seconds, as on the schedule; a newer note starts its own five.
  const timedToastId = toast !== null && toast.tone !== "error" ? toast.id : null;
  useEffect(() => {
    if (timedToastId === null) return;
    const timer = setTimeout(() => setToast(current => current !== null && current.id === timedToastId ? null : current), TOAST_MS);
    return () => clearTimeout(timer);
  }, [timedToastId]);
  const [revision, setRevision] = useState(0);
  // The overnight plans column is open while a plan waits for a decision and folds by itself once all are decided. A
  // dispatcher may fold or open it by hand; the choice is kept for the session, for that run only. Read on each render,
  // so the refresh after the last decision folds it at once.
  const [daysChoice, setDaysChoice] = useState(rememberedDaysChoice);
  const daysFolded = columnFolded(review, activeRun, daysChoice);
  const foldDays = (folded: boolean) => {
    const runId = columnRunId(review, activeRun);
    if (runId === null) return;
    const byItself = foldsByItself(review, activeRun);
    setDaysChoice(folded === byItself ? null : { folded, runId });
    document.cookie = daysChoiceCookie({ folded, runId }, byItself);
  };
  /** The running optimization's scheduler request, so the dispatcher can cancel it; null when none is running. */
  const [running, setRunning] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  /** How far an Approve all has got; null when none is running. */
  const [approving, setApproving] = useState<{ done: number; of: number } | null>(null);

  // A booking, another dispatcher or the overnight run changed the day's week: the page reloads its visits and the map
  // redraws the current routes, and asks again for an open plan's, which a changed day refuses. An optimization, an
  // approval, a denial or a cancel in progress holds the checks; the change is applied when it ends.
  const refresh = useLiveRefresh();
  useLiveHold(phase.kind === "running" || committing || denying || cancelling || approving !== null);
  /** Whether the week changed since the result on the board came, so that what the scheduler proved about the day may no longer hold. */
  const [changedSince, setChangedSince] = useState(false);
  useScheduleVersion(metroId, schedule.monday, schedule.version, () => { refresh(); setRevision(value => value + 1); setChangedSince(true); });

  const showResult = useCallback((proposal: ApiProposal) => {
    setProposalGeometry(null); setCommitError(null); setFocus(null); setSelected(null); setToast(null); setChangedSince(false);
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
        const open = planToOpen(proposals, arrival.plan, dayFrozen);
        if (open === null || request.signal.aborted || phaseKind.current !== "ready") return;
        setPhase({ kind: "result", proposal: open.proposal });
        setView(open.left ? arrival.view ?? "compare" : "compare");
      })
      .catch((cause: unknown) => { if (!request.signal.aborted) setError(errorMessage(cause)); });
    return () => request.abort();
  }, [metroId, date, arrival, dayFrozen]);

  // An optimized plan on the board is remembered for this session, so it opens again on return; Discard, Commit and a
  // new run forget it.
  const leftPlan = phase.kind === "result" && committable(phase.proposal) ? phase.proposal.proposalId : null;
  useEffect(() => { if (leftPlan !== null) document.cookie = sessionCookie(DISPATCH_PLAN_COOKIE, leftPlan); }, [leftPlan]);
  const forgetPlan = () => { document.cookie = forgottenCookie(DISPATCH_PLAN_COOKIE); };
  /** Shows a plan on the map as the dispatcher chose, and remembers the choice for this session. */
  const chooseView = (next: MapView) => { setView(next); document.cookie = sessionCookie(DISPATCH_VIEW_COOKIE, next); };

  const proposal = phase.kind === "result" ? phase.proposal : phase.kind === "running" ? phase.proposal : null;
  const mappedProposalId = proposal !== null && committable(proposal) ? proposal.proposalId : null;
  // The portal refuses to draw a plan whose day changed since it was made (409): it can no longer be applied.
  const geometryRefusal = proposalGeometry !== null && "error" in proposalGeometry && proposalGeometry.status === 409 ? proposalGeometry.error : null;
  // An overnight plan waiting for a decision is out of date once its day changed: the column says so, or the portal
  // refuses its routes. It then shows as the current plan only, and a warning says to optimize the day again.
  const reviewDay = review?.days.find(day => day.serviceDate === date) ?? null;
  const outOfDate = proposal !== null && proposal.overnightRunId !== null && proposal.decision === "IMPROVED" && proposal.state === "OPEN"
    && (geometryRefusal !== null || (reviewDay !== null && reviewDay.proposalId === proposal.proposalId && reviewDay.status === "OUT_OF_DATE"));
  const changes = useMemo(() => outOfDate ? [] : proposal?.changes ?? [], [proposal, outOfDate]);

  // Said once for each plan as it is found unusable: an out-of-date overnight plan as a warning that goes after five
  // seconds, any other refused plan as an error that stays until it is closed.
  const refusedPlan = proposal === null ? null : outOfDate ? { id: proposal.proposalId, tone: "warning" as const, message: OUT_OF_DATE_WARNING }
    : geometryRefusal !== null ? { id: proposal.proposalId, tone: "error" as const, message: `This plan can no longer be applied. ${geometryRefusal}` } : null;
  const refusedId = refusedPlan?.id ?? null, refusedTone = refusedPlan?.tone ?? null, refusedMessage = refusedPlan?.message ?? null;
  const toldRefused = useRef<string | null>(null);
  useEffect(() => {
    if (refusedId === null || refusedTone === null || refusedMessage === null || toldRefused.current === refusedId) return;
    toldRefused.current = refusedId;
    setToast({ id: ++toastId.current, message: refusedMessage, tone: refusedTone, undoId: null });
  }, [refusedId, refusedTone, refusedMessage]);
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
    setError(null); setCommitError(null); setProposalGeometry(null); setView("current"); setFocus(null); setSelected(null); setToast(null);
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

  /** Applies a plan through the commit route: the applied proposal, or the reason it was refused. */
  const applyPlan = (proposalId: string) => fetch("/api/dispatch/proposals/commit", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ proposalId }) }).then(response => readResponse(response, apiProposal));

  /** Shows the board's own plan as applied, and draws the day again from the schedule it wrote. */
  function showApplied(applied: ApiProposal) {
    forgetPlan();
    setPhase({ kind: "result", proposal: applied });
    setView("current"); setFocus(null); setSelected(null); setProposalGeometry(null); setCurrentGeometry(null);
    setRevision(value => value + 1);
  }

  async function commit() {
    if (proposal === null || !committable(proposal)) return;
    const question = proposal.overnightRunId === null ? `Commit the optimized plan? ${proposal.changes.length} visit(s) change.`
      : `Approve the overnight plan for ${shortDate(date)}? ${proposal.changes.length} visit(s) change.`;
    if (!window.confirm(question)) return;
    setCommitting(true); setCommitError(null); setError(null);
    try {
      showApplied(await applyPlan(proposal.proposalId));
      router.refresh();
    } catch (cause) {
      const message = errorMessage(cause);
      setCommitError(message);
      notifyRefused(`${proposal.overnightRunId === null ? "Plan not committed." : "Plan not approved."} ${message}`);
    }
    finally { setCommitting(false); }
  }

  /** Denies the overnight plan on the board: it is never applied, and the day counts as decided. */
  async function deny() {
    if (proposal === null || !committable(proposal)) return;
    setDenying(true); setCommitError(null); setError(null);
    try {
      const response = await fetch("/api/dispatch/proposals/deny", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposalId: proposal.proposalId }) });
      const denied = await readResponse(response, apiProposal);
      forgetPlan();
      setPhase({ kind: "result", proposal: denied });
      setView("current"); setFocus(null); setSelected(null);
      router.refresh();
    } catch (cause) {
      const message = errorMessage(cause);
      setCommitError(message);
      notifyRefused(`Plan not denied. ${message}`);
    }
    finally { setDenying(false); }
  }

  /** Approves every overnight plan still waiting, one day at a time; a day that is refused is named and the rest go on. */
  async function approveAll() {
    if (review === null) return;
    const days = toReview(review.days).flatMap(day => day.proposalId === null ? [] : [{ date: day.serviceDate, proposalId: day.proposalId }]);
    if (days.length === 0) return;
    if (!window.confirm(`Approve the overnight plans for ${days.length} day${days.length === 1 ? "" : "s"}? Each day's routes change as its plan shows.`)) return;
    setError(null); setCommitError(null);
    const refused: string[] = [];
    for (const [index, day] of days.entries()) {
      setApproving({ done: index, of: days.length });
      try {
        const applied = await applyPlan(day.proposalId);
        if (proposal !== null && proposal.proposalId === day.proposalId) showApplied(applied);
      } catch (cause) { refused.push(`${shortDate(day.date)}: ${errorMessage(cause)}`); }
    }
    setApproving(null);
    if (refused.length > 0) setError(`${refused.length} of ${days.length} plans were not approved. ${refused.join(" ")}`);
    router.refresh();
  }

  function discard() {
    forgetPlan();
    setPhase({ kind: "ready" }); setProposalGeometry(null); setView("current"); setFocus(null); setSelected(null); setCommitError(null); setToast(null);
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
  const switchable = phase.kind === "result" && committable(phase.proposal) && proposalDrawn !== null && !outOfDate;
  const shownView: MapView = switchable ? view : "current";
  const currentDrawn = currentGeometry !== null && "geometry" in currentGeometry ? currentGeometry.geometry : null;
  const shownGeometry = shownView === "current" ? currentDrawn : proposalDrawn;
  const legend = anchorsShown(shownGeometry);

  const commitBlockedReason = commitError
    ?? (proposalGeometry !== null && "error" in proposalGeometry && proposalGeometry.status === 409 ? proposalGeometry.error : null)
    ?? (blockers.length > 0 ? "Resolve the problems listed below before committing." : null);
  // An out-of-date plan's routes are not shown, so nothing is said about drawing them.
  const proposalNotice = !outOfDate && proposalGeometry !== null && "error" in proposalGeometry && proposalGeometry.status !== 409
    ? `Optimized routes could not be drawn: ${proposalGeometry.error}` : null;

  const optimized: PlanMetrics | null = phase.kind === "result" && committable(phase.proposal) ? metricsOf(proposalGeometry, names, phase.proposal) : null;
  const current = metricsOf(currentGeometry, names);
  // An improved plan whose day changed is refused above. A result that keeps the current plan has nothing to refuse, so
  // any change to the week takes its proof away. Once a plan is decided, what could still be saved is not the question.
  const provenNow = phase.kind === "result" && !outOfDate && geometryRefusal === null
    && (committable(phase.proposal) || phase.proposal.state === "NOT_COMMITTABLE" && !changedSince);
  const proof: CostProof | null = provenNow && phase.proposal.costLowerBoundCents !== null
    ? { costCents: phase.proposal.costCents, lowestCents: phase.proposal.costLowerBoundCents } : null;

  const placement = selected === null ? null : placementOf(selected.id, selected.plan, appointments, technicians, proposal);
  const selectedAppointment = selected === null ? undefined : appointments.find(item => item.id === selected.id);

  const title = shownView === "current" ? "Current Plan" : shownView === "proposal" ? "Optimized Plan" : "Current vs. Optimized";

  const reviewed = phase.kind === "result" && committable(phase.proposal) && phase.proposal.changes.length > 0 && !outOfDate ? phase.proposal : null;
  const place: ReviewPlace | null = review === null ? null : { position: reviewPosition(review.days, date), next: nextToReview(review.days, date)?.serviceDate ?? null,
    left: toReview(review.days).filter(day => day.serviceDate !== date).length };
  const currentFailure = currentGeometry !== null && "error" in currentGeometry ? currentGeometry.error : null;

  return <div className={styles.board} data-fit-screen data-tight-page>
    <PageHeader className={styles.boardHeader} crumbs={["Work Orders", "Optimize"]} title="Optimize Routes"
      actions={<DateStepper metroId={metroId} date={date} />} />
    {error && <p role="alert" className={styles.banner}>{error}</p>}
    <div className={styles.workspace} data-dispatch-workspace>
      <div className={styles.reviewCard} data-with-days={review === null && activeRun === null ? undefined : ""}>
        {(review !== null || activeRun !== null) && <OvernightDays review={review} activeRun={activeRun} today={today} date={date} metroId={metroId} timezone={timezone}
          approving={approving} onApproveAll={() => void approveAll()} folded={daysFolded} onFold={foldDays}
          onCancelled={message => { setToast({ id: ++toastId.current, message, tone: "saved", undoId: null }); router.refresh(); }}
          onCancelRefused={message => notifyRefused(`Run not cancelled. ${message}`)} />}
        <OptimizePanel phase={phase} timezone={timezone} current={current} optimized={optimized} proof={proof} searchSeconds={searchSeconds} blockers={blockers} warnings={warnings}
          commitBlockedReason={commitBlockedReason} committing={committing || approving !== null} denying={denying} review={place} outOfDate={outOfDate}
          routes={<RouteList geometry={currentDrawn} failure={currentFailure} technicians={technicians} />}
          changes={reviewed === null ? null : <ChangesPanel proposal={reviewed} appointments={appointments} technicians={technicians} timezone={timezone} focusTechnicianId={focus}
            onFocus={technicianId => { setFocus(technicianId); if (technicianId !== null && view === "current") chooseView("compare"); }}
            selectedId={selected?.id ?? null} onSelectVisit={id => setSelected({ id, plan: shownView === "current" ? "current" : "proposal" })} />}
          onOptimize={() => void optimize()} onDiscard={discard} onCommit={() => void commit()} onDeny={() => void deny()}
          onReview={next => router.push(`/work-orders/optimize?metroId=${encodeURIComponent(metroId)}&date=${next}`)}
          onCancel={running === null ? null : () => void cancel()} cancelling={cancelling} />
      </div>
      <section aria-labelledby="map-heading" className={styles.mapCard}>
        <div className={styles.mapLayout}>
          <div className={styles.mapPane}>
            <DispatchMap technicians={technicians} appointments={appointments} timezone={timezone} metroId={metroId} date={date} revision={revision}
              proposalId={mappedProposalId} view={shownView} focusTechnicianId={focus} changedAppointmentIds={changedStops} changedTechnicianIds={changedRoutes}
              dimmed={phase.kind === "running"} notice={phase.kind === "running" ? "Showing the current plan while the optimizer searches" : proposalNotice}
              overlay={<>
                <div className={styles.mapTopBar}>
                  {switchable && <MapViewSwitch view={view} onChange={next => { chooseView(next); setSelected(null); }} />}
                  {/* The map is not titled on screen: the plan switch and the panel say which plan it shows. Its heading stays for screen readers. */}
                  <h2 id="map-heading" className={styles.visuallyHidden}>{title}</h2>
                </div>
                <MapLegend currentRoute={shownView === "compare"} homes={legend.homes} depot={legend.depot} changed={shownView !== "current" && changedStops.size > 0} />
              </>}
              onSelectStop={onSelectStop} onCurrentGeometry={onCurrentGeometry} onProposalGeometry={onProposalGeometry} />
          </div>
        </div>
      </section>
      {/* A selected visit gets its own card beside the map, as the plan has its own card before it. */}
      {placement !== null && selectedAppointment !== undefined &&
        <StopDetail appointment={selectedAppointment} placement={placement} timezone={timezone} onClose={() => setSelected(null)} />}
    </div>
    <SaveToast toast={toast} undoable={false} undoing={false} onUndo={() => undefined} onClose={() => setToast(null)} />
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
