//! Proposals that are committed.

use super::{Declined, Failure, PATIENCE, Store, as_tenant, complete, take, within};
use crate::answer::{Document, Problem, Proposal};
use crate::commit::{CommitReceipt, CommitRequest};
use crate::facts::TechnicianDayVersion;
use crate::json::{self, Invalid};
use crate::request::digest;
use crate::time::{Date, Instant, Zone};
use deadpool_postgres::Transaction;
use std::fmt::Display;

/// A stored proposal that somebody wants to commit.
#[derive(Debug, Clone, PartialEq)]
pub struct Stored {
    /// `PROPOSED` until it is committed.
    pub status: String,
    /// The ID of its receipt, once it has one.
    pub receipt: Option<String>,
    /// The date that it plans.
    pub date: Date,
    /// The metro's time zone.
    pub zone: Zone,
    /// Every technician-day that it covers, in the version it was worked out from.
    pub technician_days: Vec<TechnicianDayVersion>,
    /// The proposal itself.
    pub proposal: Proposal,
}

impl Store {
    /// Commits a client's proposal with the receipt that `judge` gives for what is stored of it, or with nothing when there
    /// is a problem. Either is the answer to the request from then on. Until then, nobody else can commit the proposal.
    ///
    /// # Errors
    /// With what speaks against working on the request.
    pub async fn commit(
        &self,
        tenant: &str,
        proposal: &str,
        request: &CommitRequest,
        judge: impl FnOnce(Option<Stored>) -> Result<CommitReceipt, Problem> + Send,
    ) -> Result<Result<CommitReceipt, Problem>, Declined> {
        within(async {
            let mut client = self.0.get().await?;
            let store = as_tenant(&mut client, tenant).await?;
            let own = (request.request_id.as_str(), &*digest(&format!("{proposal}\n{}", json::write(request))));
            // Whoever sends the same request now waits for the end of the transaction, which is the end of the claim.
            let claim = take(&store, tenant, "DAILY_COMMIT", own, PATIENCE).await?;
            let outcome = judge(locked(&store, tenant, proposal).await?);
            let (status, body) = match &outcome {
                Err(problem) => (problem.error.status(), json::write(problem)),
                Ok(receipt) => {
                    let body = json::write(receipt);
                    let insert = r#"INSERT INTO api_commit_receipt
                        ("tenantId", id, "proposalId", "requestId", "receiptJson")
                        VALUES ($1, $2, $3, $4, $5::text::jsonb)"#;
                    let id = &receipt.receipt_id;
                    store.execute(insert, &[&tenant, id, &proposal, &request.request_id, &body]).await?;
                    let update = r#"UPDATE api_daily_proposal SET status = 'COMMITTED', "committedAt" = clock_timestamp()
                        WHERE "tenantId" = $1 AND id = $2"#;
                    store.execute(update, &[&tenant, &proposal]).await?;
                    (CommitReceipt::STATUS, body)
                }
            };
            if complete(store, &claim, status, &body).await? { Ok(outcome) } else { Err(Declined::Running) }
        })
        .await
    }
}

/// What is stored of a client's proposal, which nobody else can change until the transaction ends.
async fn locked(store: &Transaction<'_>, tenant: &str, id: &str) -> Result<Option<Stored>, Failure> {
    let select = r#"SELECT status, "serviceDate"::text, "timeZone", "proposalJson"::text FROM api_daily_proposal
        WHERE "tenantId" = $1 AND id = $2 FOR UPDATE"#;
    let Some(row) = store.query_opt(select, &[&tenant, &id]).await? else { return Ok(None) };
    // Asked for once the row is locked, or a receipt could be missed that was written while this waited for the lock.
    let select = r#"SELECT id FROM api_commit_receipt WHERE "tenantId" = $1 AND "proposalId" = $2"#;
    let receipt = store.query_opt(select, &[&tenant, &id]).await?.map(|row| row.try_get(0)).transpose()?;
    let select = r#"SELECT "technicianId", "serviceDate"::text, "lastModified" FROM api_proposal_technician_day
        WHERE "tenantId" = $1 AND "proposalId" = $2"#;
    let days = store.query(select, &[&tenant, &id]).await?;
    let days = days.iter().map(|day| {
        Ok(TechnicianDayVersion {
            technician_id: day.try_get(0)?,
            service_date: meant(day.try_get(1)?, Date::parse)?,
            last_modified: meant(day.try_get(2)?, Instant::parse)?,
        })
    });
    let proposal = json::read(row.try_get(3)?, Proposal::read).map_err(|Invalid(what)| unreadable(what))?;
    Ok(Some(Stored {
        status: row.try_get(0)?,
        receipt,
        date: meant(row.try_get(1)?, Date::parse)?,
        zone: meant(row.try_get(2)?, Zone::find)?,
        technician_days: days.collect::<Result<_, Failure>>()?,
        proposal,
    }))
}

fn meant<T>(text: &str, parse: impl FnOnce(&str) -> Option<T>) -> Result<T, Failure> {
    parse(text).ok_or_else(|| unreadable(text))
}

fn unreadable(what: impl Display) -> Failure {
    Failure::Broken(format!("a stored proposal cannot be read: {what}"))
}
