//! The queue: requests that wait for a worker of any replica, and what became of them.

use super::{Claim, Declined, Failure, Store, as_tenant, become_tenant, forget, http_status, limited, take, within};
use crate::answer::{Progress, Reply};
use crate::json;
use crate::request::{Operation, Request, digest};
use crate::time::Instant;
use jiff::Timestamp;
use std::time::Duration;

/// A request that a worker took from the queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Job {
    /// The claim on the request, which the queue has held until now.
    pub claim: Claim,
    /// What is asked for.
    pub operation: Operation,
    /// How many times the request was started, now included.
    pub attempts: i32,
    /// Whether it has waited for too long, so that it is only taken to be ended.
    pub expired: bool,
    /// The request in JSON.
    pub body: String,
}

/// How far a request for a proposal has come.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Standing {
    /// What was asked for.
    pub operation: Operation,
    /// How far it has come.
    pub progress: Progress,
    /// When it was queued, if it was.
    pub queued: Option<Instant>,
    /// When a worker began with it last, if one did.
    pub started: Option<Instant>,
    /// How it ended, once it did: the status, the body and how many seconds to wait before it is sent again.
    pub end: Option<(u16, String, Option<u32>)>,
}

impl Store {
    /// Takes a request on and puts it into the queue. A worker has it for as long as the lease lasts, and until one takes
    /// it, it is claimed for the longest wait on top of that.
    ///
    /// # Errors
    /// With what speaks against it.
    pub async fn enqueue(
        &self,
        tenant: &str,
        operation: Operation,
        request: &Request,
        lease: Duration,
        (longest_wait, limit): (Duration, i64),
    ) -> Result<(), Declined> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, tenant).await?;
            let body = json::write(request);
            let own = (request.request_id.as_str(), &*digest(&body));
            let claim = take(&store, tenant, operation.name(), own, lease + longest_wait).await?;
            let count = r#"SELECT count(*) FROM api_daily_job WHERE "tenantId" = $1 AND state <> 'DONE'"#;
            if store.query_one(count, &[&tenant]).await?.try_get::<_, i64>(0)? >= limit {
                return Err(Declined::Full(limit));
            }
            let lease = i32::try_from(lease.as_secs()).map_err(|_| Failure::Broken("a lease of years".into()))?;
            // The ID may have been queued before and have ended without an answer.
            let insert = r#"INSERT INTO api_daily_job
                ("tenantId", "requestId", "ownerToken", operation, "requestJson", state, "leaseSeconds")
                VALUES ($1, $2, $3, $4, $5::text::jsonb, 'QUEUED', $6)
                ON CONFLICT ("tenantId", "requestId") DO UPDATE SET "ownerToken" = EXCLUDED."ownerToken",
                    operation = EXCLUDED.operation, "requestJson" = EXCLUDED."requestJson", state = 'QUEUED',
                    "leaseSeconds" = EXCLUDED."leaseSeconds", "queuedAt" = clock_timestamp(),
                    "notBefore" = clock_timestamp(), "startedAt" = NULL, "leaseExpiresAt" = NULL, worker = NULL,
                    attempts = 0, "cancelRequested" = FALSE, "finishedAt" = NULL, "resultStatus" = NULL,
                    "resultJson" = NULL, "retryAfterSeconds" = NULL"#;
            let Claim { tenant, request: id, owner } = &claim;
            store.execute(insert, &[tenant, id, owner, &operation.name(), &body, &lease]).await?;
            Ok(store.commit().await?)
        })
        .await
    }

    /// Takes the next request from the queue for this worker: first any that has waited for longer than this, then that
    /// of the client whose turn it is. A request whose worker is gone comes again.
    ///
    /// # Errors
    /// When the database cannot tell. The queue is then as it was.
    pub async fn next(&self, worker: &str, longest_wait: Duration) -> Result<Option<Job>, Failure> {
        within(async {
            let mut client = self.connect().await?;
            let store = client.transaction().await?;
            let next = "SELECT job_tenant, job_request, job_owner, job_operation, job_attempts, job_expired
                FROM scheduler_next_daily_job($1, make_interval(secs => $2))";
            let job = match store.query_opt(next, &[&worker, &longest_wait.as_secs_f64()]).await? {
                None => None,
                Some(row) => {
                    let claim = Claim { tenant: row.try_get(0)?, request: row.try_get(1)?, owner: row.try_get(2)? };
                    become_tenant(&store, &claim.tenant).await?;
                    let body = r#"SELECT "requestJson"::text FROM api_daily_job
                        WHERE "tenantId" = $1 AND "requestId" = $2"#;
                    let body = store.query_one(body, &[&claim.tenant, &claim.request]).await?.try_get(0)?;
                    let operation = operation(row.try_get(3)?)?;
                    Some(Job { claim, operation, attempts: row.try_get(4)?, expired: row.try_get(5)?, body })
                }
            };
            // Even without a request: some that nobody holds a claim on any more may have been closed.
            store.commit().await?;
            Ok(job)
        })
        .await
    }

    /// Puts a request back into the queue, where it rests for this long. `counted` tells whether this was one of its
    /// tries. `false` when the host has cancelled it, so that it has to be [ended](Store::release) instead.
    ///
    /// # Errors
    /// When the database did not do it. The request then comes again when its lease is over.
    pub async fn requeue(&self, claim: &Claim, rest: Duration, counted: bool) -> Result<bool, Failure> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, &claim.tenant).await?;
            let update = r#"UPDATE api_daily_job SET state = 'QUEUED', worker = NULL, "leaseExpiresAt" = NULL,
                "notBefore" = clock_timestamp() + make_interval(secs => $4),
                attempts = CASE WHEN $5 THEN attempts ELSE greatest(attempts - 1, 0) END
                WHERE "tenantId" = $1 AND "requestId" = $2 AND "ownerToken" = $3 AND state = 'RUNNING'
                AND NOT "cancelRequested""#;
            let Claim { tenant, request, owner } = claim;
            let put = store.execute(update, &[tenant, request, owner, &rest.as_secs_f64(), &counted]).await?;
            store.commit().await?;
            Ok(put == 1)
        })
        .await
    }

    /// Cancels a request of any operation, whoever works on it. One that waits in the queue ends at once, and like this.
    /// `false` when nobody works on such a request and none waits.
    ///
    /// # Errors
    /// When the database did not do it.
    pub async fn cancel(&self, tenant: &str, request: &str, end: &Reply) -> Result<bool, Failure> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, tenant).await?;
            let close = r#"UPDATE api_daily_job SET state = 'DONE', "finishedAt" = clock_timestamp(),
                "resultStatus" = $3, "resultJson" = $4::text::jsonb
                WHERE "tenantId" = $1 AND "requestId" = $2 AND state = 'QUEUED' RETURNING "ownerToken""#;
            let waiting = store.query_opt(close, &[&tenant, &request, &i32::from(end.status), &end.body]).await?;
            let cancelled = if let Some(row) = waiting {
                forget(&store, &Claim { tenant: tenant.into(), request: request.into(), owner: row.try_get(0)? })
                    .await?;
                true
            } else {
                // A Java worker looks at its job, and everybody else at the claim.
                let job = r#"UPDATE api_daily_job SET "cancelRequested" = TRUE
                    WHERE "tenantId" = $1 AND "requestId" = $2 AND state = 'RUNNING'"#;
                store.execute(job, &[&tenant, &request]).await?;
                let claim = r#"UPDATE api_request SET "cancelRequestedAt" = clock_timestamp()
                    WHERE "tenantId" = $1 AND "requestId" = $2 AND state = 'IN_PROGRESS'"#;
                store.execute(claim, &[&tenant, &request]).await? == 1
            };
            store.commit().await?;
            Ok(cancelled)
        })
        .await
    }

    /// Whether the host has cancelled a request that somebody works on.
    ///
    /// # Errors
    /// When the database cannot tell.
    pub async fn cancelled(&self, claim: &Claim, patience: Duration) -> Result<bool, Failure> {
        // Looked up beside the work, so its time is not the request's.
        limited(patience, async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, &claim.tenant).await?;
            let select = r#"SELECT EXISTS (SELECT 1 FROM api_request WHERE "tenantId" = $1 AND "requestId" = $2
                    AND "ownerToken" = $3 AND "cancelRequestedAt" IS NOT NULL)
                OR EXISTS (SELECT 1 FROM api_daily_job WHERE "tenantId" = $1 AND "requestId" = $2
                    AND "ownerToken" = $3 AND "cancelRequested")"#;
            Ok(store.query_one(select, &[&claim.tenant, &claim.request, &claim.owner]).await?.try_get(0)?)
        })
        .await
    }

    /// How far a client's request for a proposal has come, unless there is none with this ID.
    ///
    /// # Errors
    /// When the database cannot tell.
    pub async fn standing(&self, tenant: &str, request: &str) -> Result<Option<Standing>, Failure> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, tenant).await?;
            let select = r#"SELECT operation, state, "queuedAt", "startedAt", "resultStatus", "resultJson"::text,
                "retryAfterSeconds", "ownerToken" FROM api_daily_job WHERE "tenantId" = $1 AND "requestId" = $2"#;
            let job = store.query_opt(select, &[&tenant, &request]).await?;
            let time = |column| {
                let time = job.as_ref().map(|row| row.try_get::<_, Option<Timestamp>>(column)).transpose();
                time.map(|time| time.flatten().map(Instant::from))
            };
            let (queued, started) = (time(2)?, time(3)?);
            if let Some(row) = &job {
                let operation = operation(row.try_get(0)?)?;
                let waits = Standing { operation, progress: Progress::Queued, queued, started: None, end: None };
                match row.try_get(1)? {
                    "QUEUED" => return Ok(Some(waits)),
                    "RUNNING" => return Ok(Some(Standing { progress: Progress::Running, started, ..waits })),
                    _ => {}
                }
            }
            let select = r#"SELECT operation, "responseStatus", "responseJson"::text, "ownerToken" FROM api_request
                WHERE "tenantId" = $1 AND "requestId" = $2"#;
            if let Some(row) = store.query_opt(select, &[&tenant, &request]).await? {
                let Some(operation) = Operation::named(row.try_get(0)?) else { return Ok(None) };
                let end = match (row.try_get(1)?, row.try_get(2)?) {
                    (Some(status), Some(body)) => Some((http_status(status)?, body, None)),
                    _ => None,
                };
                let progress = if end.is_some() { Progress::Completed } else { Progress::Running };
                // The job can be an earlier try of a request that was then sent again without the queue.
                let owner: &str = row.try_get(3)?;
                let own = job.as_ref().map(|job| job.try_get::<_, &str>(7)).transpose()? == Some(owner);
                let times = |time: Option<Instant>| time.filter(|_| own);
                let (queued, started) = (times(queued), times(started));
                return Ok(Some(Standing { operation, progress, queued, started, end }));
            }
            let Some(row) = &job else { return Ok(None) };
            let (Some(status), Some(body)) = (row.try_get(4)?, row.try_get(5)?) else { return Ok(None) };
            let wait: Option<i32> = row.try_get(6)?;
            let end = Some((http_status(status)?, body, wait.and_then(|seconds| seconds.try_into().ok())));
            let operation = operation(row.try_get(0)?)?;
            Ok(Some(Standing { operation, progress: Progress::Completed, queued, started, end }))
        })
        .await
    }
}

fn operation(name: &str) -> Result<Operation, Failure> {
    Operation::named(name).ok_or_else(|| Failure::Broken(format!("a queued {name}")))
}
