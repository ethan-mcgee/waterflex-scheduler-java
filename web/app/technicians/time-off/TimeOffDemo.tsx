"use client";

import { errorMessage, readResponse, timeOffAnalysis, timeOffCategories, timeOffCategoryLabel, timeOffRequest, timeOffResult } from "@/lib/contracts";
import { reportMatches as apiReportMatches, type ApiTimeOffReport } from "@/lib/apiTimeOffCore";
import { repairOvertimeMinutes, type ParsedTimeOffReport, type TimeOffIntervalView, type TimeOffReportSummary } from "@/lib/timeOffView";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState } from "react";
import Avatar from "@/app/components/Avatar";
import StatusPill, { statusLabel } from "@/app/components/StatusPill";
import ui from "@/app/components/ui.module.css";
import { PageHeader } from "@/app/portal/ui";
import styles from "./time-off.module.css";

type Request = {
  id: string; technicianId: string; technicianName: string; technicianColor: string; technicianPhotoUrl: string | null; category: string; reason: string; status: string; createdAt: string;
  intervals: TimeOffIntervalView[]; intervalsValid: boolean; removable: boolean; reportStatus: string | null; reportProgress: number | null; report: ParsedTimeOffReport;
};
type FilterKey = "all" | "pending" | "ready" | "approved" | "denied" | "removed";
const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: "all", label: "Active Requests" }, { key: "pending", label: "Pending" }, { key: "ready", label: "Ready for Review" }, { key: "approved", label: "Approved" }, { key: "denied", label: "Denied History" },
  { key: "removed", label: "Removed History" },
];
function minutes(value: string): number | null {
  if (!/^\d{2}:\d{2}$/.test(value)) return null;
  const [hour, minute] = value.split(":").map(Number);
  return hour == null || minute == null || hour > 23 || minute > 59 ? null : hour * 60 + minute;
}
function time(value: number) { return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`; }
function analysisLabel(request: Request): string {
  if (request.status === "DENIED") return "Denied";
  if (request.status === "APPROVED") return "Approved";
  if (request.status === "REMOVED") return "Removed After Approval";
  if (request.reportStatus === "QUEUED") return "Queued for Analysis";
  if (request.reportStatus === "AWAITING_ANALYSIS") return "Waiting for Analysis";
  if (request.reportStatus === "ANALYZING") return request.reportProgress == null ? "Analyzing, Progress Unknown" : `Analyzing, ${request.reportProgress}%`;
  if (request.reportStatus === "NEEDS_COORDINATION") return "Needs Coordination";
  if (request.reportStatus === "ROUTING_FAILURE") return "Analysis Failed: Routing Unavailable";
  if (request.reportStatus === "ANALYSIS_FAILURE") return "Analysis Failed";
  if (request.status === "READY") return "Complete, Ready for Review";
  return request.reportStatus ?? "Analysis Status Unavailable";
}
function reportMatches(request: Request): boolean {
  if (request.report.kind === "api") return request.intervalsValid && apiReportMatches(request.report.summary, request.technicianId, request.intervals);
  if (!request.intervalsValid || request.report.kind !== "complete" || request.report.summary.days.length !== request.intervals.length) return false;
  return request.intervals.every((interval, index) => {
    const day = request.report.kind === "complete" ? request.report.summary.days[index] : undefined;
    return day != null && (day.status === "NO_SHIFT" || (day.status === "REPAIR_PREVIEW" && day.run_id != null)) && day.service_date === interval.date
      && day.start_min === interval.startMin && day.end_min === interval.endMin;
  });
}
function metric(value: number | undefined, suffix = "") { return value == null ? "Missing" : `${value.toLocaleString()}${suffix}`; }
function dayReason(reason: string | null | undefined): string {
  if (reason === "ACTIVE_RESERVATIONS") return "Active booking reservations need to expire or be resolved before analysis.";
  if (reason === "VALIDATED_CONSTRAINT_CONFLICT") return "The requested absence conflicts with appointment or route constraints.";
  if (reason === "UNRESOLVED_DEMAND") return "The repair left unresolved demand. The schedule remains unchanged.";
  if (reason === "SEARCH_BUDGET_EXHAUSTED") return "The solver could not find a feasible repair in its search time.";
  return reason ?? "No reason reported";
}
type MetricValues = { route_minutes: number; overtime_minutes: number; drive_minutes: number; waiting_minutes: number; distance_meters: number; modeled_cost_cents: number };

export default function TimeOffDemo({ technicians, requests, selectedFilter, truncated }: {
  technicians: Array<{ id: string; name: string }>; requests: Request[]; selectedFilter: FilterKey; truncated: boolean;
}) {
  const router = useRouter(), opener = useRef<HTMLButtonElement>(null), firstControl = useRef<HTMLSelectElement>(null), dialog = useRef<HTMLDivElement>(null), busyRef = useRef(false);
  const [technicianId, setTechnicianId] = useState(technicians[0]?.id ?? ""), [firstDate, setFirstDate] = useState(""), [lastDate, setLastDate] = useState("");
  const [start, setStart] = useState("08:00"), [end, setEnd] = useState("17:00"), [category, setCategory] = useState<string>(timeOffCategories[0]), [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [formError, setFormError] = useState(""), [showForm, setShowForm] = useState(false), [expanded, setExpanded] = useState<string | null>(null);


  useEffect(() => {
    if (!showForm) return;
    firstControl.current?.focus();
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && !busyRef.current) { event.preventDefault(); setShowForm(false); opener.current?.focus(); }
    }
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [showForm]);
  function handleDialogKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape" && !busyRef.current) { event.preventDefault(); setShowForm(false); opener.current?.focus(); return; }
    if (event.key !== "Tab" || !dialog.current) return;
    const controls = [...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    const first = controls[0], last = controls[controls.length - 1];
    if (first == null || last == null) return;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  function closeForm() { if (!busy) { setShowForm(false); setFormError(""); opener.current?.focus(); } }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setFormError("");
    const startMin = minutes(start), endMin = minutes(end);
    const parsed = timeOffRequest.safeParse({ technicianId, firstDate, lastDate: lastDate || firstDate, startMin, endMin, category, reason });
    if (!parsed.success) { setFormError("Select a technician and category, enter valid dates, and provide hours in chronological order."); return; }
    busyRef.current = true; setBusy(true);
    try {
      const response = await fetch("/api/time-off", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(parsed.data) });
      const data = await readResponse(response, timeOffResult); setMessage(`Request ${data.requestId} submitted for review.`); setReason(""); setShowForm(false); router.refresh();
      void analyze(data.requestId);
    } catch (error) {
      setFormError(errorMessage(error));
      window.setTimeout(() => firstControl.current?.focus(), 0);
    } finally { busyRef.current = false; setBusy(false); }
  }
  async function approve(request: Request) {
    const additional = repairOvertimeMinutes(request.report);
    if (!reportMatches(request) || additional === null || (request.report.kind !== "complete" && request.report.kind !== "api")) { setMessage("Review a fresh repair report before approving."); return; }
    if (additional > 0) { setMessage("This repair requires overtime and needs manual resolution."); return; }
    const id = request.id;
    setBusy(true); setMessage("");
    try { const response = await fetch("/api/time-off/approve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }); await readResponse(response, timeOffResult); setMessage(`Request ${id} approved.`); router.refresh(); }
    catch (error) { setMessage(errorMessage(error)); } finally { setBusy(false); }
  }
  /** Through the scheduling API, analysis runs one day per call; this calls until every day is analyzed. */
  async function analyze(id: string) {
    setBusy(true);
    try {
      for (let busyWaits = 0; ;) {
        const response = await fetch("/api/time-off/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
        if (response.status === 429 && busyWaits < 5) { busyWaits++; await new Promise(resolve => window.setTimeout(resolve, 2000)); continue; }
        const step = await readResponse(response, timeOffAnalysis);
        setMessage(step.done ? `Analysis of request ${id} finished: ${step.status.replaceAll("_", " ").toLowerCase()}.` : `Analyzing request ${id}, ${step.progress}%.`);
        if (step.done) break;
      }
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setBusy(false); router.refresh(); }
  }
  async function remove(request: Request) {
    const dates = request.intervals.length > 1 ? `${request.intervals[0]?.date} to ${request.intervals.at(-1)?.date}` : request.intervals[0]?.date;
    if (!window.confirm(`Delete ${request.technicianName}'s approved time off for ${dates}? They become available for scheduling again on those days. Visits already moved to other technicians stay where they are.`)) return;
    await act(request.id, "remove");
  }
  async function act(id: string, action: "retry" | "deny" | "remove") {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/time-off/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      await readResponse(response, timeOffResult);
      setMessage(action === "retry" ? `Request ${id} queued for another analysis.` : action === "remove" ? `Request ${id} removed; the technician is available again.` : `Request ${id} denied.`);
      router.refresh();
      if (action === "retry") void analyze(id);
    } catch (error) { setMessage(errorMessage(error)); } finally { setBusy(false); }
  }

  return <div className={styles.main}><PageHeader crumbs={["Technicians", "Time Off"]} title="Time Off" description="Requests, conflict analysis, and approvals in one queue." />
    <div className={styles.toolbar}><div className={styles.seg}>{FILTERS.map(filter => <button key={filter.key} type="button" aria-pressed={selectedFilter === filter.key} className={selectedFilter === filter.key ? styles.segActive : ""} onClick={() => router.push(filter.key === "all" ? "/technicians/time-off" : `/technicians/time-off?status=${filter.key}`)}>{filter.label}</button>)}</div>
      <button ref={opener} className={`${ui.button} ${ui.buttonBrand}`} type="button" onClick={() => { setFormError(""); setShowForm(true); }}>+ New Request</button></div>
    {message && <p role="status" className={styles.message}>{message}</p>}
    {truncated && <p role="note" className={styles.limitNotice}>Showing the first 100 matching requests.</p>}
    {requests.length === 0 ? <div className={`${ui.card} ${styles.emptyState}`}>{selectedFilter === "all" ? "No active time-off requests." : `No requests match the ${FILTERS.find(item => item.key === selectedFilter)?.label.toLowerCase()} filter.`}</div> :
    <div className={`${ui.card} ${styles.tableCard}`}><table className={styles.table}><thead><tr><th>Technician</th><th>Dates</th><th>Reason</th><th>Status</th><th>Conflict Analysis</th><th>Action</th></tr></thead><tbody>{requests.map(request => {
      const additional = repairOvertimeMinutes(request.report);
      const isOpen = expanded === request.id, canApprove = request.status === "READY" && reportMatches(request)
        && additional === 0, progress = request.reportProgress;
      return <Fragment key={request.id}><tr><td className={styles.who}><Avatar name={request.technicianName} color={request.technicianColor} photoUrl={request.technicianPhotoUrl} /><span><button type="button" className={styles.nameLink} aria-expanded={isOpen} aria-controls={`request-${request.id}`} onClick={() => setExpanded(isOpen ? null : request.id)}>{request.technicianName}</button><br /><span className={styles.sub}>Technician</span></span></td>
        <td>{request.intervalsValid ? <><div className={styles.mainDate}>{request.intervals[0]?.date}{request.intervals.length > 1 ? ` to ${request.intervals.at(-1)?.date}` : ""}</div><div className={styles.times}>{request.intervals.length === 1 && request.intervals[0] ? `${time(request.intervals[0].startMin)} to ${time(request.intervals[0].endMin)}` : `${request.intervals.length} days`}</div></> : <span className={styles.invalid}>Invalid interval data</span>}</td>
        <td>{timeOffCategoryLabel(request.category)}</td><td><StatusPill status={request.status} /></td><td><div className={styles.analysisLbl}>{analysisLabel(request)}</div>{request.report.kind === "failure" && <div className={styles.analysisLbl}>{request.report.reason}</div>}{request.status !== "DENIED" && request.status !== "REMOVED" && (progress == null ? <div className={styles.progressUnknown}>Progress Unknown</div> : <div className={styles.analysisBar} aria-label={`Analysis ${progress}% complete`}><span style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} /></div>)}{request.report.kind === "api" && request.report.summary.failure && <div className={styles.analysisLbl}>{request.report.summary.failure}</div>}{request.status === "PENDING" && (request.reportStatus === "AWAITING_ANALYSIS" || request.reportStatus === "ANALYZING") && <button className={styles.refreshBtn} type="button" disabled={busy} onClick={() => void analyze(request.id)}>{request.reportStatus === "ANALYZING" ? "Continue Analysis" : "Analyze"}</button>}</td>
        <td><div className={styles.actions}>{request.status === "READY" && additional !== null && additional > 0 && <span>This repair requires overtime and needs manual resolution.</span>}{request.status === "READY" && <button className={styles.approveBtn} disabled={busy || !canApprove} title={!canApprove ? "A valid matching report is required" : undefined} onClick={() => approve(request)}>Approve</button>}{request.status === "PENDING" && (request.reportStatus === "ANALYSIS_FAILURE" || request.reportStatus === "ROUTING_FAILURE" || request.reportStatus === "NEEDS_COORDINATION") && <button className={ui.button} type="button" disabled={busy} onClick={() => act(request.id, "retry")}>Retry Analysis</button>}{(request.status === "PENDING" || request.status === "READY") && <button className={ui.button} type="button" disabled={busy} onClick={() => act(request.id, "deny")}>Deny</button>}{request.removable && <button className={`${ui.button} ${styles.deleteBtn}`} type="button" disabled={busy} aria-label={`Delete ${request.technicianName}'s approved time off`} onClick={() => void remove(request)}>Delete</button>}</div></td></tr>
        {isOpen && <tr className={styles.detailRow}><td colSpan={6}><div className={styles.detailBody} id={`request-${request.id}`}><div><p className={ui.sectionLabel}>Request</p><div className={styles.kvRow}><span className={styles.key}>Status</span><span>{statusLabel(request.status)}</span></div><div className={styles.kvRow}><span className={styles.key}>Category</span><span>{timeOffCategoryLabel(request.category)}</span></div><div className={styles.kvRow}><span className={styles.key}>Submitted</span><span>{new Date(request.createdAt).toLocaleDateString()}</span></div><p className={ui.sectionLabel}>Explanation</p><p className={styles.explanation}>{request.reason}</p></div>
          <div><p className={ui.sectionLabel}>Requested Intervals</p>{request.intervalsValid ? request.intervals.map(interval => <div key={interval.date} className={styles.intervalRow}><span>{interval.date}</span><span>{time(interval.startMin)} to {time(interval.endMin)}</span></div>) : <p className={styles.invalid}>Missing or invalid requested intervals. Approval is unavailable.</p>}</div>
          <div><p className={ui.sectionLabel}>Conflict Analysis</p><p className={styles.analysisLbl}>{analysisLabel(request)}</p><ReportDetails report={request.report} /><button className={ui.button} type="button" onClick={() => setExpanded(null)}>Collapse</button></div></div></td></tr>}
      </Fragment>;
    })}</tbody></table></div>}
    {showForm && <><div className={styles.scrim} onClick={closeForm} /><div ref={dialog} className={styles.slideover} role="dialog" aria-modal="true" aria-labelledby="time-off-dialog-title" onKeyDown={handleDialogKeyDown}><button className={styles.close} aria-label="Close new time-off request" type="button" disabled={busy} onClick={closeForm}>&#10005;</button><h3 id="time-off-dialog-title">New Time-Off Request</h3>
      <form onSubmit={submit} className={styles.requestForm}><div className={styles.field}><label htmlFor="timeoff-technician">Technician</label><select ref={firstControl} id="timeoff-technician" value={technicianId} onChange={event => setTechnicianId(event.target.value)}><option value="">Select a Technician</option>{technicians.map(technician => <option key={technician.id} value={technician.id}>{technician.name}</option>)}</select></div>
        <div className={styles.fieldRow}><div className={styles.field}><label htmlFor="timeoff-first-date">First Date</label><input id="timeoff-first-date" type="date" required value={firstDate} onChange={event => setFirstDate(event.target.value)} /></div><div className={styles.field}><label htmlFor="timeoff-last-date">Last Date</label><input id="timeoff-last-date" type="date" value={lastDate} min={firstDate} onChange={event => setLastDate(event.target.value)} /></div></div>
        <div className={styles.fieldRow}><div className={styles.field}><label htmlFor="timeoff-start">From</label><input id="timeoff-start" type="time" required value={start} onChange={event => setStart(event.target.value)} /></div><div className={styles.field}><label htmlFor="timeoff-end">To</label><input id="timeoff-end" type="time" required value={end} onChange={event => setEnd(event.target.value)} /></div></div>
        <div className={styles.field}><label htmlFor="timeoff-category">Reason Category</label><select id="timeoff-category" value={category} onChange={event => setCategory(event.target.value)}>{timeOffCategories.map(item => <option key={item} value={item}>{timeOffCategoryLabel(item)}</option>)}</select></div>
        <div className={styles.field}><label htmlFor="timeoff-reason">Explain the Planned Absence</label><textarea id="timeoff-reason" required maxLength={500} rows={3} value={reason} onChange={event => setReason(event.target.value)} placeholder="A couple sentences on what is happening and why it falls on these dates." /></div>
        {formError && <p role="alert" className={styles.formError}>{formError}</p>}<button className={`${ui.button} ${ui.buttonBrand}`} type="submit" disabled={busy || !technicianId}>Submit Request</button>
      </form></div></>}
  </div>;
}

function ReportDetails({ report }: { report: ParsedTimeOffReport }) {
  if (report.kind === "missing") return <p className={styles.invalid}>No analysis report is available.</p>;
  if (report.kind === "malformed") return <p className={styles.invalid}>The saved analysis report is malformed.</p>;
  if (report.kind === "failure") return <p className={styles.invalid}>Analysis failure reason: {report.reason}</p>;
  if (report.kind === "api") return <ApiReportDetails report={report.summary} />;
  const summary = report.summary;
  return <div className={styles.report}><p>{summary.reassigned_jobs == null ? "Reassignment count missing" : `${summary.reassigned_jobs} reassigned job${summary.reassigned_jobs === 1 ? "" : "s"}`}</p>
    {summary.days.map(day => <div className={styles.reportDay} key={`${day.service_date}-${day.start_min}`}><strong>{day.service_date}: {day.status === "NO_SHIFT" ? "No Scheduled Shift" : day.status === "SKIPPED" ? "Needs Coordination" : day.status === "FROZEN_CSR_COORDINATION" ? "Past Scheduling Cutoff" : "Repair Preview"}</strong><span>{dayReason(day.reason)}</span>{day.calculation_outcome && <span>{day.calculation_outcome.unassignedVisitIds.length} unresolved visits. {day.calculation_outcome.unassignedVisitIds.length > 0 && "The repair cannot be applied until all demand is covered."}</span>}{day.status === "REPAIR_PREVIEW" && <><span>{day.reassigned_jobs == null ? "Reassignment count missing" : `${day.reassigned_jobs} reassigned`}</span><MetricComparison before={day.daily_before} after={day.daily_after} /></>}</div>)}
    <strong>Combined Metrics</strong><MetricComparison before={summary.total_before ?? undefined} after={summary.total_after ?? undefined} />
    <TravelComparison before={summary.travel_before} after={summary.travel_after} /></div>;
}

const API_DAY_LABEL: Record<ApiTimeOffReport["days"][number]["status"], string> = {
  PENDING: "Not Analyzed Yet", REPAIR_PREVIEW: "Repair Ready", NO_SHIFT: "No Scheduled Shift", NO_APPOINTMENTS: "No Appointments to Move",
  FROZEN_CSR_COORDINATION: "Past Scheduling Cutoff", NEEDS_COORDINATION: "Needs Coordination",
};

/** An analysis through the scheduling API: each day's repair, which adds no overtime by construction. */
function ApiReportDetails({ report }: { report: ApiTimeOffReport }) {
  return <div className={styles.report}>
    {report.failure && <p className={styles.invalid}>Analysis failure reason: {report.failure}</p>}
    {report.days.map(day => <div className={styles.reportDay} key={`${day.service_date}-${day.start_min}`}>
      <strong>{day.service_date}: {API_DAY_LABEL[day.status]}</strong>
      {day.reason && <span>{day.reason}</span>}
      {day.status === "REPAIR_PREVIEW" && <span>{day.reassigned_jobs === 1 ? "1 job moves to another technician" : `${day.reassigned_jobs ?? 0} jobs move to other technicians`}; no overtime is added.</span>}
    </div>)}
  </div>;
}

function TravelComparison({ before, after }: { before: TimeOffReportSummary["travel_before"]; after: TimeOffReportSummary["travel_after"] }) {
  const minutes = (seconds: number | undefined) => seconds == null ? "unavailable" : `${(seconds / 60).toFixed(1)} min`;
  return <div className={styles.metrics}>
    <span>Road Travel: {minutes(before?.road_seconds)} before, {minutes(after?.road_seconds)} after</span>
    <span>Configured Buffer: {minutes(before?.configured_buffer_seconds)} before, {minutes(after?.configured_buffer_seconds)} after</span>
    <span>Travel Rounding: {minutes(before?.rounding_seconds)} before, {minutes(after?.rounding_seconds)} after</span>
  </div>;
}

function MetricComparison({ before, after }: { before?: MetricValues; after?: MetricValues }) {
  return <div className={styles.metrics}>
    <span>Route: {metric(before?.route_minutes, " min")} before, {metric(after?.route_minutes, " min")} after</span>
    <span>Drive Including Buffers: {metric(before?.drive_minutes, " min")} before, {metric(after?.drive_minutes, " min")} after</span>
    <span>Waiting: {metric(before?.waiting_minutes, " min")} before, {metric(after?.waiting_minutes, " min")} after</span>
    <span>Overtime: {metric(before?.overtime_minutes, " min")} before, {metric(after?.overtime_minutes, " min")} after</span>
    <span>Distance: {metric(before?.distance_meters, " m")} before, {metric(after?.distance_meters, " m")} after</span>
    <span>Modeled Cost: {metric(before?.modeled_cost_cents, " cents")} before, {metric(after?.modeled_cost_cents, " cents")} after</span>
  </div>;
}
