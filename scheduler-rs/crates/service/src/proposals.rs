//! Requests for a proposal, from their body to their answer.
//!
//! A request's ID is claimed in the [store] before anything is worked out. An answer that would be the same
//! every time is kept there and given again when the request is sent again; any other gives the ID back.

use crate::answer::{Answer, ErrorCode, Problem, Proposal, Reply};
use crate::calculate::{Failed, calculate, effort, frozen};
use crate::context::{self, Phase, Timer};
use crate::draft::{Draft, Point};
use crate::facts::{Address, Snapshot};
use crate::http::Unanswered;
use crate::json::Invalid;
use crate::log;
use crate::request::{Operation, Request};
use crate::roads::{self, Found, Metro};
use crate::scheduler::{Scheduler, Stage};
use crate::store::{self, Claim, Declined};
use crate::time::Instant;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::time::{sleep, timeout};
use uuid::Uuid;

/// How long finding places and roads may take.
const ROUTING: Duration = Duration::from_secs(30);
/// How long a request waits for a slot. When those ahead of it need longer than this, it is refused at once.
const WAIT: Duration = Duration::from_secs(5);
/// How much longer than its search a calculation may take.
const RESERVE: Duration = Duration::from_secs(5);
/// How much longer than its search a calculation is expected to take.
const OVERHEAD: Duration = Duration::from_secs(2);
/// How much longer than its search a claim lasts, which is more than all of the above together.
const LEASE: Duration = Duration::from_secs(65);
/// The most drives that a day may have, which is that of 250 visits with 75 technicians or 300 with 16.
const MOST_DRIVES: usize = 100_000;
/// How often a request that is worked on looks whether the host has cancelled it.
const LOOK: Duration = Duration::from_millis(500);

/// Why a request has no answer to keep.
#[derive(Debug)]
pub(crate) enum Refused {
    /// The host is told this. When it [settles](ErrorCode::settles) the matter, it is the answer after all.
    Problem(Problem),
    /// There is no slot, and probably none for this long.
    Busy(Duration),
    /// The store failed.
    Unstored(store::Failure),
    /// The scheduler stops.
    Stopped,
}

impl From<Problem> for Refused {
    fn from(problem: Problem) -> Self {
        Self::Problem(problem)
    }
}

impl From<store::Failure> for Refused {
    fn from(failure: store::Failure) -> Self {
        Self::Unstored(failure)
    }
}

impl From<Refused> for Reply {
    fn from(refused: Refused) -> Self {
        match refused {
            Refused::Problem(problem) => problem.into(),
            Refused::Busy(wait) => {
                let what = "Daily calculations ahead of this one would not finish in time; retry after the Retry-After \
                    seconds";
                let seconds = wait.as_millis().div_ceil(1000).clamp(1, 300).try_into().ok();
                Self { retry_after: seconds, ..Problem::new(ErrorCode::Busy, what).into() }
            }
            Refused::Unstored(failure) => unstored(&failure).into(),
            Refused::Stopped => {
                let what = "The scheduler was stopped before the calculation was done; send the request again";
                Problem::new(ErrorCode::CalculationUnavailable, what).into()
            }
        }
    }
}

impl From<Declined> for Reply {
    fn from(declined: Declined) -> Self {
        let problem = |code, what| Problem::new(code, what).into();
        match declined {
            Declined::Answered(status, body) => match Answer::read(status, &body) {
                Ok(answer) => Self::new(status, &answer),
                Err(Invalid(what)) => failed(format_args!("a stored answer cannot be read: {what}")).into(),
            },
            Declined::Taken => {
                problem(ErrorCode::InvalidRequest, "requestId was already used with a different request")
            }
            Declined::Running => problem(ErrorCode::Busy, "A request with this requestId is still running"),
            Declined::Full(limit) => {
                let what = format!("This tenant already has {limit} daily calculations queued or running");
                Self { retry_after: Some(30), ..Problem::new(ErrorCode::Busy, what).into() }
            }
            Declined::Failed(failure) => unstored(&failure).into(),
        }
    }
}

impl Scheduler {
    /// Answers a client's request for a proposal once it is worked out.
    pub async fn propose(&self, tenant: &str, operation: Operation, body: &str) -> Reply {
        let request = match read(operation, body) {
            Ok(request) => request,
            Err(problem) => return problem.into(),
        };
        let claim = match self.store.claim(tenant, operation, &request, lease(&request)).await {
            Ok(claim) => claim,
            Err(declined) => return declined.into(),
        };
        let refused = match self.answer(&claim, &request, Stage::Closed).await {
            Ok(reply) => return reply,
            Err(refused) => refused,
        };
        if let Refused::Busy(_) = refused {
            self.metrics.refused.add(1);
        }
        let reply = refused.into();
        self.release(&claim, &reply).await;
        reply
    }

    /// Works out the answer to a request and keeps it. Otherwise the claim is still the caller's. The work is given up
    /// when the host cancels the request and when the scheduler comes to this stage.
    pub(crate) async fn answer(&self, claim: &Claim, request: &Arc<Request>, last: Stage) -> Result<Reply, Refused> {
        // What loses is dropped, and the engine stops with it.
        let found = tokio::select! {
            found = self.work_out(request) => found,
            () = self.cancelled(claim) => return Err(self.cancel_counted()),
            () = self.reached(last) => return Err(Refused::Stopped),
        };
        let (reply, kept) = match found {
            Ok((proposal, map)) => {
                (Reply::new(201, &proposal), self.store.propose(claim, request, &map, &proposal).await?)
            }
            Err(Refused::Problem(problem)) if problem.error.settles() => {
                let kept = self.store.refuse(claim, &problem).await?;
                (problem.into(), kept)
            }
            Err(refused) => return Err(refused),
        };
        if kept { Ok(reply) } else { Err(self.cancel_counted()) }
    }

    /// Gives a request back that ended with something that is not its answer.
    pub(crate) async fn release(&self, claim: &Claim, end: &Reply) {
        if let Err(failure) = self.store.release(claim, end).await {
            log::warn(format_args!("The request stays claimed until its lease ends: {failure}"));
        }
    }

    /// Waits until the host has cancelled a request, through this replica or another.
    async fn cancelled(&self, claim: &Claim) {
        loop {
            sleep(LOOK).await;
            // A store that cannot tell is asked again. If the work ends before it can, it tells when it is to keep the
            // answer.
            if let Ok(true) = self.store.cancelled(claim, LOOK).await {
                return;
            }
        }
    }

    fn cancel_counted(&self) -> Refused {
        self.metrics.cancelled.add(1);
        cancelled().into()
    }

    /// Works out the proposal, and tells of which map its roads are.
    async fn work_out(&self, request: &Arc<Request>) -> Result<(Proposal, String), Refused> {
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
            return Err(Refused::Busy(ahead));
        }
        let routed = timeout(ROUTING, self.route(metro, request)).await;
        let (points, found) = routed.unwrap_or_else(|_| Err(unrouted("Road routing unavailable")))?;
        let map = found.map.clone();
        Ok((self.calculate(request, points, found).await?, map))
    }

    /// Where the places without coordinates are, and the roads between all of them.
    async fn route(&self, metro: &Metro, request: &Request) -> Result<(HashMap<Address, Point>, Found), Refused> {
        let _timer = Timer::start(Phase::Routing);
        let points = self.places.find(request.snapshot.addresses()).await.map_err(|why| {
            log::warn(format_args!("Address lookup failed: {why}"));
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
                log::warn(format_args!("Routing failed: {why}"));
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
        let slot = {
            let _timer = Timer::start(Phase::Queue);
            self.admission.enter(policy.search_time() + OVERHEAD, WAIT).await.map_err(Refused::Busy)?
        };
        let _timer = Timer::start(Phase::Calculation);
        let (effort, wanted) = (effort(policy, self.threads), Wanted::default());
        let calculation = tokio::task::spawn_blocking({
            let (request, stop) = (request.clone(), wanted.0.clone());
            move || {
                // Free only when the search has really ended, however long ago the host got its answer.
                let _slot = slot;
                let draft = Draft::new(&request, |address| points.get(address).copied());
                let day = draft.day(|from, to| found.roads.get(&(from, to)).copied().flatten());
                calculate(&draft, &day, format!("prop-{}", Uuid::new_v4()), &effort, &stop)
            }
        });
        match timeout(policy.search_time() + RESERVE, calculation).await {
            Ok(Ok(Ok(proposal))) => Ok(proposal),
            Ok(Ok(Err(Failed::Facts(problem)))) => Err(problem.into()),
            Ok(Ok(Err(Failed::Broken(what)))) => Err(broken(what)),
            Ok(Err(panicked)) => Err(broken(panicked)),
            Err(_) => Err(Problem::new(ErrorCode::CalculationUnavailable, "The calculation deadline passed").into()),
        }
    }
}

/// Stops the engine when nobody waits any more for what it finds.
#[derive(Default)]
struct Wanted(Arc<AtomicBool>);

impl Drop for Wanted {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// Reads the body of a request.
pub(crate) fn read(operation: Operation, body: &str) -> Result<Arc<Request>, Problem> {
    let request = Request::read(operation, body).map_err(|Invalid(what)| Problem::new(ErrorCode::InvalidRequest, what));
    let request = request?;
    context::request(&request.request_id);
    Ok(Arc::new(request))
}

/// How long the claim on a request lasts, unless whoever works on it is done before.
pub(crate) fn lease(request: &Request) -> Duration {
    request.snapshot.policy.search_time() + LEASE
}

/// What a host is told of a request that it has cancelled.
pub(crate) fn cancelled() -> Problem {
    let what = "The request was cancelled; nothing was stored, and retrying it with the same requestId runs it again";
    Problem::new(ErrorCode::Cancelled, what)
}

fn unrouted(what: &str) -> Refused {
    Problem::new(ErrorCode::RoutingUnavailable, what).into()
}

/// What a host is told when the engine is at fault.
fn broken(what: impl std::fmt::Display) -> Refused {
    log::error(format_args!("The calculation failed: {what}"));
    let what = "The scheduler failed while calculating this request; nothing was stored, and sending it again fails the \
        same way until the scheduler is fixed";
    Problem::new(ErrorCode::InternalError, what).into()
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
