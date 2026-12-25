//! The thin store: whose token it is, which requests were answered and how, and the roads that were fetched before.
//!
//! The Java scheduler works on the same tables at the same time and owns their migrations. What belongs to a client is
//! read and written as the role `scheduler_tenant` with the client's ID set, so that the database itself keeps clients
//! apart even where a query forgets to.

use crate::answer::{Problem, Proposal};
use crate::draft::{Point, Road};
use crate::json;
use crate::request::{Operation, Request, digest};
use deadpool_postgres::{Manager, ManagerConfig, Object, Pool, PoolError, RecyclingMethod, Runtime, Transaction};
use futures_util::FutureExt;
use std::collections::HashMap;
use std::error::Error;
use std::fmt;
use std::io;
use std::time::Duration;
use tokio_postgres::{Config, NoTls};
use uuid::Uuid;

/// A drive from one point to another.
pub type Drive = (Point, Point);

/// The migrations that the store was written for, each with the checksum that Flyway gives its file.
pub const MIGRATIONS: [(&str, i32); 3] = [("1", 772_011_765), ("2", -862_169_648), ("3", 1_221_779_290)];

/// How long one call to the store may take. The database itself gives up on a statement a second earlier.
const PATIENCE: Duration = Duration::from_secs(6);
/// How long a call waits for a connection that others are using.
const WAIT: Duration = Duration::from_secs(1);
/// How long the database may take to accept a connection.
const CONNECT: Duration = Duration::from_secs(2);

/// Why the store did not do what it was asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// The database did not answer, or not now. The same call can succeed a moment later.
    Lost(String),
    /// The call or what it found is wrong, which is a fault of the scheduler.
    Broken(String),
}

impl fmt::Display for Failure {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        let (Self::Lost(what) | Self::Broken(what)) = self;
        formatter.write_str(what)
    }
}

impl From<tokio_postgres::Error> for Failure {
    fn from(error: tokio_postgres::Error) -> Self {
        // Connections, transactions that got in each other's way, resources, locks, shutdowns and disks.
        let passing = ["08", "40", "53", "55", "57", "58"];
        let lost = match error.code() {
            Some(code) => passing.iter().any(|class| code.code().starts_with(class)),
            None => error.is_closed() || error.source().is_some_and(|source| source.is::<io::Error>()),
        };
        let what = error.as_db_error().map_or_else(|| error.to_string(), ToString::to_string);
        if lost { Self::Lost(what) } else { Self::Broken(what) }
    }
}

impl From<PoolError> for Failure {
    fn from(error: PoolError) -> Self {
        Self::Lost(format!("no connection: {error}"))
    }
}

/// A request that this scheduler has to answer. Nobody else works on it until the claim's time is over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Claim {
    tenant: String,
    request: String,
    owner: String,
}

/// What the store knows of a request's ID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Known {
    /// Nothing, so the request is the caller's.
    New(Claim),
    /// The request was answered, with this status and body.
    Answered(u16, String),
    /// It was the ID of another request.
    Taken,
    /// Somebody is working on the request.
    Running,
}

/// The connections to the database.
#[derive(Debug, Clone)]
pub struct Store(Pool);

impl Store {
    /// A store with at most this many connections to this database. The first call opens the first of them.
    ///
    /// # Panics
    /// Never: the pool has the clock that its limits need.
    #[must_use]
    pub fn new(mut database: Config, connections: usize) -> Self {
        database.application_name("scheduler").connect_timeout(CONNECT);
        // Times without a zone are meant in UTC.
        database.options("-c TimeZone=UTC -c statement_timeout=5000");
        // A connection whose other end is gone fails after this long instead of after a quarter of an hour.
        database.keepalives_idle(Duration::from_secs(30)).tcp_user_timeout(Duration::from_secs(10));
        let checks = ManagerConfig { recycling_method: RecyclingMethod::Fast };
        let pool = Pool::builder(Manager::from_config(database, NoTls, checks))
            .max_size(connections)
            .wait_timeout(Some(WAIT))
            .create_timeout(Some(CONNECT))
            .runtime(Runtime::Tokio1);
        Self(pool.build().expect("a pool with a clock"))
    }

    /// Checks that the database answers.
    ///
    /// # Errors
    /// When it does not.
    pub async fn ready(&self) -> Result<(), Failure> {
        within(async { Ok(self.0.get().await?.simple_query("SELECT 1").await.map(drop)?) }).await
    }

    /// The first migration that the store was written for and the database does not have, or has in another form.
    ///
    /// # Errors
    /// When the database cannot tell.
    pub async fn missing(&self) -> Result<Option<&'static str>, Failure> {
        within(async {
            let query = "SELECT version, checksum FROM flyway_schema_history WHERE success AND version IS NOT NULL";
            let rows = self.0.get().await?.query(query, &[]).await?;
            let applied: Vec<(String, Option<i32>)> =
                rows.iter().map(|row| Ok((row.try_get(0)?, row.try_get(1)?))).collect::<Result<_, Failure>>()?;
            let there = |version: &str, checksum| applied.iter().any(|row| row.0 == version && row.1 == Some(checksum));
            Ok(MIGRATIONS.iter().find(|(version, checksum)| !there(version, *checksum)).map(|(version, _)| *version))
        })
        .await
    }

    /// The client whose token this is, unless it is nobody's or was taken back.
    ///
    /// # Errors
    /// When the database cannot tell.
    pub async fn tenant(&self, token: &str) -> Result<Option<String>, Failure> {
        within(async {
            let query = r#"SELECT t.id FROM tenant_api_token k JOIN tenant t ON t.id = k."tenantId"
                WHERE k."tokenSha256" = $1 AND k."revokedAt" IS NULL AND t."disabledAt" IS NULL"#;
            let found = self.0.get().await?.query_opt(query, &[&digest(token)]).await?;
            Ok(found.map(|row| row.try_get(0)).transpose()?)
        })
        .await
    }

    /// Takes a request on for as long as the lease lasts, unless it was answered already or somebody works on it.
    ///
    /// # Errors
    /// When the database cannot tell.
    pub async fn claim(
        &self,
        tenant: &str,
        request: &str,
        operation: Operation,
        digest: &str,
        lease: Duration,
    ) -> Result<Known, Failure> {
        within(async {
            let mut client = self.0.get().await?;
            let store = as_tenant(&mut client, tenant).await?;
            let owner = Uuid::new_v4().to_string();
            let lease = format!("{} seconds", lease.as_secs());
            let claim = || Claim { tenant: tenant.into(), request: request.into(), owner: owner.clone() };
            let insert = r#"INSERT INTO api_request
                ("tenantId", "requestId", operation, "requestSha256", state, "ownerToken", "leaseExpiresAt")
                VALUES ($1, $2, $3, $4, 'IN_PROGRESS', $5, clock_timestamp() + $6::text::interval) ON CONFLICT DO NOTHING"#;
            let added =
                store.execute(insert, &[&tenant, &request, &operation.name(), &digest, &owner, &lease]).await?;
            if added == 1 {
                store.commit().await?;
                return Ok(Known::New(claim()));
            }
            let select = r#"SELECT operation, "requestSha256", "responseStatus", "responseJson"::text,
                "leaseExpiresAt" < clock_timestamp()
                FROM api_request WHERE "tenantId" = $1 AND "requestId" = $2 FOR UPDATE"#;
            let row = store.query_one(select, &[&tenant, &request]).await?;
            if row.try_get::<_, &str>(0)? != operation.name() || row.try_get::<_, &str>(1)? != digest {
                return Ok(Known::Taken);
            }
            if let (Some(status), Some(body)) = (row.try_get::<_, Option<i32>>(2)?, row.try_get(3)?) {
                let status = u16::try_from(status).map_err(|_| Failure::Broken(format!("a stored status of {status}")))?;
                return Ok(Known::Answered(status, body));
            }
            if !row.try_get::<_, bool>(4)? {
                return Ok(Known::Running);
            }
            // Whoever had the request is gone.
            let update = r#"UPDATE api_request SET "ownerToken" = $3, "cancelRequestedAt" = NULL,
                "leaseExpiresAt" = clock_timestamp() + $4::text::interval WHERE "tenantId" = $1 AND "requestId" = $2"#;
            store.execute(update, &[&tenant, &request, &owner, &lease]).await?;
            store.commit().await?;
            Ok(Known::New(claim()))
        })
        .await
    }

    /// Gives a request back without an answer, so that it runs again when it is sent again.
    ///
    /// # Errors
    /// When the database cannot be reached. The claim then ends with its lease.
    pub async fn release(&self, claim: &Claim) -> Result<(), Failure> {
        within(async {
            let mut client = self.0.get().await?;
            let store = as_tenant(&mut client, &claim.tenant).await?;
            let delete = r#"DELETE FROM api_request
                WHERE "tenantId" = $1 AND "requestId" = $2 AND "ownerToken" = $3 AND state = 'IN_PROGRESS'"#;
            store.execute(delete, &[&claim.tenant, &claim.request, &claim.owner]).await?;
            Ok(store.commit().await?)
        })
        .await
    }

    /// Answers a request with a problem that it would meet every time.
    ///
    /// # Errors
    /// When the answer was not kept.
    pub async fn refuse(&self, claim: &Claim, problem: &Problem) -> Result<(), Failure> {
        within(async {
            let mut client = self.0.get().await?;
            let store = as_tenant(&mut client, &claim.tenant).await?;
            complete(&store, claim, problem.error.status(), &json::write(problem)).await?;
            Ok(store.commit().await?)
        })
        .await
    }

    /// Answers a request with a proposal, which was worked out with the roads of this map.
    ///
    /// # Errors
    /// When the answer was not kept.
    pub async fn propose(
        &self,
        claim: &Claim,
        request: &Request,
        map: &str,
        proposal: &Proposal,
    ) -> Result<(), Failure> {
        within(async {
            let mut client = self.0.get().await?;
            let store = as_tenant(&mut client, &claim.tenant).await?;
            let (tenant, id, body) = (&claim.tenant, &proposal.proposal_id, json::write(proposal));
            let (snapshot, date) = (&request.snapshot, request.date().to_string());
            let insert = r#"INSERT INTO api_daily_proposal ("tenantId", id, "requestId", "metroId", "timeZone",
                "serviceDate", "inputRevision", "routingIdentity", status, "proposalJson")
                VALUES ($1, $2, $3, $4, $5, $6::text::date, $7, $8, 'PROPOSED', $9::text::jsonb)"#;
            let (metro, zone, revision) = (&snapshot.metro_id, snapshot.time_zone.name(), &proposal.input_revision);
            store
                .execute(insert, &[tenant, id, &request.request_id, metro, &zone, &date, revision, &map, &body])
                .await?;
            // A commit compares these with what the host has then.
            let days = snapshot.technician_days.iter();
            let (technicians, modified): (Vec<&str>, Vec<String>) =
                days.map(|day| (day.technician_id.as_str(), day.last_modified.to_string())).unzip();
            let insert = r#"INSERT INTO api_proposal_technician_day
                ("tenantId", "proposalId", "technicianId", "serviceDate", "lastModified")
                SELECT $1, $2, technician, $3::text::date, modified
                FROM unnest($4::text[], $5::text[]) AS day (technician, modified)"#;
            store.execute(insert, &[tenant, id, &date, &technicians, &modified]).await?;
            complete(&store, claim, 201, &body).await?;
            Ok(store.commit().await?)
        })
        .await
    }

    /// The roads of this map that were fetched for these drives within the last 30 days. `None` is a drive without a
    /// road; one that is not in the answer has to be fetched.
    ///
    /// # Errors
    /// When the database cannot tell.
    pub async fn roads(&self, map: &str, drives: &[Drive]) -> Result<HashMap<Drive, Option<Road>>, Failure> {
        within(async {
            let (from, to) = ends(drives.iter());
            let select = r#"SELECT (at - 1)::integer, seconds, meters, routable
                FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS drive (origin, destination, at)
                JOIN road_route_cache ON "originKey" = origin AND "destinationKey" = destination
                WHERE "mapVersion" = $1 AND profile = 'car' AND "fetchedAt" > CURRENT_TIMESTAMP - INTERVAL '30 days'"#;
            let mut roads = HashMap::with_capacity(drives.len());
            for row in self.0.get().await?.query(select, &[&map, &from, &to]).await? {
                let at = usize::try_from(row.try_get::<_, i32>(0)?).ok().and_then(|at| drives.get(at));
                let drive = *at.ok_or_else(|| Failure::Broken("a road that was not asked for".into()))?;
                let (seconds, meters): (Option<i32>, Option<i32>) = (row.try_get(1)?, row.try_get(2)?);
                // A row that says there is a road and not how long it is counts as none.
                match (row.try_get(3)?, Road::new(seconds, meters)) {
                    (true, None) => {}
                    (true, road) => drop(roads.insert(drive, road)),
                    (false, _) => drop(roads.insert(drive, None)),
                }
            }
            Ok(roads)
        })
        .await
    }

    /// Keeps roads that were fetched. Whoever fetches some of the same at the same time has to give them in the same
    /// order, or the two could wait for each other.
    ///
    /// # Errors
    /// When they were not kept.
    pub async fn keep_roads(&self, map: &str, roads: &[(Drive, Option<Road>)]) -> Result<(), Failure> {
        within(async {
            let (from, to) = ends(roads.iter().map(|(drive, _)| drive));
            let seconds: Vec<Option<i64>> = roads.iter().map(|(_, road)| road.map(|road| road.seconds)).collect();
            let meters: Vec<Option<i64>> = roads.iter().map(|(_, road)| road.map(|road| road.meters)).collect();
            let insert = r#"INSERT INTO road_route_cache
                (id, "originKey", "destinationKey", profile, "mapVersion", seconds, meters, routable)
                SELECT gen_random_uuid()::text, origin, destination, 'car', $1, seconds, meters, seconds IS NOT NULL
                FROM unnest($2::text[], $3::text[], $4::bigint[], $5::bigint[])
                    AS road (origin, destination, seconds, meters)
                ON CONFLICT ("originKey", "destinationKey", profile, "mapVersion") DO UPDATE SET
                    seconds = EXCLUDED.seconds, meters = EXCLUDED.meters, routable = EXCLUDED.routable,
                    "fetchedAt" = CURRENT_TIMESTAMP"#;
            self.0.get().await?.execute(insert, &[&map, &from, &to, &seconds, &meters]).await?;
            Ok(())
        })
        .await
    }
}

async fn within<T>(call: impl Future<Output = Result<T, Failure>> + Send) -> Result<T, Failure> {
    let late = || Err(Failure::Lost(format!("no answer within {} s", PATIENCE.as_secs())));
    tokio::time::timeout(PATIENCE, call.boxed()).await.unwrap_or_else(|_| late())
}

/// Begins a transaction that sees the rows of one client and no others.
async fn as_tenant<'a>(client: &'a mut Object, tenant: &str) -> Result<Transaction<'a>, Failure> {
    let transaction = client.transaction().await?;
    let become_tenant = "SELECT set_config('app.tenant_id', $1, true), set_config('role', 'scheduler_tenant', true)";
    transaction.execute(become_tenant, &[&tenant]).await?;
    Ok(transaction)
}

async fn complete(store: &Transaction<'_>, claim: &Claim, status: u16, body: &str) -> Result<(), Failure> {
    let update = r#"UPDATE api_request SET state = 'COMPLETED', "responseStatus" = $4, "responseJson" = $5::text::jsonb,
        "completedAt" = clock_timestamp()
        WHERE "tenantId" = $1 AND "requestId" = $2 AND "ownerToken" = $3 AND state = 'IN_PROGRESS'"#;
    let Claim { tenant, request, owner } = claim;
    match store.execute(update, &[tenant, request, owner, &i32::from(status), &body]).await? {
        1 => Ok(()),
        _ => Err(Failure::Broken("the claim ended before the answer was kept".into())),
    }
}

fn ends<'a>(drives: impl Iterator<Item = &'a Drive>) -> (Vec<String>, Vec<String>) {
    drives.map(|(from, to)| (from.to_string(), to.to_string())).unzip()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    /// Flyway's checksum of a file: the CRC-32 of its lines without what ends them.
    fn checksum(text: &str) -> i32 {
        let bytes = text.lines().flat_map(str::bytes);
        let sum = bytes.fold(u32::MAX, |sum, byte| {
            (0..8).fold(sum ^ u32::from(byte), |sum, _| if sum & 1 == 1 { (sum >> 1) ^ 0xEDB8_8320 } else { sum >> 1 })
        });
        (!sum).cast_signed()
    }

    #[test]
    fn knows_every_migration_of_the_schema() {
        let folder =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../scheduler-service/src/main/resources/db/migration");
        let files = fs::read_dir(folder).expect("the migrations").map(|file| file.expect("a file").path());
        let mut found: Vec<(String, i32)> = files
            .map(|path| {
                let name = path.file_name().expect("a name").to_string_lossy().into_owned();
                let version = name.strip_prefix('V').and_then(|name| name.split_once("__")).expect("V<version>__").0;
                (version.to_owned(), checksum(&fs::read_to_string(&path).expect("a migration")))
            })
            .collect();
        found.sort_unstable();
        assert_eq!(found, MIGRATIONS.map(|(version, checksum)| (version.to_owned(), checksum)));
    }
}
