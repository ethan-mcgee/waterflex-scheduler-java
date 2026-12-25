//! Requests for a proposal, from their body to their answer.
//!
//! A request's ID is claimed in the [store] before anything is worked out. An answer that would be the same
//! every time is kept there and given again when the request is sent again; any other gives the ID back.

use crate::answer::{ErrorCode, Problem, Proposal, Reply};
use crate::calculate::{Failed, calculate, effort, frozen};
use crate::draft::{Draft, Point};
use crate::facts::{Address, Snapshot};
use crate::http::Unanswered;
use crate::json::{self, Invalid};
use crate::log;
use crate::request::{Operation, Request, digest};
use crate::roads::{self, Found, Metro};
use crate::scheduler::Scheduler;
use crate::store::{self, Claim, Known};
use crate::time::Instant;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::time::timeout;
use uuid::Uuid;

/// How long finding places and roads may take.
const ROUTING: Duration = Duration::from_secs(30);
/// How long a request waits for a slot. When those ahead of it need longer than this, it is refused at once.
const WAIT: Duration = Duration::from_secs(5);
/// How much longer than its search a calculation may take.
const RESERVE: Duration = Duration::from_secs(5);
/// How much longer than its search a calculation is expected to take.
const OVERHEAD: Duration = Duration::from_secs(2);
/// How much longer than its search a request may be anybody's, which is longer than all of the above together.
const LEASE: Duration = Duration::from_secs(65);
/// The most drives that a day may have, which is that of 250 visits with 75 technicians or 300 with 16.
const MOST_DRIVES: usize = 100_000;

/// Why a request has no proposal, and for a busy scheduler how long the host should wait.
struct Refused(Problem, Option<Duration>);

impl From<Problem> for Refused {
    fn from(problem: Problem) -> Self {
        Self(problem, None)
    }
}

impl From<store::Failure> for Refused {
    fn from(failure: store::Failure) -> Self {
        unstored(&failure).into()
    }
}

impl From<Refused> for Reply {
    fn from(Refused(problem, wait): Refused) -> Self {
        let reply = Self::from(problem);
        let seconds = wait.map(|wait| wait.as_millis().div_ceil(1000).clamp(1, 300));
        Self { retry_after: seconds.and_then(|seconds| seconds.try_into().ok()).or(reply.retry_after), ..reply }
    }
}

impl Scheduler {
    /// Answers a client's request for a proposal.
    pub async fn propose(self: Arc<Self>, tenant: String, operation: Operation, body: String) -> Reply {
        let request = match Request::read(operation, &body) {
            Ok(request) => Arc::new(request),
            Err(Invalid(what)) => return Problem::new(ErrorCode::InvalidRequest, what).into(),
        };
        let digest = digest(&json::write(&*request));
        let lease = request.snapshot.policy.search_time() + LEASE;
        let claim = match self.store.claim(&tenant, &request.request_id, operation, &digest, lease).await {
            Ok(Known::New(claim)) => claim,
            Ok(Known::Answered(status, body)) => return again(status, &body),
            Ok(Known::Taken) => {
                let what = "requestId was already used with a different request";
                return Problem::new(ErrorCode::InvalidRequest, what).into();
            }
            Ok(Known::Running) => {
                return Problem::new(ErrorCode::Busy, "A request with this requestId is still running").into();
            }
            Err(failure) => return unstored(&failure).into(),
        };
        // Whatever returns from here is kept.
        let reply = match self.work(&claim, &request).await {
            Ok(proposal) => return Reply { status: 201, body: json::write(&proposal), retry_after: None },
            Err(refused) if refused.0.error.settles() => match self.store.refuse(&claim, &refused.0).await {
                Ok(()) => return refused.into(),
                Err(failure) => unstored(&failure).into(),
            },
            Err(refused) => refused.into(),
        };
        if let Err(failure) = self.store.release(&claim).await {
            log::warn(format_args!("Request {} stays claimed until its lease ends: {failure}", request.request_id));
        }
        reply
    }

    /// Works out the proposal and keeps it.
    async fn work(&self, claim: &Claim, request: &Arc<Request>) -> Result<Proposal, Refused> {
        let snapshot = &request.snapshot;
        if let Some(problem) = frozen(request, Instant::now()) {
            return Err(problem.into());
        }
        let metro = self.roads.metro(&snapshot.metro_id).ok_or_else(|| {
            let what = format!("No routing service is configured for metro {}", snapshot.metro_id);
            Problem::new(ErrorCode::IncompleteFacts, what)
        })?;
        let (visits, days) = (snapshot.appointments.len(), snapshot.technician_days.len());
        if visits.saturating_mul(visits + 2 * days) > MOST_DRIVES {
            let what = format!("{visits} appointments on {days} technician-days are more than one request can have");
            return Err(Problem::new(ErrorCode::IncompleteFacts, what).into());
        }
        let ahead = self.admission.wait();
        if ahead > WAIT {
            return Err(busy(ahead));
        }
        let routed = timeout(ROUTING, self.route(metro, request)).await;
        let (points, found) = routed.unwrap_or_else(|_| Err(unrouted("Road routing unavailable")))?;
        let map = found.map.clone();
        let proposal = self.calculate(request, points, found).await?;
        self.store.propose(claim, request, &map, &proposal).await?;
        Ok(proposal)
    }

    /// Where the places without coordinates are, and the roads between all of them.
    async fn route(&self, metro: &Metro, request: &Request) -> Result<(HashMap<Address, Point>, Found), Refused> {
        let points = self.places.find(request.snapshot.addresses()).await.map_err(|why| {
            log::warn(format_args!("Address lookup for request {} failed: {why}", request.request_id));
            unrouted(match why {
                Unanswered::Late => "Address lookup timed out",
                Unanswered::Malformed => "Address lookup returned invalid data",
                Unanswered::Unreachable | Unanswered::Refused(_) => "Address lookup unavailable",
            })
        })?;
        let drives = Draft::new(request, |address| points.get(address).copied()).drives();
        let found = self.roads.between(&self.store, metro, drives).await.map_err(|why| match why {
            roads::Failure::Store(failure) => failure.into(),
            roads::Failure::Unavailable(why) => {
                log::warn(format_args!("Routing for request {} failed: {why}", request.request_id));
                unrouted("Road routing unavailable")
            }
        })?;
        Ok((points, found))
    }

    /// Runs the engine once there is a slot.
    async fn calculate(
        &self,
        request: &Arc<Request>,
        points: HashMap<Address, Point>,
        found: Found,
    ) -> Result<Proposal, Refused> {
        let policy = &request.snapshot.policy;
        let slot = self.admission.enter(policy.search_time() + OVERHEAD, WAIT).await.map_err(busy)?;
        let (effort, cancel) = (effort(policy, self.threads), Arc::new(AtomicBool::new(false)));
        let calculation = tokio::task::spawn_blocking({
            let (request, cancel) = (request.clone(), cancel.clone());
            move || {
                // Free only when the search has really ended, however long ago the host got its answer.
                let _slot = slot;
                let draft = Draft::new(&request, |address| points.get(address).copied());
                let day = draft.day(|from, to| found.roads.get(&(from, to)).copied().flatten());
                calculate(&draft, &day, format!("prop-{}", Uuid::new_v4()), &effort, &cancel)
            }
        });
        let broken = |what: String| {
            log::error(format_args!("The calculation of request {} failed: {what}", request.request_id));
            let what = "The scheduler failed while calculating this request; nothing was stored, and sending it again \
                fails the same way until the scheduler is fixed";
            Refused::from(Problem::new(ErrorCode::InternalError, what))
        };
        match timeout(policy.search_time() + RESERVE, calculation).await {
            Ok(Ok(Ok(proposal))) => Ok(proposal),
            Ok(Ok(Err(Failed::Facts(problem)))) => Err(problem.into()),
            Ok(Ok(Err(Failed::Broken(what)))) => Err(broken(what)),
            Ok(Err(panicked)) => Err(broken(panicked.to_string())),
            Err(_) => {
                cancel.store(true, Ordering::Relaxed);
                Err(Problem::new(ErrorCode::CalculationUnavailable, "The calculation deadline passed").into())
            }
        }
    }
}

/// An answer that was kept, in the contract's words.
fn again(status: u16, body: &str) -> Reply {
    let written = if status == 201 {
        json::read(body, Proposal::read).map(|proposal| json::write(&proposal))
    } else {
        json::read(body, Problem::read).map(|problem| json::write(&problem))
    };
    match written {
        Ok(body) => Reply { status, body, retry_after: None },
        Err(Invalid(what)) => failed(format_args!("a stored answer cannot be read: {what}")).into(),
    }
}

fn unrouted(what: &str) -> Refused {
    Problem::new(ErrorCode::RoutingUnavailable, what).into()
}

fn busy(ahead: Duration) -> Refused {
    let what = "Daily calculations ahead of this one would not finish in time; retry after the Retry-After seconds";
    Refused(Problem::new(ErrorCode::Busy, what), Some(ahead))
}

/// What a host is told when the store fails.
pub(crate) fn unstored(failure: &store::Failure) -> Problem {
    match failure {
        store::Failure::Lost(what) => {
            log::warn(format_args!("Database unavailable: {what}"));
            let what =
                "The scheduler could not reach its database; send the same call again after the Retry-After seconds";
            Problem::new(ErrorCode::ServiceUnavailable, what)
        }
        store::Failure::Broken(what) => failed(what),
    }
}

/// What a host is told when the scheduler is at fault.
pub(crate) fn failed(what: impl std::fmt::Display) -> Problem {
    log::error(format_args!("A call failed: {what}"));
    let what = "The scheduler failed while handling this call; nothing was stored. Report it with the requestId rather \
        than retrying";
    Problem::new(ErrorCode::InternalError, what)
}

impl Snapshot {
    /// The addresses of the places without coordinates.
    fn addresses(&self) -> impl Iterator<Item = &Address> {
        let ends = self.technician_days.iter().flat_map(|day| [&day.start, &day.end]);
        let places = ends.chain(self.appointments.iter().map(|visit| &visit.location));
        places.filter(|place| place.lat.is_none() || place.lng.is_none()).filter_map(|place| place.address.as_ref())
    }
}
