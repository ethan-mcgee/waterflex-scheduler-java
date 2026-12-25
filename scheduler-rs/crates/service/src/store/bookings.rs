//! Bookings: what is kept of each date, the offers with the slots that are held for them, and the receipts.
//!
//! Whoever changes a date locks its row, and several rows in [one order](DayKey::order), so that no two calls wait for
//! each other. A slot's offer is only changed by who has its date. The Java scheduler goes by the same rules.

use super::{Claim, Declined, Failure, PATIENCE, Store, Transaction, as_tenant, complete, take, within};
use crate::answer::{Document, Problem, Reply};
use crate::booking::offers::{Horizon, OfferSet};
use crate::booking::reconcile::Ending;
use crate::booking::state::DayState;
use crate::commit::CommitReceipt;
use crate::json::{self, Invalid, named};
use crate::time::{Date, Instant};
use jiff::Timestamp;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Display;
use std::slice;

/// A date in a metro.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct DayKey {
    /// The metro.
    pub metro: String,
    /// The date.
    pub date: Date,
}

impl DayKey {
    /// Dates are locked in the order of these texts.
    fn order(&self) -> String {
        format!("{}:{}{}", length(&self.metro), self.metro, self.date)
    }
}

/// What is stored of the bookings on a date.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct StoredDay {
    /// How many times it was written. A state that was read is only replaced while this is still the same.
    pub version: i32,
    /// The state, unless it was never written.
    pub state: Option<DayState>,
}

/// What is stored that a search for a job has to know.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Booked {
    /// The dates that it asks for, and all others with a slot that is held for the job. Those are missing that have no row.
    pub days: HashMap<DayKey, StoredDay>,
    /// The slots that are held for the job, by their dates.
    pub held: HashMap<DayKey, HashSet<String>>,
}

/// A new state of a date.
#[derive(Debug, Clone, PartialEq)]
pub struct DayWrite {
    /// The version that was read.
    pub version: i32,
    /// The new state.
    pub state: DayState,
    /// The slots that are not held any more, by their IDs.
    pub ended: BTreeMap<String, Ending>,
    /// Whether the rest is worth nothing without it. Otherwise it only takes over what the host has changed, which the next
    /// search does as well, so it is left out when somebody else has written the date since.
    pub placed: bool,
}

/// What a search leads to.
#[derive(Debug, Clone, PartialEq)]
pub struct Publication {
    /// The metro.
    pub metro: String,
    /// The job.
    pub job: String,
    /// The slots that were held for it when the search began. All of them end with this.
    pub held: HashSet<String>,
    /// The dates that change.
    pub days: Vec<(DayKey, DayWrite)>,
    /// The answer.
    pub set: OfferSet,
}

/// What became of something that was to be kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kept {
    /// All of it is kept.
    All,
    /// Nothing, because another booking has changed one of the dates since they were read.
    Moved,
    /// Nothing, because the host has cancelled the request.
    Cancelled,
}

impl From<bool> for Kept {
    fn from(completed: bool) -> Self {
        if completed { Self::All } else { Self::Cancelled }
    }
}

named! {
    /// How an offer stands.
    pub enum OfferStatus {
        /// Its slot is held.
        Held = "HELD",
        /// The customer chose it, and its slot is still held.
        Selected = "SELECTED",
        /// The host gave it back.
        Released = "RELEASED",
        /// The job has a newer search.
        Superseded = "SUPERSEDED",
        /// The host changed something that its slot depended on.
        Lost = "LOST",
        /// The job is an appointment.
        Confirmed = "CONFIRMED",
    }
}

named! {
    /// How the offers of a search stand together.
    pub enum SetStatus {
        /// The customer can choose.
        Active = "ACTIVE",
        /// The customer chose one.
        Selected = "SELECTED",
        /// The host gave them back.
        Released = "RELEASED",
        /// The job has a newer search.
        Superseded = "SUPERSEDED",
        /// The job is an appointment.
        Confirmed = "CONFIRMED",
    }
}

/// An offer that was made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Made {
    /// Its ID.
    pub id: String,
    /// The ID of its slot.
    pub hold: String,
    /// Its date.
    pub day: DayKey,
    /// How it stands.
    pub status: OfferStatus,
    /// Whether its slot is still on a route. It is not once a search has found that its time is over.
    pub placed: bool,
}

/// The offers of a search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MadeSet {
    /// Their ID together.
    pub id: String,
    /// How they stand.
    pub status: SetStatus,
    /// The first moment when their slots are no longer held.
    pub expires_at: Instant,
    /// The offers.
    pub offers: Vec<Made>,
}

/// What a host does with the offers of a search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    /// The offer that is kept. The slots of the others are given back.
    pub offer: Option<String>,
    /// The answer.
    pub reply: Reply,
}

/// A slot that is to become an appointment.
#[derive(Debug, Clone, PartialEq)]
pub struct Held {
    /// Its ID.
    pub slot: String,
    /// The ID of its offer.
    pub offer: String,
    /// How that stands.
    pub status: OfferStatus,
    /// The ID of the offers that it was made with.
    pub set: String,
    /// How those stand.
    pub set_status: SetStatus,
    /// The first moment when it is no longer held.
    pub expires_at: Instant,
    /// The job.
    pub job: String,
    /// The date.
    pub day: DayKey,
    /// What is stored of that date.
    pub stored: StoredDay,
    /// The receipt, once the slot is an appointment.
    pub receipt: Option<CommitReceipt>,
}

/// An offer that becomes an appointment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Confirmed {
    /// Its ID.
    pub offer: String,
    /// The ID of the offers that it was made with.
    pub set: String,
    /// The ID of the receipt, which is the answer.
    pub receipt: String,
}

/// How a request to confirm a slot ends.
#[derive(Debug, Clone, PartialEq)]
pub struct Settlement {
    /// The new state of the date, if it changes.
    pub day: Option<(DayKey, DayWrite)>,
    /// The offer, if it is confirmed.
    pub confirmed: Option<Confirmed>,
    /// The answer.
    pub reply: Reply,
}

impl Store {
    /// What is stored of these dates in a metro, and of all dates with a slot that is held for this job.
    ///
    /// # Errors
    /// When the database cannot tell.
    pub async fn booked(&self, tenant: &str, metro: &str, horizon: Horizon, job: &str) -> Result<Booked, Failure> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, tenant).await?;
            // In this order: a slot that comes in between is not among those that the publication knows of.
            let held = held_for(&store, tenant, job).await?;
            let own = |date| DayKey { metro: metro.into(), date };
            let keys: HashSet<DayKey> = horizon.dates().map(own).chain(held.keys().cloned()).collect();
            Ok(Booked { days: days(&store, tenant, keys, "").await?, held })
        })
        .await
    }

    /// Stores what a search leads to, which is the answer to the request from then on.
    ///
    /// # Errors
    /// When the database did not do it.
    pub async fn publish(&self, claim: &Claim, publication: &Publication) -> Result<Kept, Failure> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, &claim.tenant).await?;
            let (tenant, Publication { metro, job, held, days, set }) = (&claim.tenant, publication);
            // Searches for one job are published one after the other, even when they have no date in common.
            let lock = "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))";
            store.execute(lock, &[&format!("booking-job:{}:{tenant}:{job}", length(tenant))]).await?;
            let now = held_for(&store, tenant, job).await?;
            if now.values().flatten().any(|hold| !held.contains(hold)) || !write(&store, tenant, days).await? {
                return Ok(Kept::Moved);
            }
            let supersede = r#"UPDATE api_booking_offer_set SET status = 'SUPERSEDED'
                WHERE "tenantId" = $1 AND "jobId" = $2 AND status IN ('ACTIVE', 'SELECTED')"#;
            store.execute(supersede, &[tenant, job]).await?;

            let (id, body, expires) = (&set.offer_set_id, json::write(set), set.expires_at.to_string());
            let insert = r#"INSERT INTO api_booking_offer_set
                ("tenantId", id, "requestId", "jobId", "metroId", "expiresAt", status, "offerSetJson")
                VALUES ($1, $2, $3, $4, $5, $6::text::timestamptz, 'ACTIVE', $7::text::jsonb)"#;
            store.execute(insert, &[tenant, id, &claim.request, job, metro, &expires, &body]).await?;
            let slots = days.iter().flat_map(|(key, day)| day.state.holds.iter().map(move |slot| (key.date, slot)));
            let own: Vec<[String; 6]> = slots
                .filter(|(_, (_, hold))| hold.offer_set_id == *id)
                .map(|(date, (slot, hold))| {
                    let (start, end) = (hold.window_start.to_string(), hold.window_end.to_string());
                    [hold.offer_id.clone(), slot.clone(), date.to_string(), hold.technician_id.clone(), start, end]
                })
                .collect();
            let [offers, holds, dates, technicians, starts, ends] =
                [0, 1, 2, 3, 4, 5].map(|column| own.iter().map(|row| row[column].as_str()).collect::<Vec<_>>());
            let insert = r#"INSERT INTO api_booking_offer
                ("tenantId", id, "offerSetId", "holdId", "serviceDate", "technicianId", "windowStart", "windowEnd", status)
                SELECT $1, offer, $2, hold, service_date::date, technician, starts::timestamptz, ends::timestamptz, 'HELD'
                FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[])
                    AS made (offer, hold, service_date, technician, starts, ends)"#;
            store.execute(insert, &[tenant, id, &offers, &holds, &dates, &technicians, &starts, &ends]).await?;
            Ok(complete(store, claim, OfferSet::STATUS, &body).await?.into())
        })
        .await
    }

    /// Does with the offers of a search what `judge` says, who gets to see those that this one was made with. `None` is
    /// an offer that the client does not have. What it says is the answer to the request from then on, and a problem is
    /// one as well. Until then, nobody else can change the offers.
    ///
    /// # Errors
    /// With what speaks against working on the request.
    pub async fn choose(
        &self,
        tenant: &str,
        operation: &str,
        own: (&str, &str),
        offer: &str,
        judge: impl FnOnce(Option<&MadeSet>) -> Result<Choice, Problem> + Send,
    ) -> Result<Reply, Declined> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, tenant).await?;
            // Whoever sends the same request now waits for the end of the transaction, which is the end of the claim.
            let claim = take(&store, tenant, operation, own, PATIENCE).await?;
            let made = made_with(&store, tenant, offer).await?;
            let reply = match (judge(made.as_ref().map(|(set, _)| set)), made) {
                (Ok(Choice { offer, reply }), Some((set, days))) => {
                    keep_only(&store, tenant, &set, days, offer.as_deref()).await?;
                    reply
                }
                (Ok(Choice { reply, .. }), None) => reply,
                (Err(problem), _) => problem.into(),
            };
            let kept = complete(store, &claim, reply.status, &reply.body).await?;
            if kept { Ok(reply) } else { Err(Declined::Running) }
        })
        .await
    }

    /// What is stored of a client's slot, if there is one with this ID.
    ///
    /// # Errors
    /// When the database cannot tell.
    pub async fn held(&self, tenant: &str, slot: &str) -> Result<Option<Held>, Failure> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, tenant).await?;
            let select = r#"SELECT o.id, o.status, s.id, s.status, s."expiresAt", s."jobId", s."metroId",
                    o."serviceDate"::text, d.version, d."stateJson"::text, r."receiptJson"::text
                FROM api_booking_offer o
                JOIN api_booking_offer_set s ON s."tenantId" = o."tenantId" AND s.id = o."offerSetId"
                LEFT JOIN api_booking_day d ON d."tenantId" = o."tenantId" AND d."metroId" = s."metroId"
                    AND d."serviceDate" = o."serviceDate"
                LEFT JOIN api_booking_receipt r ON r."tenantId" = o."tenantId" AND r."offerId" = o.id
                WHERE o."tenantId" = $1 AND o."holdId" = $2"#;
            let Some(row) = store.query_opt(select, &[&tenant, &slot]).await? else { return Ok(None) };
            Ok(Some(Held {
                slot: slot.into(),
                offer: row.try_get(0)?,
                status: meant(row.try_get(1)?, OfferStatus::named)?,
                set: row.try_get(2)?,
                set_status: meant(row.try_get(3)?, SetStatus::named)?,
                expires_at: row.try_get::<_, Timestamp>(4)?.into(),
                job: row.try_get(5)?,
                day: DayKey { metro: row.try_get(6)?, date: meant(row.try_get(7)?, Date::parse)? },
                stored: StoredDay {
                    version: row.try_get::<_, Option<i32>>(8)?.unwrap_or_default(),
                    state: state(row.try_get(9)?)?,
                },
                receipt: row.try_get::<_, Option<&str>>(10)?.map(receipt).transpose()?,
            }))
        })
        .await
    }

    /// Stores how a request to confirm a slot ends, which is its answer from then on.
    ///
    /// # Errors
    /// When the database did not do it.
    pub async fn confirm(&self, claim: &Claim, settlement: &Settlement) -> Result<Kept, Failure> {
        within(async {
            let mut client = self.connect().await?;
            let store = as_tenant(&mut client, &claim.tenant).await?;
            let (tenant, Settlement { day, confirmed, reply }) = (&claim.tenant, settlement);
            if let Some(day) = day
                && !write(&store, tenant, slice::from_ref(day)).await?
            {
                return Ok(Kept::Moved);
            }
            if let Some(Confirmed { offer, set, receipt }) = confirmed {
                for (table, id) in [("api_booking_offer_set", set), ("api_booking_offer", offer)] {
                    let confirm = format!(
                        r#"UPDATE {table} SET status = 'CONFIRMED'
                        WHERE "tenantId" = $1 AND id = $2 AND status = 'SELECTED'"#
                    );
                    if store.execute(&confirm, &[tenant, id]).await? == 0 {
                        return Ok(Kept::Moved);
                    }
                }
                let insert = r#"INSERT INTO api_booking_receipt ("tenantId", id, "offerId", "requestId", "receiptJson")
                    VALUES ($1, $2, $3, $4, $5::text::jsonb)"#;
                store.execute(insert, &[tenant, receipt, offer, &claim.request, &reply.body]).await?;
            }
            Ok(complete(store, claim, reply.status, &reply.body).await?.into())
        })
        .await
    }
}

/// The slots that are held for a job, by their dates.
async fn held_for(
    store: &Transaction<'_>,
    tenant: &str,
    job: &str,
) -> Result<HashMap<DayKey, HashSet<String>>, Failure> {
    let select = r#"SELECT s."metroId", o."serviceDate"::text, o."holdId" FROM api_booking_offer o
        JOIN api_booking_offer_set s ON s."tenantId" = o."tenantId" AND s.id = o."offerSetId"
        WHERE o."tenantId" = $1 AND s."jobId" = $2 AND o.status IN ('HELD', 'SELECTED')"#;
    let mut held: HashMap<DayKey, HashSet<String>> = HashMap::new();
    for row in store.query(select, &[&tenant, &job]).await? {
        let day = DayKey { metro: row.try_get(0)?, date: meant(row.try_get(1)?, Date::parse)? };
        held.entry(day).or_default().insert(row.try_get(2)?);
    }
    Ok(held)
}

/// What is stored of these dates. `FOR UPDATE OF day` as the lock keeps everybody else from changing them.
async fn days(
    store: &Transaction<'_>,
    tenant: &str,
    keys: impl IntoIterator<Item = DayKey>,
    lock: &str,
) -> Result<HashMap<DayKey, StoredDay>, Failure> {
    let (metros, dates) = in_order(keys);
    let select = format!(
        r#"SELECT "metroId", "serviceDate"::text, version, "stateJson"::text
        FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS asked (metro, service_date, at)
        JOIN api_booking_day day ON "metroId" = metro AND "serviceDate" = service_date::date
        WHERE "tenantId" = $1 ORDER BY at {lock}"#
    );
    let rows = store.query(&select, &[&tenant, &metros, &dates]).await?;
    let days = rows.iter().map(|row| {
        let day = DayKey { metro: row.try_get(0)?, date: meant(row.try_get(1)?, Date::parse)? };
        Ok((day, StoredDay { version: row.try_get(2)?, state: state(row.try_get(3)?)? }))
    });
    days.collect()
}

/// Writes these dates and how their slots ended. `false` when somebody else has written one of them that has to be
/// written, or when it is gone.
async fn write(store: &Transaction<'_>, tenant: &str, days: &[(DayKey, DayWrite)]) -> Result<bool, Failure> {
    let (metros, dates) = in_order(days.iter().map(|(key, _)| key.clone()));
    // Each row is locked or made before the next one is touched.
    let lock = r#"INSERT INTO api_booking_day AS day ("tenantId", "metroId", "serviceDate", version)
        SELECT $1, metro, service_date::date, 0
        FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS asked (metro, service_date, at) ORDER BY at
        ON CONFLICT ("tenantId", "metroId", "serviceDate") DO UPDATE SET version = day.version
        RETURNING "metroId", "serviceDate"::text, version"#;
    let mut versions = HashMap::new();
    for row in store.query(lock, &[&tenant, &metros, &dates]).await? {
        let day = DayKey { metro: row.try_get(0)?, date: meant(row.try_get(1)?, Date::parse)? };
        versions.insert(day, row.try_get::<_, i32>(2)?);
    }
    let (same, moved): (Vec<_>, Vec<_>) =
        days.iter().partition(|(key, day)| versions.get(key).copied() == Some(day.version));
    if moved.iter().any(|(_, day)| day.placed) {
        return Ok(false);
    }
    let (metros, dates): (Vec<&str>, Vec<String>) =
        same.iter().map(|(key, _)| (key.metro.as_str(), key.date.to_string())).unzip();
    let states: Vec<String> = same.iter().map(|(_, day)| json::write(&day.state)).collect();
    let update = r#"UPDATE api_booking_day SET "stateJson" = state::jsonb, version = version + 1,
            "updatedAt" = clock_timestamp()
        FROM unnest($2::text[], $3::text[], $4::text[]) AS next (metro, service_date, state)
        WHERE "tenantId" = $1 AND "metroId" = metro AND "serviceDate" = service_date::date"#;
    store.execute(update, &[&tenant, &metros, &dates, &states]).await?;
    // That a slot's time is over can be told from the clock.
    let ended = same.iter().flat_map(|(_, day)| &day.ended).filter(|(_, ending)| **ending != Ending::Expired);
    let (slots, endings): (Vec<&str>, Vec<&str>) = ended.map(|(slot, ending)| (slot.as_str(), ending.name())).unzip();
    if !slots.is_empty() {
        let end = r#"UPDATE api_booking_offer SET status = ending
            FROM unnest($2::text[], $3::text[]) AS ended (slot, ending)
            WHERE "tenantId" = $1 AND "holdId" = slot AND status IN ('HELD', 'SELECTED')"#;
        store.execute(end, &[&tenant, &slots, &endings]).await?;
    }
    Ok(true)
}

/// The offers that this one was made with, and what is stored of their dates. Nobody else can change either until the
/// transaction ends.
async fn made_with(
    store: &Transaction<'_>,
    tenant: &str,
    offer: &str,
) -> Result<Option<(MadeSet, HashMap<DayKey, StoredDay>)>, Failure> {
    // An offer never changes its set, its date or its slot.
    let select = r#"SELECT o.id, o."holdId", o."serviceDate"::text, s.id, s."metroId" FROM api_booking_offer one
        JOIN api_booking_offer_set s ON s."tenantId" = one."tenantId" AND s.id = one."offerSetId"
        JOIN api_booking_offer o ON o."tenantId" = s."tenantId" AND o."offerSetId" = s.id
        WHERE one."tenantId" = $1 AND one.id = $2 ORDER BY o.id"#;
    let rows = store.query(select, &[&tenant, &offer]).await?;
    let Some(first) = rows.first() else { return Ok(None) };
    let id: String = first.try_get(3)?;
    let keys = rows.iter().map(|row| Ok(DayKey { metro: row.try_get(4)?, date: meant(row.try_get(2)?, Date::parse)? }));
    let keys: Vec<DayKey> = keys.collect::<Result<_, Failure>>()?;
    let days = days(store, tenant, keys.iter().cloned().collect::<HashSet<_>>(), "FOR UPDATE OF day").await?;

    let select =
        r#"SELECT status, "expiresAt" FROM api_booking_offer_set WHERE "tenantId" = $1 AND id = $2 FOR UPDATE"#;
    let set = store.query_one(select, &[&tenant, &id]).await?;
    // Asked for once their dates are locked.
    let select = r#"SELECT id, status FROM api_booking_offer WHERE "tenantId" = $1 AND "offerSetId" = $2"#;
    let mut statuses = HashMap::new();
    for row in store.query(select, &[&tenant, &id]).await? {
        statuses.insert(row.try_get::<_, String>(0)?, meant(row.try_get(1)?, OfferStatus::named)?);
    }
    let offers = rows.iter().zip(keys).map(|(row, day)| {
        let (id, hold): (String, String) = (row.try_get(0)?, row.try_get(1)?);
        let state = days.get(&day).and_then(|stored| stored.state.as_ref());
        let placed = state.is_some_and(|state| state.holds.contains_key(&hold));
        let status = *statuses.get(&id).ok_or_else(|| unreadable("an offer went away"))?;
        Ok(Made { id, hold, day, status, placed })
    });
    let offers = offers.collect::<Result<_, Failure>>()?;
    let expires_at = set.try_get::<_, Timestamp>(1)?.into();
    Ok(Some((MadeSet { id, status: meant(set.try_get(0)?, SetStatus::named)?, expires_at, offers }, days)))
}

/// Gives the slots of a search back, except that of this offer, which is then selected. Without one, the scheduler does not
/// wait either for the host to write a receipt that it gave for them.
async fn keep_only(
    store: &Transaction<'_>,
    tenant: &str,
    set: &MadeSet,
    days: HashMap<DayKey, StoredDay>,
    offer: Option<&str>,
) -> Result<(), Failure> {
    let others = set.offers.iter().filter(|other| Some(other.id.as_str()) != offer);
    let slots: HashSet<&str> = others.map(|other| other.hold.as_str()).collect();
    // A host gives an appointment back when it could not write the receipt.
    let unwritten = receipt_for(store, tenant, set).await?.map_or_else(Vec::new, |receipt| receipt.technician_days);
    let mut writes = Vec::new();
    for (key, StoredDay { version, state }) in days {
        let Some(before) = state else { continue };
        let own = unwritten.iter().filter(|day| day.service_date == key.date);
        let state = before.clone().without(|visit| slots.contains(visit)).giving_up(own);
        if state != before {
            writes.push((key, DayWrite { version, state, ended: BTreeMap::new(), placed: true }));
        }
    }
    if !write(store, tenant, &writes).await? {
        return Err(Failure::Broken("a locked date was written by somebody else".into()));
    }
    let update = r#"UPDATE api_booking_offer SET status = CASE WHEN id = $3 THEN 'SELECTED' ELSE 'RELEASED' END
        WHERE "tenantId" = $1 AND "offerSetId" = $2 AND status IN ('HELD', 'SELECTED')"#;
    store.execute(update, &[&tenant, &set.id, &offer]).await?;
    let status = if offer.is_some() { SetStatus::Selected } else { SetStatus::Released };
    let update = r#"UPDATE api_booking_offer_set SET status = $3
        WHERE "tenantId" = $1 AND id = $2 AND status IN ('ACTIVE', 'SELECTED')"#;
    store.execute(update, &[&tenant, &set.id, &status.name()]).await?;
    Ok(())
}

/// The receipt for the one of these offers that is an appointment.
async fn receipt_for(store: &Transaction<'_>, tenant: &str, set: &MadeSet) -> Result<Option<CommitReceipt>, Failure> {
    let Some(confirmed) = set.offers.iter().find(|offer| offer.status == OfferStatus::Confirmed) else {
        return Ok(None);
    };
    let select = r#"SELECT "receiptJson"::text FROM api_booking_receipt WHERE "tenantId" = $1 AND "offerId" = $2"#;
    let row = store.query_opt(select, &[&tenant, &confirmed.id]).await?;
    row.map(|row| receipt(row.try_get(0)?)).transpose()
}

fn receipt(stored: &str) -> Result<CommitReceipt, Failure> {
    json::read(stored, CommitReceipt::read).map_err(|Invalid(what)| unreadable(what))
}

/// The metros and the dates of these keys, in the order in which they are locked.
fn in_order(keys: impl IntoIterator<Item = DayKey>) -> (Vec<String>, Vec<String>) {
    let mut keys: Vec<DayKey> = keys.into_iter().collect();
    keys.sort_by_cached_key(DayKey::order);
    keys.into_iter().map(|key| (key.metro, key.date.to_string())).unzip()
}

/// How long a text is for Java.
fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

fn state(text: Option<&str>) -> Result<Option<DayState>, Failure> {
    text.map(|text| json::read(text, DayState::read).map_err(|Invalid(what)| unreadable(what))).transpose()
}

fn meant<T>(text: &str, parse: impl FnOnce(&str) -> Option<T>) -> Result<T, Failure> {
    parse(text).ok_or_else(|| unreadable(text))
}

fn unreadable(what: impl Display) -> Failure {
    Failure::Broken(format!("a stored booking cannot be read: {what}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_dates_in_the_order_of_the_java_scheduler() {
        let key = |metro: &str, date| DayKey { metro: metro.into(), date: Date::parse(date).expect("a date") };
        let keys = [
            key("omaha", "2026-10-13"),
            key("ames", "2026-10-14"),
            key("omaha", "2026-10-12"),
            key("metro-omaha", "2026-10-12"),
        ];
        let (metros, dates) = in_order(keys);
        assert_eq!(metros, ["metro-omaha", "ames", "omaha", "omaha"], "11 comes before 4 as a text");
        assert_eq!(dates, ["2026-10-12", "2026-10-14", "2026-10-12", "2026-10-13"]);
    }
}
