import { z } from "zod";
import { isValidPhone } from "./phone";
import { routeInsertions, skipReason } from "./insertionContract";
import { CATEGORY_COLORS } from "./categoryColors";
import { MAX_CATEGORY_NAME } from "./reasonCodeCategories";
import { MAX_DURATION_MIN, MAX_REASON_CODES, MIN_DURATION_MIN } from "./reasonCodesCore";

// Browser-safe decoders. Keep network and database values unknown until parsed.
export const text = z.string().trim().min(1);
export const date = z.iso.date();
export const instant = z.iso.datetime({ offset: true });
export const finite = z.number().finite();
export const costModelVersion = z.enum(["legacy-double-v1", "exact-fleet-half-up-v2", "exact-fleet-half-up-v3"]);
// NUMERIC(65,30); canonical plain strings keep monetary values out of JS number arithmetic.
export const monetaryDecimal = z.string().regex(/^(?:0|[1-9][0-9]{0,34})(?:\.[0-9]{0,29}[1-9])?$/);
/** The cost rates' contract (spec 1.7.0): at most four decimal places, at most 500 an hour and 25 a mile. */
export const hourlyRate = z.string().regex(/^(?:(?:0|[1-9][0-9]?|[1-4][0-9]{2})(?:\.[0-9]{0,3}[1-9])?|500)$/);
export const mileageRate = z.string().regex(/^(?:(?:0|[1-9]|1[0-9]|2[0-4])(?:\.[0-9]{0,3}[1-9])?|25)$/);
export const operatingRates = z.object({ regularHourly: hourlyRate, overtimeHourly: hourlyRate,
  mileagePerMile: mileageRate, travelBufferPct: monetaryDecimal, travelBufferMinutes: z.int().nonnegative() });
export const minute = z.int().min(0).max(1440);
export const point = z.object({ lat: finite.min(-90).max(90), lng: finite.min(-180).max(180) });
export const dealershipPolicy = z.object({ departure: z.enum(["HOME", "DEPOT"]), returnTo: z.enum(["HOME", "DEPOT"]) }).strict();
export const depotSetup = dealershipPolicy.extend({ dealershipId: text, metroId: text, name: text.max(120),
  address: z.object({ line1: text, city: text, state: text, postalCode: text }).strict(), confirmedPin: point }).strict();
export const dealershipSetup = z.object({ name: text.max(120) }).strict();
export const dealershipDetails = dealershipSetup;
export const depotDetails = z.object({ name: text.max(120), address: depotSetup.shape.address.optional(),
  confirmedPin: point.optional() }).strict().superRefine((value, context) => {
  if ((value.address === undefined) !== (value.confirmedPin === undefined))
    context.addIssue({ code: "custom", message: "Address and confirmed pin must be supplied together" });
});
export const technicianDepotAssignment = z.object({ depotId: text, effectiveDate: date }).strict();
export const offer = z.object({ offerId: text, date, windowStart: instant, windowEnd: instant, expiresAt: instant });
export const appointmentSearch = z.object({
  outcome: z.enum(["AVAILABLE", "SEARCH_INCOMPLETE", "NO_CANDIDATE_FOUND", "ROUTING_UNAVAILABLE", "SCHEDULE_CONFLICT", "SERVICE_BUSY"]),
  prescribedSearchCompleted: z.boolean(), elapsedMs: z.int().nonnegative(), retryable: z.boolean(),
  apiElapsedMs: z.int().nonnegative().optional(),
  queueMs: z.int().nonnegative().optional(),
  measurements: z.object({ databaseExecutions: z.int().nonnegative(), databaseNanos: z.int().nonnegative(), lockStatementNanos: z.int().nonnegative(),
    routingPairs: z.int().nonnegative(), memoryHits: z.int().nonnegative(), persistentHits: z.int().nonnegative(), sharedRoutingPairs: z.int().nonnegative(),
    foregroundCpuNanos: z.int().nonnegative().nullable(), }).nullish(),
}).superRefine((value, context) => {
  if (value.outcome === "NO_CANDIDATE_FOUND" && !value.prescribedSearchCompleted)
    context.addIssue({ code: "custom", message: "An incomplete search cannot establish no candidate found" });
  if (["SEARCH_INCOMPLETE", "ROUTING_UNAVAILABLE", "SCHEDULE_CONFLICT", "SERVICE_BUSY"].includes(value.outcome)
      && (!value.retryable || value.prescribedSearchCompleted))
    context.addIssue({ code: "custom", message: "Failed searches must remain incomplete and retryable" });
});
export const offersResponse = z.object({ jobId: text, offers: z.array(offer), search: appointmentSearch }).superRefine((value, context) => {
  if ((value.search.outcome === "AVAILABLE") !== (value.offers.length > 0))
    context.addIssue({ code: "custom", message: "Search outcome does not match committed offers" });
});
export const confirmation = z.object({ appointmentId: text, windowStart: instant, windowEnd: instant });
export const selection = confirmation.extend({ holdId: text, expiresAt: instant });
export const success = z.object({ success: z.boolean() });
export const timeOffResult = z.object({ requestId: text, status: text });
export const timeOffAnalysis = z.object({ requestId: text, status: text, progress: z.int().min(0).max(100), done: z.boolean() }).strict();
export const travelBreakdown = z.object({ road_seconds: z.int().nonnegative(), configured_buffer_seconds: finite.nonnegative(),
  rounding_seconds: finite.nonnegative(), modeled_travel_minutes: z.int().nonnegative(), leg_count: z.int().nonnegative(),
}).refine(value => Math.abs(value.road_seconds + value.configured_buffer_seconds + value.rounding_seconds - value.modeled_travel_minutes * 60) < 0.000001,
  "Travel components must equal modeled travel");
const routeSummary = z.object({
  technician_id: text, stop_count: z.int().nonnegative(), route_minutes: finite, drive_minutes: finite,
  waiting_minutes: finite, distance_meters: finite, modeled_cost_cents: z.int().nonnegative(), workload_minutes: finite,
  overtime_minutes: finite, appointment_ids: z.array(text),
  segments: z.array(z.object({ departure: instant, returned_at: instant, appointment_ids: z.array(text) })).nullish(),
  travel_breakdown: travelBreakdown.nullish(),
}).refine(value => value.travel_breakdown == null || value.travel_breakdown.modeled_travel_minutes === value.drive_minutes,
  "Travel breakdown must match reported driving");
const policyMetrics = z.object({ overtimeMinutes: z.int().nonnegative(), costCents: z.int().nonnegative(),
  fairness: z.object({ variance: finite.nonnegative(), maximumUtilization: finite.nonnegative(),
    workloads: z.array(z.object({ technicianId: text, paidMinutes: z.int().nonnegative(),
      regularCapacityMinutes: z.int().positive(), utilization: finite.nonnegative() })) }) });
export const policyAnalysis = z.object({ version: z.enum(["overtime-fairness-v1", "zero-overtime-four-hour-v2"]), before: policyMetrics, after: policyMetrics,
  decision: z.object({ accepted: z.boolean(), reason: text, referenceCostCents: z.int().nonnegative(),
    overtimeTargetMinutes: z.int().nonnegative(), costCeilingCents: z.int().nonnegative() }),
  rules: z.object({ regularWindowThreshold: z.int().nonnegative(), utilizationThreshold: finite.min(0).max(1),
    fairnessAllowance: finite.min(0).max(1), bookingDeadlineMs: z.int().min(1000).max(5000) }), costChangeCents: z.int() });
const legacySolverStatistics = z.object({ variant: text, seed: z.int(), configurationFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  termination: z.enum(["TERMINATED_EARLY", "STEP_AND_TIME_LIMIT", "STEP_LIMIT", "TIME_LIMIT", "PHASE_COMPLETED"]),
  budgetMs: z.int().positive(), stepLimit: z.int().positive().nullable(), steps: z.int().nonnegative(),
  moveEvaluations: z.int().nonnegative(), scoreCalculations: z.int().nonnegative(), solveMs: z.int().nonnegative(), timeToBestMs: z.int().nonnegative().nullable(),
  format: z.never().optional(), // Legacy statistics carry no format key; any value there is a different format.
});
const engineProvenance = z.object({ artifact: z.literal("timefold-solver-core"), version: text.nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(), unavailableReason: text.nullable(),
}).refine(v => (v.unavailableReason != null) === (v.version == null) && (v.unavailableReason != null) === (v.sha256 == null), "Missing artifact provenance needs a reason");
const observedTerminations = ["SOLVE_RETURNED", "CANCELLED", "TERMINATED_EARLY", "NOT_RUN"];
const solverStatisticsV2Fields = legacySolverStatistics.extend({ format: z.literal(2),
  termination: z.enum(["CANCELLED", "TERMINATED_EARLY", "STEP_AND_TIME_LIMIT", "STEP_LIMIT", "TIME_LIMIT", "PHASE_COMPLETED", "SOLVE_RETURNED", "NOT_RUN"]),
  steps: z.int().nonnegative().nullable(), moveEvaluations: z.int().nonnegative().nullable(), scoreCalculations: z.int().nonnegative().nullable(),
  diagnosticsUnavailableReason: text.nullable(), timeToBestUnavailableReason: text.nullable(), terminationBasis: z.enum(["OBSERVED", "INFERRED"]),
  environmentMode: z.enum(["NO_ASSERT", "FULL_ASSERT", "NON_INTRUSIVE_FULL_ASSERT", "PHASE_ASSERT"]),
  instrumentation: z.enum(["NONE", "TIMEFOLD_INTERNAL_2_6_0", "TIMEFOLD_INTERNAL_2_7_1"]), provenance: engineProvenance,
});
const solverStatisticsV2 = solverStatisticsV2Fields
  .refine(v => [v.steps, v.moveEvaluations, v.scoreCalculations].every(n => (n == null) === (v.diagnosticsUnavailableReason != null)), "Unavailable counters need a reason")
  .refine(v => (v.timeToBestMs == null) === (v.timeToBestUnavailableReason != null), "Unavailable time to best needs a reason")
  .refine(v => (observedTerminations.includes(v.termination) ? v.terminationBasis === "OBSERVED"
    : v.terminationBasis === "INFERRED" && v.diagnosticsUnavailableReason == null), "Stopping cause must distinguish inference from observation");
// Format 3 adds the phase's optional unimproved limit and UNIMPROVED_LIMIT, which is inferred with or without telemetry.
const solverStatisticsV3 = solverStatisticsV2Fields.extend({ format: z.literal(3),
  termination: z.enum(["CANCELLED", "TERMINATED_EARLY", "STEP_AND_TIME_LIMIT", "STEP_LIMIT", "TIME_LIMIT", "PHASE_COMPLETED", "SOLVE_RETURNED", "NOT_RUN", "UNIMPROVED_LIMIT"]),
  unimprovedMs: z.int().positive().nullable(),
}).refine(v => [v.steps, v.moveEvaluations, v.scoreCalculations].every(n => (n == null) === (v.diagnosticsUnavailableReason != null)), "Unavailable counters need a reason")
  .refine(v => (v.timeToBestMs == null) === (v.timeToBestUnavailableReason != null), "Unavailable time to best needs a reason")
  .refine(v => v.termination !== "UNIMPROVED_LIMIT" || (v.unimprovedMs != null && v.terminationBasis === "INFERRED"), "An unimproved stop needs its limit and is inferred")
  .refine(v => v.termination === "UNIMPROVED_LIMIT" || (observedTerminations.includes(v.termination) ? v.terminationBasis === "OBSERVED"
    : v.terminationBasis === "INFERRED" && v.diagnosticsUnavailableReason == null), "Stopping cause must distinguish inference from observation");
export const solverAnalysis = z.object({ engine: text, configurationXml: text, constructionConfigurationXml: text.nullish(), policy: z.lazy(() => dailyPolicyDiagnostics).nullish(), phases: z.array(z.object({
  name: text, statistics: z.union([solverStatisticsV3, solverStatisticsV2, legacySolverStatistics]),
})).min(1) });
export const dailyOutcome = z.object({
  mode: z.enum(["ASSIGNED", "COLD", "PARTIAL", "REPAIR"]), scoreModelVersion: z.literal("bendable-decimal-repair-v2"),
  assignedVisitIds: z.array(text), unassignedVisitIds: z.array(text), complete: z.boolean(),
  assignedWorkFeasible: z.boolean(), scoringMatchesValidation: z.boolean(), policyEligible: z.boolean(),
}).refine(value => new Set([...value.assignedVisitIds, ...value.unassignedVisitIds]).size
  === value.assignedVisitIds.length + value.unassignedVisitIds.length, "Demand identities must occur once")
  .refine(value => value.complete === (value.unassignedVisitIds.length === 0), "Completeness requires coverage")
  .refine(value => !value.scoringMatchesValidation || value.assignedWorkFeasible, "Validated scoring requires feasible served work")
  .refine(value => !value.policyEligible || (value.complete && value.scoringMatchesValidation), "Partial or invalid work is ineligible");
export const dailyPolicyDiagnostics = z.object({ schemaVersion: z.literal(1),
  fairness: z.enum(["SEARCHED", "SKIPPED_REFERENCE_OVERTIME", "SKIPPED_INVALID_REFERENCE", "SKIPPED_NO_SEARCH_ALLOWANCE", "NOT_APPLICABLE_REPAIR"]),
  decision: z.enum(["ACCEPTED", "REJECTED_OVERTIME", "REJECTED_UNRESOLVED_DEMAND", "REJECTED_INFEASIBLE_DEMAND", "REJECTED_POLICY"]),
  referenceOvertimeMinutes: z.int().nonnegative().nullable(), candidate: dailyOutcome, candidateOvertimeMinutes: z.int().nonnegative().nullable(),
}).refine(value => value.fairness !== "SKIPPED_REFERENCE_OVERTIME" || (value.referenceOvertimeMinutes != null && value.referenceOvertimeMinutes > 0), "Overtime skip requires a nonzero reference")
  .refine(value => value.decision !== "ACCEPTED" || (value.candidate.policyEligible && value.candidateOvertimeMinutes === 0), "Accepted diagnostic requires an eligible candidate")
  .refine(value => value.decision !== "REJECTED_OVERTIME" || (value.candidateOvertimeMinutes != null && value.candidateOvertimeMinutes > 0), "Overtime rejection needs measured overtime")
  .refine(value => value.decision !== "REJECTED_UNRESOLVED_DEMAND" || !value.candidate.complete, "Unresolved rejection needs uncovered demand");
export const optimization = z.object({
  run_id: text, metro_id: text, service_date: date, status: text, reason: z.string().nullable(),
  solver_status: text, solve_ms: finite.nonnegative(), routing_identity: text, configuration_version: text,
  cost_model_version: costModelVersion.nullish(),
  score_model_version: z.enum(["hard-medium-soft-decimal-v1", "bendable-decimal-repair-v2"]).nullish(),
  calculation_outcome: dailyOutcome.nullish(),
  fleet_cost_before_cents: z.int().nonnegative().nullish(), fleet_cost_after_cents: z.int().nonnegative().nullish(),
  objective_improvement: z.int(), churn_penalty_minutes: finite, optimized: z.boolean(),
  appointments_moved: z.int().nonnegative(), created_at: instant, applied_at: instant.nullable(), warnings: z.array(z.string()),
  route_summary_before: z.array(routeSummary), route_summary_after: z.array(routeSummary),
  policy_analysis: policyAnalysis.nullish(),
  solver_analysis: solverAnalysis.nullish(),
  changes: z.array(z.object({ appointment_id: text, from_technician_id: text, to_technician_id: text,
    from_sequence: z.int(), to_sequence: z.int(), from_planned_arrival_min: finite, to_planned_arrival_min: finite })),
}).refine(value => value.cost_model_version == null || value.cost_model_version === "legacy-double-v1"
  || (value.fleet_cost_before_cents != null && value.fleet_cost_after_cents != null), "Current cost model requires recorded fleet costs")
  .refine(value => value.score_model_version !== "bendable-decimal-repair-v2" || value.calculation_outcome != null,
    "Current score model requires calculation coverage and validation");
// A planned route's lunch (spec 1.13.0), present only when its technician-day carried one; the same rule as the scheduler
// client's plannedLunch, which is server-only.
const proposalLunch = z.object({ start: instant, end: instant }).strict()
  .refine(lunch => Date.parse(lunch.start) < Date.parse(lunch.end), "A lunch ends after it starts");
// A daily proposal from the public scheduling API, as the portal keeps it (lib/apiDispatch.ts).
export const apiProposal = z.object({ proposalId: text, serviceDate: date, createdAt: instant,
  decision: z.enum(["IMPROVED", "NO_IMPROVEMENT", "REJECTED_BY_POLICY"]), reason: text, costCents: z.int().nonnegative(),
  costLowerBoundCents: z.int().nonnegative().nullable(),
  state: z.enum(["OPEN", "COMMITTED", "REFUSED", "DENIED", "NOT_COMMITTABLE"]), committedAt: instant.nullable(), refusal: text.nullable(),
  deniedAt: instant.nullable(),
  routes: z.array(z.object({ technicianId: text, serviceDate: date, stops: z.array(z.object({ appointmentId: text, sequence: z.int().nonnegative(),
    plannedStart: instant, plannedEnd: instant, arrivalBufferStart: instant.optional() }).strict()), lunch: proposalLunch.optional(),
    paidMinutes: z.int().nonnegative().optional(), regularMinutes: z.int().nonnegative().optional() }).strict()),
  unresolvedAppointmentIds: z.array(text),
  skippedTechnicianDays: z.array(z.object({ technicianId: text, serviceDate: date, reason: skipReason, message: text }).strict()),
  changes: z.array(z.object({ appointmentId: text, fromTechnicianId: text, toTechnicianId: text, fromSequence: z.int().nonnegative(),
    toSequence: z.int().nonnegative(), fromStart: instant, toStart: instant }).strict()),
  overnightRunId: text.nullable(),
}).strict().refine(proposal => proposal.costLowerBoundCents === null || proposal.costLowerBoundCents <= proposal.costCents, "No plan costs less than the lowest possible cost");
export const apiProposals = z.object({ proposals: z.array(apiProposal) }).strict();
/**
 * Where an overnight run stands (lib/overnight.ts). QUEUED waits for a worker and RUNNING is being worked; the rest have
 * ended: FINISHED covered every day, ABANDONED stopped early (its worker stopped or went silent), and CANCELLED was
 * stopped by a user.
 */
export const RUN_STATUSES = ["QUEUED", "RUNNING", "FINISHED", "ABANDONED", "CANCELLED"] as const;
export type RunStatus = typeof RUN_STATUSES[number];
export const overnightRun = z.object({ runId: text, trigger: z.enum(["SCHEDULED", "MANUAL"]), status: z.enum(RUN_STATUSES),
  scheduledFor: instant.nullable(), createdAt: instant, startedAt: instant.nullable(), finishedAt: instant.nullable(),
  /** The metro days the run takes, in its order; empty until it has worked them out, and when none is booked. */
  planned: z.array(z.object({ metroId: text, metroName: text, serviceDate: date }).strict()),
  days: z.array(z.object({ metroId: text, serviceDate: date, outcome: z.enum(["PROPOSED", "SKIPPED", "FAILED"]), message: text.nullable(), finishedAt: instant,
    proposal: z.object({ proposalId: text, decision: z.enum(["IMPROVED", "NO_IMPROVEMENT", "REJECTED_BY_POLICY"]),
      state: z.enum(["WAITING", "APPLIED", "REFUSED", "DENIED", "NOTHING_TO_APPLY"]) }).strict().nullable() }).strict()),
}).strict();
export type OvernightRun = z.infer<typeof overnightRun>;
/** A time of day on the client's own clock, "02:00". */
const clockTime = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "Use a 24-hour time such as 02:00");
/**
 * When a client's run starts by itself. `time` and `version` are null for a client that never saved one, and `savedAt`
 * also for one saved before that was kept.
 */
export const overnightSchedule = z.object({ enabled: z.boolean(), time: clockTime.nullable(), version: z.int().nonnegative().nullable(), savedAt: instant.nullable() }).strict();
export type OvernightSchedule = z.infer<typeof overnightSchedule>;
/** `expectedVersion` is the version the change was made on, null for a first save; a save over a newer one is refused. */
export const saveOvernightSchedule = z.object({ enabled: z.boolean(), time: clockTime, expectedVersion: z.int().nonnegative().nullable() }).strict();
/**
 * The Overnight tab: when the run starts, the client's latest run, and whether no overnight worker is running now, by
 * the database's clock, so a queued run would never start.
 */
export const overnightState = z.object({ schedule: overnightSchedule, run: overnightRun.nullable(), workerSilent: z.boolean() }).strict();
export type OvernightState = z.infer<typeof overnightState>;
export const overnightRunRequested = z.object({ run: overnightRun, alreadyActive: z.boolean() }).strict();
export const overnightCancelRequest = z.object({ runId: z.uuid() }).strict();
export const overnightRunCancelled = z.object({ run: overnightRun }).strict();
/** The answer to a cancel that came too late: the run as it ended. */
export const overnightRunEnded = z.object({ error: text, run: overnightRun }).strict();
export const commitProposalRequest = z.object({ proposalId: text }).strict();
export const denyProposalRequest = z.object({ proposalId: text }).strict();
/**
 * What a work order says beyond its customer and place. `serviceCode` is its first reason code and `extraReasonCodes`
 * its second and third; `durationMin` is the dispatcher's time allotted, without which the codes' suggestion is used.
 */
const workOrderDetails = {
  serviceCode: text,
  extraReasonCodes: z.array(text).max(MAX_REASON_CODES - 1).optional(),
  durationMin: z.int().min(MIN_DURATION_MIN).max(MAX_DURATION_MIN).optional(),
  workOrderType: text.max(80).optional(),
  purchaseOrder: text.max(80).optional(),
  technicianMessage: text.max(1000).optional(),
  customerRequest: text.max(1000).optional(),
  callFirst: z.boolean().optional(),
};
const distinctCodes = (value: { serviceCode: string; extraReasonCodes?: string[] | undefined }) => {
  const codes = [value.serviceCode, ...(value.extraReasonCodes ?? [])];
  return new Set(codes).size === codes.length;
};
const contact = { requestId: text.min(16), firstName: text, lastName: text, email: text, phone: text };
/** A work order at a typed address, located by the geocoder or a pin the caller confirmed, or a follow-up. */
export const bookingRequest = z.object({ ...contact, line1: text, line2: z.string().optional(), city: text, state: text, postalCode: text,
  confirmedPin: point.extend({ manuallyConfirmed: z.boolean().optional() }).optional(), followUp: z.boolean().optional(), ...workOrderDetails,
  // A request naming an account belongs to the account form; it is refused here rather than read as a typed address.
  accountNumber: z.never().optional() })
  .refine(v => !v.followUp || !v.confirmedPin, "Follow-up cannot include a confirmed pin")
  .refine(distinctCodes, "A reason code can be given once");
/** A work order for a WaterFlex account, at the account's address and the coordinates WaterFlex has for it. */
export const accountBookingRequest = z.object({ ...contact, accountNumber: text, followUp: z.boolean().optional(), ...workOrderDetails }).strict()
  .refine(distinctCodes, "A reason code can be given once");
/**
 * Editing a work order. The details can change on any work order; `timing` (its reason codes and the time allotted, or
 * null to follow the codes' suggestion) only while it waits for the calendar, since a booked visit's day was planned
 * with them.
 */
export const workOrderUpdate = z.object({
  workOrderType: text.max(80).nullable(), purchaseOrder: text.max(80).nullable(), technicianMessage: text.max(1000).nullable(),
  customerRequest: text.max(1000).nullable(), callFirst: z.boolean().nullable(),
  timing: z.object({ reasonCodes: z.array(text).min(1).max(MAX_REASON_CODES), durationMin: z.int().min(MIN_DURATION_MIN).max(MAX_DURATION_MIN).nullable() }).strict()
    .refine(value => new Set(value.reasonCodes).size === value.reasonCodes.length, "A reason code can be given once").optional(),
}).strict();
export const workOrderSaved = z.object({ saved: z.literal(true) }).strict();
/** A waiting work order discarded from the new work order form: it is cancelled and leaves the Unassigned column. */
export const workOrderDiscarded = z.object({ discarded: z.literal(true) }).strict();
/**
 * Who a work order is for and where, as the edit window shows them. The address's pin is null until it has one; a
 * customer taken in from a WaterFlex account names that account.
 */
export const workOrderContact = z.object({
  firstName: z.string(), lastName: z.string(), email: z.string(), phone: z.string(), accountNumber: z.string().nullable(),
  address: z.object({ line1: z.string(), line2: z.string().nullable(), city: z.string(), state: z.string(), postalCode: z.string(),
    pin: z.object({ lat: z.number().finite().min(-90).max(90), lng: z.number().finite().min(-180).max(180) }).nullable() }).strict(),
}).strict();
/** A reason code as Settings edits it: its label, its minutes (1 to 720) and its buffer (0 to 1, so 0.15 is +15%). */
const reasonCodeTiming = { name: text.max(120), estDurationMin: z.int().min(MIN_DURATION_MIN).max(MAX_DURATION_MIN), bufferPct: finite.min(0).max(1) };
/** The category a code is in; null for none. */
const codeCategory = text.nullable();
/** Technicians the user agreed to qualify for a whole category, because a visit they are booked for moves into it. */
const qualify = z.array(text).max(1000);
export const reasonCodeCreate = z.object({ code: text.max(40), ...reasonCodeTiming, categoryId: codeCategory }).strict();
/** `move` is given only when the code changes category, so saving its label never puts it back where it was. */
export const reasonCodeChange = z.object({ ...reasonCodeTiming, active: z.boolean(), move: z.object({ categoryId: codeCategory, qualify }).strict().optional() }).strict();
export const reasonCodeSaved = z.object({ code: text }).strict();
export const reasonCodeMove = z.object({ codes: z.array(text).min(1).max(1000), categoryId: codeCategory, qualify }).strict();
export const reasonCodesMoved = z.object({ moved: z.int().nonnegative() }).strict();
/** Why a move was not made: these booked visits would have a technician who is not qualified for them. */
export const needsQualifying = z.object({ error: text, visits: z.array(z.object({ orderNumber: z.int(), customer: z.string(), date, technicianId: text, technicianName: text,
  code: text, codeName: text }).strict()).min(1) }).strict();
/** A reason code category as Settings edits it (lib/reasonCodeCategories.ts). */
const category = { name: z.string().trim().min(1).max(MAX_CATEGORY_NAME), color: z.enum(CATEGORY_COLORS) };
export const categoryCreate = z.object(category).strict();
/** `was` is what the category had when the change was typed; a newer change is not overwritten. */
export const categoryChange = z.object({ ...category, was: z.object({ name: text, color: z.enum(CATEGORY_COLORS) }).strict() }).strict();
export const categoryShift = z.object({ by: z.union([z.literal(-1), z.literal(1)]) }).strict();
/** A category as a page draws a code with it (CategoryRef in lib/reasonCodeCategories.ts). */
export const codeCategoryRef = z.object({ id: text, name: text, color: z.enum(CATEGORY_COLORS), sortOrder: z.int() }).strict();
export const categorySaved = z.object({ id: text }).strict();
/** Booking a reservation takes its work order in; the contact is the person the dispatcher confirmed. */
export const reservationBookRequest = z.object({ firstName: text, lastName: text, email: text, phone: text }).strict();
export const reservationBooked = z.object({ jobId: text, placeHref: text }).strict();
export const reservationReleased = z.object({ released: z.literal(true) }).strict();
/** A WaterFlex account as the New work order page shows it (lib/accountLookup.ts). */
export const waterflexAccount = z.object({ id: text, accountNumber: text, name: text.nullable(), phone: text.nullable(), email: text.nullable(),
  line1: text, line2: text.nullable(), city: text, state: text, postalCode: text, location: point.nullable(), importedAt: instant }).strict();
export const accountSearchResponse = z.object({ accounts: z.array(waterflexAccount) }).strict();
/** Either kind of work order. The account form is strict, so a typed address is never read as an account. */
export const workOrderRequest = z.union([accountBookingRequest, bookingRequest]);
/** A work order taken in on the schedule: waiting to be placed, or, with `followUp`, waiting on a call to locate it. */
export const newWorkOrderResponse = z.object({ jobId: text, followUp: z.boolean() }).strict();
export const bookingAddress = z.object({ line1: text, city: text, state: text, postalCode: text });
export const locationBounds = z.object({ south: finite.min(-90).max(90), north: finite.min(-90).max(90),
  west: finite.min(-180).max(180), east: finite.min(-180).max(180) }).refine(b => b.south <= b.north && b.west <= b.east);
export const serviceAreaCircle = point.extend({ radiusMi: finite.positive() });
export const bookingLocationResponse = z.object({ status: z.enum(["MATCHED", "NEEDS_PLACEMENT", "NO_MATCH"]),
  candidates: z.array(point.extend({ precision: z.enum(["ROOFTOP", "APPROXIMATE"]), bounds: locationBounds.optional() })),
  serviceArea: z.object({ circles: z.array(serviceAreaCircle).min(1), bounds: locationBounds }) });
export const jobRequest = z.object({ jobId: text });
export const refreshRequest = jobRequest;
export const selectRequest = jobRequest.extend({ offerId: text });
/** The dispatcher's optimize request; `requestId` is the scheduler request it becomes, so the dispatcher can cancel it. */
export const hostRequestId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "A lowercase UUID");
export const previewRequest = z.object({ metroId: text, date, requestId: hostRequestId });
export const cancelRequestBody = z.object({ requestId: hostRequestId }).strict();
/** What the cancel route answers: the scheduler is stopping the optimization, or it was not running there. */
export const cancelOutcome = z.object({ outcome: z.enum(["CANCELLING", "NOT_RUNNING"]) }).strict();
/** A technician qualified, or not, for a whole reason code category, or for one code that is in none. */
export const qualificationRequest = z.object({ technicianId: text, for: z.union([z.object({ categoryId: text }).strict(), z.object({ serviceId: text }).strict()]), qualified: z.boolean() }).strict();
export const availabilityRequest = z.object({ technicianId: text, date, available: z.boolean(),
  shiftStartMin: minute.nullish(), shiftEndMin: minute.nullish() }).refine(v => !v.available ||
    (v.shiftStartMin != null && v.shiftEndMin != null && v.shiftStartMin < v.shiftEndMin), "Invalid shift hours");
export const deleteAvailabilityRequest = z.object({ technicianId: text, date });
export const technicianColorValue = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const standardDay = z.object({ dayOfWeek: z.int().min(0).max(6), available: z.boolean(),
  shiftStartMin: minute.nullable(), shiftEndMin: minute.nullable() }).strict().refine(v => v.available
    ? v.shiftStartMin != null && v.shiftEndMin != null && v.shiftStartMin < v.shiftEndMin
    : v.shiftStartMin === null && v.shiftEndMin === null, "Invalid daily hours");
export const standardWeek = z.array(standardDay).length(7).refine(days =>
  new Set(days.map(day => day.dayOfWeek)).size === 7 && days.some(day => day.available), "Choose at least one available day and include each weekday once");
export const technicianPhone = z.string().trim().min(7).max(40).refine(isValidPhone, "Enter a phone number with at least 7 digits");
export const homeAddress = z.object({ line1: text, city: text, state: text, postalCode: text }).strict();
const technicianProfileFields = z.object({ name: text.max(120), email: z.email().nullable().optional(),
  phone: technicianPhone.nullable().optional(), bio: z.string().trim().max(2000).nullable().optional(),
  color: technicianColorValue }).strict();
// Address, pin and confirmation are all supplied together (an address change) or all omitted.
export const technicianProfileRequest = technicianProfileFields.extend({ address: homeAddress.optional(),
  confirmedPin: point.optional(), manuallyConfirmed: z.boolean().optional() }).strict().superRefine((value, context) => {
  const supplied = [value.address, value.confirmedPin, value.manuallyConfirmed].filter(item => item !== undefined).length;
  if (supplied !== 0 && supplied !== 3)
    context.addIssue({ code: "custom", message: "Address, confirmed pin and manual confirmation must be supplied together" });
});
// A saved photo's versioned address, which the editor shows at once in place of the old one.
export const technicianPhotoResponse = z.object({ photoUrl: z.string().regex(/^\/api\/technicians\/[^/]+\/photo\?v=\d+$/) }).strict();
export const createTechnicianRequest = technicianProfileFields.extend({ depotId: text,
  email: z.email(), phone: technicianPhone,
  address: homeAddress,
  confirmedPin: point, manuallyConfirmed: z.boolean(), days: standardWeek, qualifications: z.array(text).min(1).refine(ids => new Set(ids).size === ids.length),
}).strict();
export const updateStandardWeekRequest = z.object({ days: standardWeek }).strict();
export const timeOffCategories = [
  "Vacation / personal travel", "Medical appointment", "Illness", "Family emergency",
  "Bereavement", "Jury duty / civic obligation", "Other",
] as const;
export type TimeOffCategory = (typeof timeOffCategories)[number];
/** How each category reads on screen, in title case; the category itself is the stored and sent value. */
const TIME_OFF_CATEGORY_LABEL: Record<TimeOffCategory, string> = {
  "Vacation / personal travel": "Vacation / Personal Travel", "Medical appointment": "Medical Appointment", Illness: "Illness",
  "Family emergency": "Family Emergency", Bereavement: "Bereavement", "Jury duty / civic obligation": "Jury Duty / Civic Obligation", Other: "Other",
};
/** A stored category as it reads on screen; one this portal does not know is shown as stored. */
export function timeOffCategoryLabel(category: string): string {
  const known = timeOffCategories.find(item => item === category);
  return known === undefined ? category : TIME_OFF_CATEGORY_LABEL[known];
}
export const timeOffRequest = z.object({ technicianId: text, firstDate: date, lastDate: date,
  startMin: minute, endMin: minute, category: z.enum(timeOffCategories), reason: text }).refine(v => v.firstDate <= v.lastDate && v.startMin < v.endMin, "Invalid absence interval");
export const testRadiusMi = z.union([z.literal(10), z.literal(20), z.literal(30), z.literal(45), z.literal(65)]);
const testConfigFields = { count: z.int().min(1).max(100), policy: z.enum(["earliest", "first", "random"]),
  weights: z.array(finite.min(0).max(100)).length(4).refine(v => v.some(w => w > 0)), radiusMi: testRadiusMi } as const;
export const testSources = ["GENERATED", "ACCOUNTS"] as const;
/**
 * A saved run. Runs saved before radius selection existed used the full 65-mile metro service area; runs saved before
 * runs were regional booked generated Omaha addresses. An accounts run keeps the code mix it was created with, so
 * resuming it later replays the same plan.
 */
export const testConfig = z.object({ ...testConfigFields, seed: z.int().min(0).max(0xffffffff), radiusMi: testRadiusMi.default(65),
  metroId: text.default("metro-omaha"), source: z.enum(testSources).default("GENERATED"),
  codes: z.array(z.object({ code: text, weight: finite.positive() })).min(1).optional() })
  .refine(config => (config.source === "ACCOUNTS") === (config.codes !== undefined), "An accounts run needs its code mix, and only it has one");
export const testConfigInput = z.object({ ...testConfigFields, seed: z.int().min(0).max(0xffffffff).nullish() });
export const testOperation = z.discriminatedUnion("action", [
  z.object({ id: text, action: z.literal("create"), config: testConfigInput }),
  z.object({ id: text, action: z.enum(["resume", "pause", "stop"]) }),
  z.object({ id: text, action: z.literal("purge") }),
  z.object({ id: text, action: z.literal("advance"), revision: z.int().nonnegative() }),
]);
export const testInput = z.object({ ordinal: z.int().nonnegative(), serviceCode: text, selectionUnit: finite.min(0).lt(1),
  location: point.extend({ slug: text, neighborhood: text, line2: z.string().optional(), line1: text, city: text, state: text, postalCode: text,
    // Set when the request books a WaterFlex account rather than a generated address.
    accountNumber: text.optional() }) });
export function errorMessage(value: unknown, fallback = "Request failed"): string {
  if (value instanceof Error) return value.message;
  const parsed = z.object({ error: text.optional(), detail: text.optional() }).safeParse(value);
  return parsed.success ? parsed.data.error ?? parsed.data.detail ?? fallback : fallback;
}
export async function readBody<T>(request: { json(): Promise<unknown> }, schema: z.ZodType<T>) {
  const value: unknown = await request.json().catch(() => undefined);
  return schema.safeParse(value);
}
export function required<T>(value: T | undefined | null, label = "Required value"): T {
  if (value == null) throw new Error(`${label} is missing`);
  return value;
}

// A booking request answers with the offers its search found, a follow-up reference, or the pin candidates to confirm.
export const bookingResponse = z.object({ jobId: text, offers: z.array(offer).optional(), pendingReference: text.optional(),
  search: appointmentSearch.optional(),
  pinRequired: z.boolean().optional(), candidates: z.array(point.extend({ precision: z.enum(["ROOFTOP", "APPROXIMATE"]) })).optional()
}).refine(v => v.pinRequired ? !!v.candidates?.length : v.pendingReference !== undefined || offersResponse.safeParse(v).success, "Incomplete booking response");
export const bookingFailure = z.object({ error: text.optional(), pendingReference: text.optional(), offers: z.array(offer).optional(), search: appointmentSearch.optional() });
/**
 * What one booking search covered and how long its stages took, for the booking test; never sent to customers.
 * `refinement`, `insertionMs` and `refinementMs` are absent when the scheduler did not report them (a search that could
 * not run, or an offer set from before spec 1.14.0), and `refinementMs` when no refinement started. Never 0 in their place.
 */
export const searchStages = z.object({ searchedDates: z.array(date).min(1),
  refinement: z.enum(["COMPLETE", "SHORTENED", "SKIPPED", "UNAVAILABLE", "SHED"]).optional(),
  insertionMs: z.int().nonnegative().optional(), refinementMs: z.int().nonnegative().optional() }).strict();
/**
 * One try at a booking-test request. `horizon` is the dates its search covered, empty when the attempt did not search
 * (it retried a chosen offer, or failed first); attempts saved before searched dates were recorded hold the next ten
 * weekdays instead. `stages` is absent on those older attempts.
 */
export const testAttempt = z.object({ at: instant, horizon: z.array(date), elapsedMs: finite.nonnegative(), offers: z.array(offer),
  selected: offer.nullable(), outcome: text, error: z.string().nullable(), search: appointmentSearch.nullish(), stages: searchStages.nullish() });
/** The client's booking horizon today, or null when it could not be worked out (settings missing or the schedule refused). */
export const testHorizon = z.object({ mode: z.enum(["FIXED", "DYNAMIC"]), dates: z.array(date) }).nullable();
export const testGeneration = z.object({ acceptedCount: z.int().nonnegative(), targetCount: z.int().positive(), candidatesTried: z.int().nonnegative(),
  batches: z.int().nonnegative(), elapsedMs: z.int().nonnegative(), completedAt: instant.nullable(), consecutiveNoProgressBatches: z.int().nonnegative() });
export const runSummary = z.object({ id: text, status: text, createdAt: instant, config: testConfig,
  purgedAt: instant.nullable(), purgedCount: z.int().nonnegative().nullable(), generation: testGeneration.nullable() });
/** A technician as the route map draws them. */
export const boardTechnician = z.object({ id: text, name: text, color: text, photoUrl: text.nullable(), homeLat: finite, homeLng: finite,
  shiftStartMin: z.int().nonnegative(), shiftEndMin: z.int().nonnegative() });
export const testRun = runSummary.extend({ revision: z.int().nonnegative(), error: z.string().nullable(), horizon: z.array(date), currentHorizon: testHorizon,
  /** The run's metro's clock, which its offered windows and dates are read on. */
  timeZone: text,
  /** The client's technicians in the run's metro on its days, so its route maps can name and color every route. */
  technicians: z.array(boardTechnician),
  requests: z.array(z.object({ id: text, ordinal: z.int().nonnegative(), input: testInput, status: text, offers: z.array(offer),
    selected: offer.nullable(), elapsedMs: finite.nonnegative(), serviceDate: date.nullable(), startedAt: instant.nullable(),
    error: z.string().nullable(), attempts: z.array(testAttempt) })),
  // Only older runs saved previews: the client's daily proposal for the day, or before the public API an engine optimization run.
  previews: z.array(z.object({ id: text, serviceDate: date, optimizationId: text.nullable(), result: z.union([optimization, apiProposal]).nullable(), error: z.string().nullable() })),
});
/**
 * What a new run for the active client would be: its main branch's metro and clock, and whether it books the client's
 * located accounts or generated addresses. Null while the client has no branch.
 */
export const testSetup = z.object({ metroId: text, timeZone: text, source: z.enum(testSources), locatedAccounts: z.int().nonnegative() }).nullable();
export const testHistory = z.object({ runs: z.array(runSummary), horizon: testHorizon, setup: testSetup });
export async function readResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new Error(response.ok ? "Invalid response. Reload before continuing." : `Request failed (${response.status})`);
  }
  if (!response.ok) throw new Error(errorMessage(raw, `Request failed (${response.status})`));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid response. Reload before continuing.");
  return parsed.data;
}

// A dispatcher's question: would the day still work with this appointment on another technician? Nothing is saved.
export const moveCheckRequest = z.object({ metroId: text, serviceDate: date, appointmentId: text, targetTechnicianId: text }).strict();
export const moveOutcome = z.enum(["FEASIBLE", "NOT_FEASIBLE", "NOT_CHECKED"]);
/** `overtimeMinutes` is present only when both days were timed; `saved` is always false, since a check changes nothing. */
export const moveCheckResult = z.object({ outcome: moveOutcome, message: text, overtimeMinutes: z.int().min(0).max(1440).nullable(),
  saved: z.literal(false) }).strict().refine(value => value.outcome === "FEASIBLE" || value.overtimeMinutes === null, "Only a timed day has overtime");
export type MoveCheckRequest = z.infer<typeof moveCheckRequest>;
export type MoveCheckResult = z.infer<typeof moveCheckResult>;

/** What to place on the schedule: an unscheduled job, or an appointment to move. Exactly one is named. */
const placementSubject = { jobId: text.optional(), appointmentId: text.optional() };
const oneSubject = (value: { jobId?: string; appointmentId?: string }) => (value.jobId === undefined) !== (value.appointmentId === undefined);
/** The Monday of a date's week, as days since 1970-01-01 (a Thursday). Kept here because `date.ts` imports this file. */
const mondayNumber = (value: string) => { const day = Date.parse(`${value}T00:00:00Z`) / 86_400_000; return day - ((day + 3) % 7); };
/**
 * A preview covers the week of `monday` in one call; hovering and dropping need no other. Only `timedDates`, the days on
 * screen, come with timed stops, which is most of an answer's size. `withRestOfWeek` false asks for those days alone,
 * to fill in a day paged to while placing.
 */
export const placementPreviewRequest = z.object({ metroId: text, monday: date, ...placementSubject,
  timedDates: z.array(date).min(1).max(7), withRestOfWeek: z.boolean() }).strict()
  .refine(oneSubject, "Name a job or an appointment, not both")
  .refine(value => value.timedDates.every(day => mondayNumber(day) === mondayNumber(value.monday)), "Timed dates must be in the week shown");
const spot = z.object({ technicianId: text, serviceDate: date, afterAppointmentId: text.optional(), beforeAppointmentId: text.optional() }).strict();
const original = z.object({ appointmentId: text, technicianId: text, serviceDate: date, window: z.object({ start: instant, end: instant }).strict(),
  plannedStart: instant, afterAppointmentId: text.optional(), beforeAppointmentId: text.optional() }).strict();
/** The scheduler's answer for the week, and for a move, where the appointment is now. */
export const placementPreview = z.object({ answer: routeInsertions, original: original.nullable(),
  job: z.object({ id: text, durationMinutes: z.int().min(1).max(720) }).strict() }).strict();
/**
 * Saving a start at a spot. `acknowledged` is the dispatcher's acknowledgement of a changed promise; `sameDayAcknowledged`
 * that they will contact the technician, which a save onto today needs.
 */
export const placementSaveRequest = z.object({ metroId: text, ...placementSubject, spot, plannedStart: instant, acknowledged: z.boolean(),
  sameDayAcknowledged: z.boolean().optional() }).strict()
  .refine(oneSubject, "Name a job or an appointment, not both");
const placementKind = z.enum(["NEW", "KEEPS_PROMISE", "CHANGES_PROMISE"]);
/** `undoId` names the record of what the save replaced, for undoing it. */
export const placementSaved = z.object({ saved: z.literal(true), appointmentId: text, kind: placementKind, undoId: text }).strict();
export const placementUndoRequest = z.object({ metroId: text, undoId: text }).strict();
export const placementUndone = z.object({ undone: z.literal(true), kind: placementKind }).strict();
/**
 * A version a page checks to tell its data changed: an opaque text, such as the schedule's for a week or the overnight
 * plans'. The page reloads when it differs from the one it was rendered with.
 */
export const versionAnswer = z.object({ version: text }).strict();
export type PlacementUndone = z.infer<typeof placementUndone>;
export type PlacementPreviewRequest = z.infer<typeof placementPreviewRequest>;
export type PlacementPreview = z.infer<typeof placementPreview>;
export type PlacementSaveRequest = z.infer<typeof placementSaveRequest>;
export type PlacementSaved = z.infer<typeof placementSaved>;
