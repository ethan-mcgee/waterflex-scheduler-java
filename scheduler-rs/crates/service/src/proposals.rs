//! Requests for a proposal, from their body to their answer.
//!
//! A request's ID is claimed in the [store](crate::store) before anything is worked out. An answer that would be the same
//! every time is kept there and given again when the request is sent again; any other gives the ID back.

use crate::answer::{Document, ErrorCode, Problem, Proposal, Reply};
use crate::calculate::{calculate, effort, frozen};
use crate::context::{self, Phase, Timer};
use crate::draft::{Draft, Point};
use crate::facts::Address;
use crate::json;
use crate::log;
use crate::refused::Refused;
use crate::request::{Operation, Request, digest};
use crate::roads::Found;
use crate::scheduler::{Scheduler, Stage, aside};
use crate::store::Claim;
use crate::time::Instant;
use std::collections::HashMap;
use std::sync::Arc;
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
/// How often a request that is worked on looks whether the host has cancelled it.
const LOOK: Duration = Duration::from_millis(500);

impl Scheduler {
    /// Answers a client's request for a proposal once it is worked out.
    pub async fn propose(&self, tenant: &str, operation: Operation, body: &str) -> Reply {
        let request = match read(operation, body) {
            Ok(request) => request,
            Err(problem) => return problem.into(),
        };
        let own = (request.request_id.as_str(), &*digest(&json::write(&*request)));
        let claim = match self.store.claim(tenant, operation.name(), own, lease(&request)).await {
            Ok(claim) => claim,
            Err(declined) => return declined.reply::<Proposal>(),
        };
        let end = self.answer(&claim, &request, Stage::Closed).await;
        self.finish(&claim, end).await
    }

    /// What the host is told in the end. A request that has no answer is given back.
    pub(crate) async fn finish(&self, claim: &Claim, end: Result<Reply, Refused>) -> Reply {
        let refused = match end {
            Ok(reply) => return reply,
            Err(refused) => refused,
        };
        if let Refused::Busy(_) = refused {
            self.metrics.refused.add(1);
        }
        let reply = refused.into();
        self.release(claim, &reply).await;
        reply
    }

    /// Works out the answer to a request and keeps it. Otherwise the claim is still the caller's. The work is given up
    /// when the host cancels the request and when the scheduler comes to this stage.
    pub(crate) async fn answer(&self, claim: &Claim, request: &Arc<Request>, last: Stage) -> Result<Reply, Refused> {
        match self.unless_ended(claim, last, self.work_out(request)).await {
            Ok((proposal, map)) if self.store.propose(claim, request, &map, &proposal).await? => {
                Ok(Reply::new(Proposal::STATUS, &proposal))
            }
            Ok(_) => Err(self.cancel_counted()),
            Err(refused) => self.settle(claim, refused).await,
        }
    }

    /// Does something for a request, until the host cancels the request or the scheduler comes to this stage.
    pub(crate) async fn unless_ended<T>(
        &self,
        claim: &Claim,
        last: Stage,
        work: impl Future<Output = Result<T, Refused>>,
    ) -> Result<T, Refused> {
        // What loses is dropped, and the engine stops with it.
        tokio::select! {
            done = work => done,
            () = self.cancelled(claim) => Err(self.cancel_counted()),
            () = self.reached(last) => Err(Refused::Stopped),
        }
    }

    /// Keeps the problem that a request ended with, if it would meet that every time. Then it is the answer.
    pub(crate) async fn settle(&self, claim: &Claim, refused: Refused) -> Result<Reply, Refused> {
        match refused {
            Refused::Problem(problem) if problem.error.settles() => {
                let kept = self.store.refuse(claim, &problem).await?;
                if kept { Ok(problem.into()) } else { Err(self.cancel_counted()) }
            }
            refused => Err(refused),
        }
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

    pub(crate) fn cancel_counted(&self) -> Refused {
        self.metrics.cancelled.add(1);
        cancelled().into()
    }

    /// Works out the proposal, and tells of which map its roads are.
    async fn work_out(&self, request: &Arc<Request>) -> Result<(Proposal, String), Refused> {
        let snapshot = &request.snapshot;
        if let Some(problem) = frozen(request.date(), &snapshot.time_zone, Instant::now()) {
            return Err(problem.into());
        }
        let metro = self.metro(snapshot)?;
        let ahead = self.admission.wait();
        if ahead > WAIT {
            return Err(Refused::Busy(ahead));
        }
        let routed = async {
            let points = self.locate(snapshot.addresses()).await?;
            let drives = Draft::new(snapshot, request.date(), &points).drives();
            Ok((points, self.between(metro, drives).await?))
        };
        let routed = timeout(ROUTING, routed).await;
        let (points, found) = routed.unwrap_or_else(|_| Err(Refused::unrouted("Road routing unavailable")))?;
        let map = found.map.clone();
        Ok((self.calculate(request, points, found).await?, map))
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
        let _waiter = slot.waiter();
        let (request, effort) = (request.clone(), effort(policy, self.threads));
        let calculation = aside(move |stop| {
            // Free only when the search has really ended, however long ago the host got its answer.
            let _slot = slot;
            let draft = Draft::new(&request.snapshot, request.date(), &points);
            let day = draft.day(|from, to| found.road(from, to));
            calculate(&request, &draft, &day, format!("prop-{}", Uuid::new_v4()), &effort, stop)
        });
        let calculated = timeout(policy.search_time() + RESERVE, calculation).await;
        Ok(calculated.map_err(|_| Refused::late())???)
    }
}

/// Reads the body of a request.
pub(crate) fn read(operation: Operation, body: &str) -> Result<Arc<Request>, Problem> {
    let request = Request::read(operation, body)?;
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
