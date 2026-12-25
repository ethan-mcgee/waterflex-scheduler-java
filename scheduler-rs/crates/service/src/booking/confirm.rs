//! Confirmations. The slot that a customer has chosen becomes an appointment, in the same place on the same route.
//!
//! The host learns only now of the slot, and of the appointments that were moved to make room for it. Its receipt has every
//! appointment of each technician-day on which something is not as the host has it.

use super::offers::in_one_order;
use super::reconcile::{HostDay, Reconciled, stale};
use super::state::{Unwritten, Version};
use super::{ATTEMPTS, HOLD, LEASE};
use crate::answer::{Document, ErrorCode, Problem, Reply};
use crate::calculate::{Failed, frozen};
use crate::commit::{Assignment, CommitReceipt};
use crate::context;
use crate::draft::{Draft, Point, Road};
use crate::facts::{Address, Snapshot, TechnicianDayVersion};
use crate::json::{self, Invalid, is_id};
use crate::refused::Refused;
use crate::request::{digest, own_id};
use crate::scheduler::{Scheduler, Stage, aside};
use crate::store::{Claim, Confirmed, DayWrite, Held, Kept, OfferStatus, SetStatus, Settlement};
use crate::time::Instant;
use engine::evaluate::{Timed, timed};
use engine::problem::Problem as Tables;
use serde::Serialize;
use std::collections::HashMap;
use std::mem::replace;
use std::sync::Arc;
use tokio::time::timeout;
use uuid::Uuid;

/// A request to confirm a slot.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmRequest {
    /// The host's ID for the request, a UUID. The same request sent again gets the same answer.
    pub request_id: String,
    /// The facts of the slot's date as they are now, without the job.
    pub snapshot: Snapshot,
}

impl ConfirmRequest {
    /// Reads the body of a request.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(body: &str) -> Result<Self, Invalid> {
        json::read(body, |node| {
            let object = node.object("", &["requestId", "snapshot"])?;
            let request = Self { request_id: own_id(&object)?, snapshot: object.required("snapshot", Snapshot::read)? };
            request.check().map_err(|what| object.refuse(what))?;
            Ok(request)
        })
    }

    fn check(&self) -> Result<(), String> {
        let days = &self.snapshot.technician_days;
        if days.iter().any(|day| day.service_date != days[0].service_date) {
            return Err("A confirm snapshot covers one date, the hold's".into());
        }
        Version::check(days)
    }

    /// Checks that this slot can be confirmed with this snapshot, before anybody looks at the routes.
    fn allows(&self, held: &Held, now: Instant) -> Result<(), Problem> {
        let refused = |code, what: String| Err(Problem::new(code, what));
        let unavailable = |what: String| refused(ErrorCode::HoldUnavailable, what);
        let (metro, date) = (&held.day.metro, held.day.date);
        if held.expires_at <= now {
            return unavailable("The hold expired".into());
        }
        if (held.set_status, held.status) == (SetStatus::Active, OfferStatus::Held) {
            return unavailable("Select the offer before confirming its hold".into());
        }
        if (held.set_status, held.status) != (SetStatus::Selected, OfferStatus::Selected) {
            return unavailable(format!("The hold is {}", held.status.name().to_lowercase()));
        }
        if self.snapshot.metro_id != *metro {
            return refused(ErrorCode::InvalidRequest, format!("snapshot.metroId must be the hold's metro {metro}"));
        }
        if self.snapshot.technician_days.iter().any(|day| day.service_date != date) {
            return refused(
                ErrorCode::InvalidRequest,
                format!("Every technician-day must be on the hold's date {date}"),
            );
        }
        match frozen(date, &self.snapshot.time_zone, now) {
            Some(problem) => unavailable(problem.message),
            None => Ok(()),
        }
    }
}

impl Scheduler {
    /// Makes a client's slot an appointment.
    pub async fn confirm(&self, tenant: &str, slot: &str, body: &str) -> Reply {
        if !is_id(slot) {
            return Problem::new(ErrorCode::InvalidRequest, "Invalid holdId").into();
        }
        let request = match ConfirmRequest::read(body) {
            Ok(request) => Arc::new(request),
            Err(invalid) => return Problem::from(invalid).into(),
        };
        context::request(&request.request_id);
        let patience = request.snapshot.policy.booking_time();
        let own = (request.request_id.as_str(), &*digest(&format!("{slot}\n{}", json::write(&*request))));
        let claim = match self.store.claim(tenant, "BOOKING_CONFIRM", own, patience + LEASE).await {
            Ok(claim) => claim,
            Err(declined) => return declined.reply::<CommitReceipt>(),
        };
        let end = timeout(patience, self.confirm_in_turn(tenant, &claim, slot, &request)).await;
        let late = |_| {
            let what = "The confirm did not finish before its deadline";
            Err(Problem::new(ErrorCode::CalculationUnavailable, what).into())
        };
        self.finish(&claim, end.unwrap_or_else(late)).await
    }

    async fn confirm_in_turn(
        &self,
        tenant: &str,
        claim: &Claim,
        slot: &str,
        request: &Arc<ConfirmRequest>,
    ) -> Result<Reply, Refused> {
        for _ in 0..ATTEMPTS {
            let settlement = match self.unless_ended(claim, Stage::Closed, self.judge(tenant, slot, request)).await {
                Ok(settlement) => settlement,
                Err(refused) => return self.settle(claim, refused).await,
            };
            match self.store.confirm(claim, &settlement).await? {
                Kept::All => return Ok(settlement.reply),
                Kept::Cancelled => return Err(self.cancel_counted()),
                Kept::Moved => {}
            }
        }
        Err(Problem::new(ErrorCode::Busy, "Other bookings kept changing this date; retry").into())
    }

    /// Works out how the request ends with the slot and its date as they are stored now.
    async fn judge(&self, tenant: &str, slot: &str, request: &Arc<ConfirmRequest>) -> Result<Settlement, Refused> {
        let now = Instant::now();
        let Some(held) = self.store.held(tenant, slot).await? else {
            return Err(Problem::new(ErrorCode::NotFound, "Hold not found").into());
        };
        if let Some(receipt) = &held.receipt {
            let reply = Reply::new(CommitReceipt::STATUS, receipt);
            return Ok(Settlement { day: None, confirmed: None, reply });
        }
        request.allows(&held, now)?;
        let snapshot = &request.snapshot;
        let metro = self.metro(snapshot)?;
        let state = held.stored.state.clone().unwrap_or_default();
        let Some(job) = state.holds.get(slot).map(|hold| &hold.job_id) else {
            return Err(Problem::new(ErrorCode::HoldUnavailable, "The hold no longer stands").into());
        };
        snapshot.lacks(job).map_err(|what| Problem::new(ErrorCode::InvalidRequest, what))?;
        in_one_order(&snapshot.appointments)?;

        let points = self.locate(snapshot.addresses()).await?;
        let host = Draft::new(snapshot, held.day.date, &points);
        let routes = HostDay::from(&host);
        let changed = routes.outdated(&state, held.day.date, now);
        if !changed.is_empty() {
            return Err(stale(changed).into());
        }
        let kept = routes.reconcile(Some(state), None, now);
        if !kept.state.holds.contains_key(slot) {
            return Ok(lost(&held, kept, "The hold was lost: the host changed a route it depended on"));
        }
        let drives = kept.state.arrange(&host).iter().flat_map(Draft::current_drives).collect();
        let roads = self.between(metro, drives).await?;
        let request = request.clone();
        let settled =
            aside(move |_| settle(&held, kept, &request.snapshot, &points, |from, to| roads.road(from, to), now));
        Ok(settled.await??)
    }
}

/// Makes the slot an appointment if the scheduler's routes hold with these facts, which the host has now. Its addresses are
/// at these points. A route that is as the host has it does not matter: what is wrong with it is not about the slot.
fn settle(
    held: &Held,
    kept: Reconciled,
    snapshot: &Snapshot,
    points: &HashMap<Address, Point>,
    road: impl Fn(Point, Point) -> Option<Road>,
    now: Instant,
) -> Result<Settlement, Failed> {
    let broken = |what: &str| Failed::Broken(what.into());
    let host = Draft::new(snapshot, held.day.date, points);
    let draft = kept.state.arrange(&host).ok_or_else(|| broken("a date has other visits than the host"))?;
    let day = draft.day(road);
    let tables = Tables::new(&day).map_err(|refused| Failed::uncountable(&refused))?;
    let mut routes = Vec::new();
    for (technician, who) in day.technicians.iter().enumerate() {
        match timed(&day, &tables, technician, &who.route)? {
            Some(Timed { route, .. }) => routes.push(draft.route(&day, technician, &route)),
            None if kept.state.technicians.get(&who.id).is_some_and(|known| known.route == known.expected) => {}
            None => {
                let kept = HostDay::from(&host).without_holds(kept);
                return Ok(lost(held, kept, "The hold was lost: the day no longer fits the host's current facts"));
            }
        }
    }
    let Reconciled { mut state, ended } = kept;
    let hold = state.holds.remove(&held.slot).ok_or_else(|| broken("the slot is not on its date"))?;
    let planned: HashMap<&str, Instant> =
        snapshot.appointments.iter().map(|visit| (visit.id.as_str(), visit.planned_start)).collect();
    let (mut assignments, mut technician_days) = (Vec::new(), Vec::new());
    for route in routes {
        let known = state.technicians.get_mut(&route.technician_id).ok_or_else(|| broken("nobody has the route"))?;
        let own = known.route.iter_mut().filter(|visit| **visit == held.slot);
        own.for_each(|visit| visit.clone_from(&hold.job_id));
        let written = known.route.iter().filter(|visit| !state.holds.contains_key(*visit)).cloned().collect();
        let before = replace(&mut known.expected, written);
        let rerouted = before != known.expected;
        if rerouted {
            known.unwritten = Some(Unwritten { before, until: now.minutes_after(HOLD) });
        }
        let stops = route.stops.into_iter().filter(|stop| !state.holds.contains_key(&stop.appointment_id));
        let visits = stops.zip(0..).map(|(stop, sequence)| Assignment {
            appointment_id: if stop.appointment_id == held.slot { hold.job_id.clone() } else { stop.appointment_id },
            technician_id: route.technician_id.clone(),
            service_date: route.service_date,
            sequence,
            planned_start: stop.planned_start,
            planned_end: stop.planned_end,
        });
        let visits: Vec<Assignment> = visits.collect();
        let as_planned = |visit: &Assignment| planned.get(visit.appointment_id.as_str()) == Some(&visit.planned_start);
        if !rerouted && visits.iter().all(as_planned) {
            continue;
        }
        assignments.extend(visits);
        technician_days.push(TechnicianDayVersion {
            technician_id: route.technician_id,
            service_date: route.service_date,
            last_modified: known.version.0,
        });
    }
    state.check().map_err(Failed::Broken)?;
    let receipt = CommitReceipt { receipt_id: format!("rcpt-{}", Uuid::new_v4()), assignments, technician_days };
    let write = DayWrite { version: held.stored.version, state, ended, placed: true };
    Ok(Settlement {
        day: Some((held.day.clone(), write)),
        reply: Reply::new(CommitReceipt::STATUS, &receipt),
        confirmed: Some(Confirmed { offer: held.offer.clone(), set: held.set.clone(), receipt: receipt.receipt_id }),
    })
}

/// The slot is gone, and what is kept of its date says so from now on.
fn lost(held: &Held, Reconciled { state, ended }: Reconciled, what: &str) -> Settlement {
    let write = DayWrite { version: held.stored.version, state, ended, placed: true };
    let reply = Problem::new(ErrorCode::HoldUnavailable, what).into();
    Settlement { day: Some((held.day.clone(), write)), confirmed: None, reply }
}
