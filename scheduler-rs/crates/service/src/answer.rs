//! What the scheduler answers: a proposal, or a problem.

use crate::json::{self, Invalid, Node, named};
use crate::time::{Date, Instant};
use serde::Serialize;
use std::collections::HashSet;

named! {
    /// What became of a request for a proposal.
    pub enum Decision {
        /// The routes are better than the current ones and can be committed.
        Improved = "IMPROVED",
        /// The routes are the current ones, because no other plan was found.
        NoImprovement = "NO_IMPROVEMENT",
        /// The routes are the current ones, because the policy did not take the plan that was found.
        RejectedByPolicy = "REJECTED_BY_POLICY",
    }
}

/// A planned visit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedStop {
    /// The appointment.
    pub appointment_id: String,
    /// Its place in the route, from 0.
    pub sequence: i64,
    /// When the technician arrives and starts.
    pub planned_start: Instant,
    /// When the job is done.
    pub planned_end: Instant,
    /// When the late-arrival buffer of its window begins; `None` when the client has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrival_buffer_start: Option<Instant>,
}

impl PlannedStop {
    /// Whether the technician arrives within the late-arrival buffer.
    #[must_use]
    pub fn inside_buffer(&self) -> bool {
        self.arrival_buffer_start.is_some_and(|start| self.planned_start >= start)
    }

    fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["appointmentId", "sequence", "plannedStart", "plannedEnd", "arrivalBufferStart"];
        let object = node.object("", &known)?;
        let stop = Self {
            appointment_id: object.id("appointmentId")?,
            sequence: object.whole("sequence", 0..=i32::MAX.into())?,
            planned_start: object.required("plannedStart", Node::instant)?,
            planned_end: object.required("plannedEnd", Node::instant)?,
            arrival_buffer_start: object.optional("arrivalBufferStart", Node::instant)?,
        };
        if stop.planned_start >= stop.planned_end {
            return Err(object.refuse("plannedStart must be before plannedEnd"));
        }
        Ok(stop)
    }
}

/// A planned lunch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedLunch {
    /// When it starts.
    pub start: Instant,
    /// When it is over.
    pub end: Instant,
}

impl PlannedLunch {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("lunch.", &["start", "end"])?;
        let lunch =
            Self { start: object.required("start", Node::instant)?, end: object.required("end", Node::instant)? };
        if lunch.start >= lunch.end {
            return Err(object.refuse("lunch.start must be before lunch.end"));
        }
        Ok(lunch)
    }
}

/// A technician's planned day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedRoute {
    /// The technician.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// The visits in order.
    pub stops: Vec<PlannedStop>,
    /// The lunch; `None` when the day has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lunch: Option<PlannedLunch>,
}

impl PlannedRoute {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["technicianId", "serviceDate", "stops", "lunch"])?;
        Ok(Self {
            technician_id: object.id("technicianId")?,
            service_date: object.required("serviceDate", Node::date)?,
            stops: object.list("stops", PlannedStop::read)?,
            lunch: object.optional("lunch", PlannedLunch::read)?,
        })
    }
}

named! {
    /// Why a technician-day was left as it is.
    pub enum SkipReason {
        /// One of its places has no coordinates, and its address was not found for certain.
        LocationUnresolved = "LOCATION_UNRESOLVED",
    }
}

/// A technician-day that was left as it is and is not in the routes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedTechnicianDay {
    /// The technician.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// Why.
    pub reason: SkipReason,
    /// The same in words, with what the host can do about it.
    pub message: String,
}

impl SkippedTechnicianDay {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["technicianId", "serviceDate", "reason", "message"])?;
        Ok(Self {
            technician_id: object.id("technicianId")?,
            service_date: object.required("serviceDate", Node::date)?,
            reason: object.required("reason", SkipReason::read)?,
            message: object.words("message")?,
        })
    }
}

/// The answer to a request for a proposal. Its routes never have overtime.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    /// The scheduler's ID for it.
    pub proposal_id: String,
    /// The [digest](crate::request::Request::revision) of the facts it was worked out from.
    pub input_revision: String,
    /// What became of the request.
    pub decision: Decision,
    /// Why, with the policy's code in front when it judged a plan.
    pub reason: String,
    /// The proposed routes, or the current ones.
    pub routes: Vec<PlannedRoute>,
    /// The appointments that are in no route.
    pub unresolved_appointment_ids: Vec<String>,
    /// The technician-days left as they are.
    pub skipped_technician_days: Vec<SkippedTechnicianDay>,
    /// What the routes cost.
    pub cost_cents: i64,
    /// Always 0.
    pub overtime_minutes: i64,
    /// How many visits are planned within their late-arrival buffer; `None` when the client has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stops_inside_buffer: Option<i64>,
    /// A cost that no plan for the day can beat; `None` when it was not worked out.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_lower_bound_cents: Option<i64>,
}

impl Proposal {
    /// Reads a proposal that was stored.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["proposalId", "inputRevision", "decision", "reason", "routes", "unresolvedAppointmentIds"];
        let rest =
            ["skippedTechnicianDays", "costCents", "overtimeMinutes", "stopsInsideBuffer", "costLowerBoundCents"];
        let object = node.object("", &[&known[..], &rest].concat())?;
        let cost_cents = object.whole("costCents", 0..=i64::MAX)?;
        let proposal = Self {
            proposal_id: object.id("proposalId")?,
            input_revision: object.text("inputRevision")?,
            decision: object.required("decision", Decision::read)?,
            reason: object.words("reason")?,
            routes: object.list("routes", PlannedRoute::read)?,
            unresolved_appointment_ids: object.ids("unresolvedAppointmentIds")?,
            skipped_technician_days: object.list("skippedTechnicianDays", SkippedTechnicianDay::read)?,
            cost_cents,
            overtime_minutes: object.whole("overtimeMinutes", 0..=0)?,
            stops_inside_buffer: object.optional_whole("stopsInsideBuffer", 0..=i32::MAX.into())?,
            cost_lower_bound_cents: object.optional_whole("costLowerBoundCents", 0..=cost_cents)?,
        };
        let revision = proposal.input_revision.as_bytes();
        if revision.len() != 64 || !revision.iter().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) {
            return Err(object.refuse("inputRevision must be a SHA-256 hex digest"));
        }
        let mut technicians = HashSet::new();
        let routed = proposal.routes.iter().map(|route| &route.technician_id);
        let skipped = proposal.skipped_technician_days.iter().map(|day| &day.technician_id);
        if let Some(twice) = routed.chain(skipped).find(|technician| !technicians.insert(*technician)) {
            return Err(object.refuse(format_args!("Technician {twice} is routed or skipped twice")));
        }
        Ok(proposal)
    }
}

named! {
    /// The code of a problem, which a host acts on.
    pub enum ErrorCode {
        /// The request breaks the contract.
        InvalidRequest = "INVALID_REQUEST",
        /// The scheduler has no such thing.
        NotFound = "NOT_FOUND",
        /// The host's records changed since.
        Stale = "STALE",
        /// The proposal cannot be committed, or not again.
        NotCommittable = "NOT_COMMITTABLE",
        /// The hold is gone.
        HoldUnavailable = "HOLD_UNAVAILABLE",
        /// The facts do not allow a calculation.
        IncompleteFacts = "INCOMPLETE_FACTS",
        /// The scheduler has no room for the request now.
        Busy = "BUSY",
        /// The roads could not be fetched.
        RoutingUnavailable = "ROUTING_UNAVAILABLE",
        /// The calculation did not finish.
        CalculationUnavailable = "CALCULATION_UNAVAILABLE",
        /// The host cancelled the request.
        Cancelled = "CANCELLED",
        /// The scheduler cannot reach its database.
        ServiceUnavailable = "SERVICE_UNAVAILABLE",
        /// The routes that were sent break a rule.
        CurrentRoutesInfeasible = "CURRENT_ROUTES_INFEASIBLE",
        /// The scheduler itself failed.
        InternalError = "INTERNAL_ERROR",
    }
}

impl ErrorCode {
    /// Whether the same request can succeed later with nothing changed.
    #[must_use]
    pub fn retryable(self) -> bool {
        matches!(self, Self::Busy | Self::RoutingUnavailable | Self::CalculationUnavailable | Self::ServiceUnavailable)
    }

    /// Whether the same request would meet this problem every time, so that it is the request's answer.
    #[must_use]
    pub fn settles(self) -> bool {
        matches!(self, Self::IncompleteFacts | Self::CurrentRoutesInfeasible)
    }

    /// The HTTP status that a problem with this code is answered with, unless the protocol itself has a closer one.
    #[must_use]
    pub fn status(self) -> u16 {
        match self {
            Self::InvalidRequest => 400,
            Self::NotFound => 404,
            Self::Stale | Self::NotCommittable | Self::HoldUnavailable | Self::Cancelled => 409,
            Self::IncompleteFacts | Self::CurrentRoutesInfeasible => 422,
            Self::Busy => 429,
            Self::InternalError => 500,
            Self::RoutingUnavailable | Self::CalculationUnavailable | Self::ServiceUnavailable => 503,
        }
    }
}

/// Why a request got no other answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    /// What a host acts on.
    pub error: ErrorCode,
    /// What a person reads.
    pub message: String,
    /// The code's own [rule](ErrorCode::retryable).
    pub retryable: bool,
}

impl Problem {
    /// A problem with this code.
    #[must_use]
    pub fn new(error: ErrorCode, message: impl Into<String>) -> Self {
        Self { error, message: message.into(), retryable: error.retryable() }
    }

    /// Reads a problem that was stored. Older ones do not say whether they are retryable, and the code tells that anyway.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["error", "message", "retryable"])?;
        Ok(Self::new(object.required("error", ErrorCode::read)?, object.words("message")?))
    }
}

/// An answer to a call, ready to be sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    /// The HTTP status.
    pub status: u16,
    /// The body in JSON.
    pub body: String,
    /// How many seconds the host should wait before it tries again.
    pub retry_after: Option<u32>,
}

impl From<Problem> for Reply {
    fn from(problem: Problem) -> Self {
        let passing = matches!(problem.error, ErrorCode::Busy | ErrorCode::ServiceUnavailable);
        Self { status: problem.error.status(), body: json::write(&problem), retry_after: passing.then_some(1) }
    }
}
