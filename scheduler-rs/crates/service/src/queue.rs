//! Requests that the host does not wait for. They stand in the [store](crate::store) until a worker takes them, of this
//! replica or another, and a Java one is as good. The host asks what became of them.

use crate::answer::{Answer, ErrorCode, Problem, Progress, Proposal, Reply, RequestResult, RequestStatus};
use crate::context::{self, Context};
use crate::json::Invalid;
use crate::log;
use crate::proposals::{cancelled, lease, read};
use crate::refused::{Refused, failed, unstored};
use crate::request::{Operation, REQUEST_ID, request_id};
use crate::scheduler::{Scheduler, Stage};
use crate::store::{Declined, Failure, Job};
use futures_util::future::join_all;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Notify;
use tokio::time::sleep;
use uuid::Uuid;

/// How many times a request is started. When its worker is gone each time, it may be the request that ends them.
const TRIES: i32 = 3;
/// How long a request rests when the store has failed.
const REST: Duration = Duration::from_secs(30);
/// How many seconds a host should wait before it asks about a request again.
const ASK_AGAIN: u32 = 3;
/// How many seconds a host should wait before it sends a request again for which the queue had no time.
const SEND_AGAIN: u32 = 30;

/// How this replica works off the queue.
#[derive(Debug)]
pub struct Queue {
    /// How many requests it works on at the same time. None leaves them to other replicas.
    pub workers: usize,
    /// What it is called in the store.
    pub name: String,
    /// How often it looks for requests that came through other replicas.
    pub poll: Duration,
    /// How long a request may wait. After that it ends without a start.
    pub longest_wait: Duration,
    /// How many requests a client may have in the queue.
    pub limit: i64,
    /// Wakes a worker for a request that came through this replica.
    pub wake: Notify,
}

/// What a try leads to.
enum Outcome {
    /// The request has its answer, with this status.
    Answered(u16),
    /// It ends without an answer. The host is told this.
    Ended(Reply),
    /// It rests for this long and then comes again. The flag tells whether it has used up one of its tries.
    Again(Duration, bool),
}

impl Scheduler {
    /// Queues a client's request for a proposal, and tells where to ask for the answer.
    pub async fn enqueue(&self, tenant: &str, operation: Operation, body: &str) -> Reply {
        let request = match read(operation, body) {
            Ok(request) => request,
            Err(problem) => return problem.into(),
        };
        let rules = (self.queue.longest_wait, self.queue.limit);
        match self.store.enqueue(tenant, operation, &request, lease(&request), rules).await {
            Ok(()) => self.queue.wake.notify_one(),
            Err(Declined::Running) => {}
            Err(declined) => return declined.reply::<Proposal>(),
        }
        let status = match self.status(tenant, &request.request_id).await {
            Ok(Some(status)) => status,
            // It ended just now, without an answer.
            Ok(None) => return Declined::Running.reply::<Proposal>(),
            Err(problem) => return problem.into(),
        };
        match status.result {
            Some(RequestResult { status, body, retry_after_seconds }) => {
                Reply { retry_after: retry_after_seconds, ..Reply::new(status, &body) }
            }
            None => Reply {
                retry_after: Some(ASK_AGAIN),
                location: Some(format!("/api/v1/requests/{}", request.request_id)),
                ..Reply::new(202, &status)
            },
        }
    }

    /// Tells a client how far its request for a proposal has come.
    pub async fn describe(&self, tenant: &str, id: &str) -> Reply {
        let Some(id) = request_id(id) else { return Problem::new(ErrorCode::InvalidRequest, REQUEST_ID).into() };
        context::request(&id);
        match self.status(tenant, &id).await {
            Ok(Some(status)) => {
                let goes_on = status.state != Progress::Completed;
                Reply { retry_after: goes_on.then_some(ASK_AGAIN), ..Reply::new(200, &status) }
            }
            Ok(None) => {
                Problem::new(ErrorCode::NotFound, "No daily or repair proposal request with this requestId").into()
            }
            Err(problem) => problem.into(),
        }
    }

    /// Cancels a client's request, of any operation and on any replica.
    ///
    /// # Errors
    /// With the answer to a call that cancelled nothing.
    pub async fn cancel(&self, tenant: &str, id: &str) -> Result<(), Reply> {
        let id = request_id(id).ok_or_else(|| Problem::new(ErrorCode::InvalidRequest, REQUEST_ID))?;
        context::request(&id);
        match self.store.cancel(tenant, &id, &cancelled().into()).await {
            Ok(true) => Ok(()),
            Ok(false) => {
                let what = "No calculation with this requestId is queued or in progress";
                Err(Problem::new(ErrorCode::NotFound, what).into())
            }
            Err(failure) => Err(unstored(&failure).into()),
        }
    }

    async fn status(&self, tenant: &str, id: &str) -> Result<Option<RequestStatus>, Problem> {
        let Some(standing) = self.store.standing(tenant, id).await.map_err(|failure| unstored(&failure))? else {
            return Ok(None);
        };
        let result = standing.end.map(|(status, body, retry_after_seconds)| {
            Answer::read(status, &body).map(|body| RequestResult { status, body, retry_after_seconds })
        });
        let result = result.transpose();
        let result = result.map_err(|Invalid(what)| failed(format_args!("a stored answer cannot be read: {what}")))?;
        Ok(Some(RequestStatus {
            request_id: id.into(),
            operation: standing.operation,
            state: standing.progress,
            queued_at: standing.queued,
            started_at: standing.started,
            result,
        }))
    }

    /// Works off the queue until the scheduler stops.
    pub async fn work(self: Arc<Self>) {
        let name = format!("{}/{}", self.queue.name, &Uuid::new_v4().simple().to_string()[..8]);
        log::info(format_args!("Queue: {} worker(s) as {name}", self.queue.workers));
        let workers = (0..self.queue.workers).map(|number| self.clone().worker(format!("{name}#{number}")));
        join_all(workers.map(tokio::spawn)).await;
    }

    async fn worker(self: Arc<Self>, name: String) {
        let mut lost = false;
        loop {
            // Another replica may have a slot now, so nothing is taken here only to wait.
            tokio::select! {
                biased;
                () = self.reached(Stage::Draining) => return,
                () = self.admission.free() => {}
            }
            match self.store.next(&name, self.queue.longest_wait).await {
                Ok(Some(job)) => {
                    // On its own, so that the worker outlives it whatever happens.
                    if let Err(panicked) = tokio::spawn(self.clone().work_off(job)).await {
                        self.metrics.failed.add(1);
                        log::error(format_args!("A queued request comes again when its lease is over: {panicked}"));
                    }
                    lost = false;
                    continue;
                }
                Ok(None) => lost = false,
                // Said once, and not at every look.
                Err(_) if lost => {}
                Err(Failure::Lost(what) | Failure::Broken(what)) => {
                    log::warn(format_args!("Worker {name} cannot look into the queue: {what}"));
                    lost = true;
                }
            }
            tokio::select! {
                () = self.queue.wake.notified() => {}
                () = sleep(self.queue.poll) => {}
                () = self.reached(Stage::Draining) => return,
            }
        }
    }

    /// Works on a request from the queue.
    async fn work_off(self: Arc<Self>, job: Job) {
        let (context, started) = (Arc::new(Context::default()), Instant::now());
        let work = async {
            context::tenant(job.claim.tenant());
            context::request(job.claim.request());
            let end = self.end(&job).await;
            let (operation, breakdown) = (format!("QUEUED {}", job.operation.name()), context.breakdown());
            let (attempt, elapsed) = (job.attempts, started.elapsed().as_millis());
            log::info(format_args!(
                r#"job operation="{operation}" {end} attempt={attempt} elapsedMs={elapsed}{breakdown}"#
            ));
            if context.worked() {
                self.metrics.worked(&operation, &context);
            }
        };
        context::within(context.clone(), work).await;
    }

    /// Works on a request from the queue until it has ended or is back in the queue. Tells the log which.
    async fn end(&self, job: &Job) -> String {
        let end = match self.attempt(job).await {
            Outcome::Answered(status) => return format!("status={status}"),
            Outcome::Ended(end) => end,
            Outcome::Again(rest, counted) => match self.store.requeue(&job.claim, rest, counted).await {
                Ok(true) => return format!("status=again after={}s", rest.as_secs()),
                Ok(false) => {
                    self.metrics.cancelled.add(1);
                    cancelled().into()
                }
                Err(failure) => {
                    log::warn(format_args!("The request comes again when its lease is over: {failure}"));
                    return "status=left".into();
                }
            },
        };
        self.release(&job.claim, &end).await;
        format!("status={}", end.status)
    }

    async fn attempt(&self, job: &Job) -> Outcome {
        if job.expired {
            self.metrics.expired.add(1);
            let minutes = self.queue.longest_wait.as_secs() / 60;
            let what = format!(
                "The request waited longer than {minutes} minutes in the queue without starting; send it again"
            );
            let end = Problem::new(ErrorCode::Busy, what).into();
            return Outcome::Ended(Reply { retry_after: Some(SEND_AGAIN), ..end });
        }
        if job.attempts > TRIES {
            let what = format!("The calculation stopped {TRIES} times before it finished; send the request again");
            return Outcome::Ended(Problem::new(ErrorCode::CalculationUnavailable, what).into());
        }
        self.metrics.started.add(1);
        let request = match read(job.operation, &job.body) {
            Ok(request) => request,
            Err(Problem { message, .. }) => {
                return Outcome::Ended(failed(format_args!("a queued request cannot be read: {message}")).into());
            }
        };
        match self.answer(&job.claim, &request, Stage::Drained).await {
            Ok(reply) => Outcome::Answered(reply.status),
            Err(Refused::Problem(problem)) => Outcome::Ended(problem.into()),
            // The workers look again only when there is a slot, so it does not have to rest.
            Err(Refused::Busy(_) | Refused::Stopped) => Outcome::Again(Duration::ZERO, false),
            Err(Refused::Unstored(failure)) => {
                self.metrics.failed.add(1);
                log::warn(format_args!("The store failed: {failure}"));
                Outcome::Again(REST, true)
            }
        }
    }
}
