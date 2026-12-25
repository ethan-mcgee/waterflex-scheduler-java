//! Commits. A host that wants to write the routes of a proposal asks for them first. It gets a receipt with every visit to
//! write, unless something that the proposal was worked out from has changed since.

use crate::answer::{Decision, Document, ErrorCode, Problem, Proposal, Reply};
use crate::calculate::frozen;
use crate::context;
use crate::facts::TechnicianDayVersion;
use crate::json::{self, Invalid, Node, is_id};
use crate::request::own_id;
use crate::scheduler::Scheduler;
use crate::store::Stored;
use crate::time::{Date, Instant};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

/// A request to commit a proposal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitRequest {
    /// The host's ID for the request, a UUID. The same request sent again gets the same answer.
    pub request_id: String,
    /// Every technician-day that the proposal covers, in the version that the host has now.
    pub technician_days: Vec<TechnicianDayVersion>,
}

impl CommitRequest {
    /// Reads the body of a request.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(body: &str) -> Result<Self, Invalid> {
        json::read(body, |node| {
            let object = node.object("", &["requestId", "technicianDays"])?;
            let request = Self {
                request_id: own_id(&object)?,
                technician_days: object.list("technicianDays", TechnicianDayVersion::read)?,
            };
            if request.technician_days.is_empty() {
                return Err(object.refuse("technicianDays must not be empty"));
            }
            let mut days = HashSet::new();
            for TechnicianDayVersion { technician_id: technician, service_date: date, .. } in &request.technician_days {
                if !days.insert((technician, date)) {
                    return Err(object.refuse(format_args!("Duplicate technician-day {technician} on {date}")));
                }
            }
            Ok(request)
        })
    }
}

/// A visit that the host has to write.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Assignment {
    /// The appointment.
    pub appointment_id: String,
    /// Who goes there.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// Its place in the technician's order, from 0.
    pub sequence: i64,
    /// When the technician arrives and starts.
    pub planned_start: Instant,
    /// When the job is done.
    pub planned_end: Instant,
}

impl Assignment {
    fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["appointmentId", "technicianId", "serviceDate", "sequence", "plannedStart", "plannedEnd"];
        let object = node.object("", &known)?;
        let assignment = Self {
            appointment_id: object.id("appointmentId")?,
            technician_id: object.id("technicianId")?,
            service_date: object.required("serviceDate", Node::date)?,
            sequence: object.whole("sequence", 0..=i32::MAX.into())?,
            planned_start: object.required("plannedStart", Node::instant)?,
            planned_end: object.required("plannedEnd", Node::instant)?,
        };
        if assignment.planned_start >= assignment.planned_end {
            return Err(object.refuse("plannedStart must be before plannedEnd"));
        }
        Ok(assignment)
    }
}

/// What a host writes once it has committed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitReceipt {
    /// The scheduler's ID for it.
    pub receipt_id: String,
    /// Every visit on the routes.
    pub assignments: Vec<Assignment>,
    /// The versions that the technician-days must still have when the host writes.
    pub technician_days: Vec<TechnicianDayVersion>,
}

impl Document for CommitReceipt {
    const STATUS: u16 = 200;

    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["receiptId", "assignments", "technicianDays"])?;
        Ok(Self {
            receipt_id: object.id("receiptId")?,
            assignments: object.list("assignments", Assignment::read)?,
            technician_days: object.list("technicianDays", TechnicianDayVersion::read)?,
        })
    }
}

impl Scheduler {
    /// Commits a client's proposal, or tells why it cannot be.
    pub async fn commit(&self, tenant: &str, proposal: &str, body: &str) -> Reply {
        if !is_id(proposal) {
            return Problem::new(ErrorCode::InvalidRequest, "Invalid proposalId").into();
        }
        let request = match CommitRequest::read(body) {
            Ok(request) => request,
            Err(invalid) => return Problem::from(invalid).into(),
        };
        context::request(&request.request_id);
        let judge = |stored: Option<Stored>| receipt(stored, &request, Instant::now());
        match self.store.commit(tenant, proposal, &request, judge).await {
            Ok(Ok(receipt)) => Reply::new(CommitReceipt::STATUS, &receipt),
            Ok(Err(problem)) => problem.into(),
            Err(declined) => declined.reply::<CommitReceipt>(),
        }
    }
}

/// The receipt for a proposal, of which this is stored. A problem is final: the same request would meet it again.
fn receipt(stored: Option<Stored>, request: &CommitRequest, now: Instant) -> Result<CommitReceipt, Problem> {
    let refused = |code, what: String| Err(Problem::new(code, what));
    let Some(Stored { status, receipt, date, zone, technician_days, proposal }) = stored else {
        return refused(ErrorCode::NotFound, "Proposal not found".into());
    };
    if let Some(receipt) = receipt {
        return refused(ErrorCode::NotCommittable, format!("Proposal was already committed as {receipt}"));
    }
    if status != "PROPOSED" {
        return refused(ErrorCode::NotCommittable, format!("Proposal is {status}"));
    }
    if proposal.decision != Decision::Improved {
        let what = format!("Only IMPROVED proposals can be committed; this one is {}", proposal.decision.name());
        return refused(ErrorCode::NotCommittable, what);
    }
    let (covered, sent) = (by_day(&technician_days), by_day(&request.technician_days));
    let (missing, extra) = (without(&covered, &sent), without(&sent, &covered));
    if !(missing.is_empty() && extra.is_empty()) {
        let what = format!(
            "technicianDays must list exactly the technician-days the proposal covers; missing [{missing}], not covered [{extra}]"
        );
        return refused(ErrorCode::InvalidRequest, what);
    }
    if let Some(problem) = frozen(date, &zone, now) {
        return Err(problem);
    }
    let versions = covered.values().zip(sent.values());
    let changed: Vec<_> = versions.filter(|(then, now)| then != now).map(|(&then, _)| then.clone()).collect();
    if !changed.is_empty() {
        let what = "Technician-day changed since the proposal was computed";
        return Err(Problem { changed, ..Problem::new(ErrorCode::Stale, what) });
    }
    Ok(CommitReceipt {
        receipt_id: format!("rcpt-{}", Uuid::new_v4()),
        assignments: assignments(&proposal),
        technician_days: covered.into_values().cloned().collect(),
    })
}

type Versions<'a> = BTreeMap<(&'a str, Date), &'a TechnicianDayVersion>;

fn by_day(days: &[TechnicianDayVersion]) -> Versions<'_> {
    days.iter().map(|day| ((day.technician_id.as_str(), day.service_date), day)).collect()
}

/// The days that the others do not have, in words.
fn without(days: &Versions, others: &Versions) -> String {
    let only = days.keys().filter(|day| !others.contains_key(day));
    let mut only: Vec<String> = only.map(|(technician, date)| format!("{technician} on {date}")).collect();
    only.sort_unstable();
    only.join(", ")
}

fn assignments(proposal: &Proposal) -> Vec<Assignment> {
    let stops = proposal.routes.iter().flat_map(|route| route.stops.iter().map(move |stop| (route, stop)));
    let assignments = stops.map(|(route, stop)| Assignment {
        appointment_id: stop.appointment_id.clone(),
        technician_id: route.technician_id.clone(),
        service_date: route.service_date,
        sequence: stop.sequence,
        planned_start: stop.planned_start,
        planned_end: stop.planned_end,
    });
    assignments.collect()
}
