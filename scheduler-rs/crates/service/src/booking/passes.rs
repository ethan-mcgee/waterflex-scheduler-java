//! A request for offers, from its body to its answer.
//!
//! The first pass tries the job in the days as they stand, which takes the engine a few milliseconds and is always done to
//! the end. The second one arranges the visits near the job in other ways as well, as long as there is time. When the
//! first pass has found plenty of windows the second could be left out. Then it gets less time, and none while other
//! searches wait for their turn.
//!
//! Nobody has to wait for a search to think. It notes in which version it has read its dates, and when another booking has
//! changed one of them by the time its offers are to be stored, it begins again.

use super::offers::{OfferSet, OffersRequest, Refinement, RefinementStop, StageTimings};
use super::search::{Dates, Passes, Search};
use super::{ATTEMPTS, LEASE, Turn};
use crate::answer::{Document, ErrorCode, Problem, Reply};
use crate::calculate::frozen;
use crate::context::{self, Phase, Timer};
use crate::json;
use crate::refused::Refused;
use crate::request::digest;
use crate::roads::Metro;
use crate::scheduler::{Scheduler, Stage, aside};
use crate::store::{Claim, Kept, Publication};
use crate::time;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Instant;
use tokio::time::timeout_at;

/// How long a search has for what.
#[derive(Debug, Clone, Copy)]
struct Until {
    /// Until then it looks for better places.
    searched: Instant,
    /// Until then the offers have to be stored.
    stored: Instant,
}

impl Scheduler {
    /// Finds offers for a client's job and holds their slots.
    pub async fn offer(&self, tenant: &str, body: &str) -> Reply {
        let began = Instant::now();
        let request = match OffersRequest::read(body) {
            Ok(request) => Arc::new(request),
            Err(invalid) => return Problem::from(invalid).into(),
        };
        context::request(&request.request_id);
        let patience = request.snapshot.policy.booking_time();
        let own = (request.request_id.as_str(), &*digest(&json::write(&*request)));
        let claim = match self.store.claim(tenant, "BOOKING_OFFERS", own, patience + LEASE).await {
            Ok(claim) => claim,
            Err(declined) => return declined.reply::<OfferSet>(),
        };
        let until = Until { searched: began + patience.saturating_sub(self.storing), stored: began + patience };
        let end = timeout_at(until.stored.into(), self.search(tenant, &claim, &request, until)).await;
        let late = |_| {
            let what = "The booking search found nothing before its deadline";
            Err(Problem::new(ErrorCode::CalculationUnavailable, what).into())
        };
        self.finish(&claim, end.unwrap_or_else(late)).await
    }

    async fn search(
        &self,
        tenant: &str,
        claim: &Claim,
        request: &Arc<OffersRequest>,
        until: Until,
    ) -> Result<Reply, Refused> {
        let _turn = self.unless_ended(claim, Stage::Closed, self.turn(tenant, until)).await?;
        for _ in 0..ATTEMPTS {
            let publication = match self.unless_ended(claim, Stage::Closed, self.find(tenant, request, until)).await {
                Ok(publication) => publication,
                Err(refused) => return self.settle(claim, refused).await,
            };
            let storing = Timer::start(Phase::Commit);
            let kept = self.store.publish(claim, &publication).await?;
            drop(storing);
            match kept {
                Kept::All => return Ok(Reply::new(OfferSet::STATUS, &publication.set)),
                Kept::Cancelled => return Err(self.cancel_counted()),
                Kept::Moved if Instant::now() < until.searched => {}
                Kept::Moved => break,
            }
        }
        Err(Problem::new(ErrorCode::Busy, "Other bookings kept changing these dates; retry").into())
    }

    /// Waits for a client's turn as long as a search still has time to look around.
    async fn turn(&self, tenant: &str, until: Until) -> Result<Turn, Refused> {
        let _timer = Timer::start(Phase::Queue);
        timeout_at(until.searched.into(), self.bookings.enter(tenant)).await.map_err(|_| {
            self.metrics.refused.add(1);
            Problem::new(ErrorCode::Busy, "Search capacity exhausted").into()
        })
    }

    /// Looks for offers on the dates as they are stored now.
    async fn find(&self, tenant: &str, request: &Arc<OffersRequest>, until: Until) -> Result<Publication, Refused> {
        let (snapshot, now) = (&request.snapshot, time::Instant::now());
        if let Some(problem) = request.horizon.dates().find_map(|date| frozen(date, &snapshot.time_zone, now)) {
            let message = format!("{}; book from a later date", problem.message);
            return Err(Problem { message, ..problem }.into());
        }
        let metro = self.metro(snapshot)?;
        let points = self.locate(request.addresses()).await?;
        let booked = self.store.booked(tenant, &snapshot.metro_id, request.horizon, &request.job.id).await?;
        let dates = Dates::new(request.clone(), points, booked, now)?;
        let roads = self.between(metro, dates.drives()).await?;
        let began = Instant::now();
        let search = aside(move |_| dates.stand(roads)).await??;
        let timings = StageTimings { insertion_ms: milliseconds(began), refinement_ms: None };
        let (search, passes) = self.refine(metro, request, search, timings, until).await?;
        let _timer = Timer::start(Phase::Commit);
        Ok(aside(move |_| search.offer(passes)).await??)
    }

    /// The second pass, if there is time and need for it.
    async fn refine(
        &self,
        metro: &Metro,
        request: &OffersRequest,
        search: Search,
        timings: StageTimings,
        until: Until,
    ) -> Result<(Search, Passes), Refused> {
        let policy = &request.snapshot.policy;
        let windows = i64::try_from(search.windows()).map_err(Refused::broken)?;
        let needed = windows <= policy.regular_window_threshold;
        let began = Instant::now();
        let allowed = began + policy.refinement_time().unwrap_or(self.refinement);
        let end = if needed { until.searched } else { until.searched.min(allowed) };
        let mut passes = Passes {
            refinement: Refinement::Skipped,
            stop: None,
            // Offers that could do without the second pass do not depend on it.
            incomplete: if needed { search.open() } else { Vec::new() },
            windows,
            timings,
        };
        if began >= end {
            return Ok((search, passes));
        }
        if !needed && self.bookings.load().1 > 0 {
            self.metrics.shed.add(1);
            passes.refinement = Refinement::Shed;
            return Ok((search, passes));
        }
        let roads = timeout_at(end.into(), self.between(metro, search.drives()?)).await;
        let (search, refinement) = match roads {
            Err(_) => (search, Refinement::Shortened),
            Ok(Err(Refused::Problem(_))) => (search, Refinement::Unavailable),
            Ok(Err(refused)) => return Err(refused),
            // Roads of two maps do not go together.
            Ok(Ok(roads)) if roads.map != search.map() => (search, Refinement::Unavailable),
            Ok(Ok(roads)) => {
                let work = aside(move |ended| {
                    search.improve(roads, || ended.load(Ordering::Relaxed) || Instant::now() >= end)
                });
                let search = work.await??;
                let unfinished = search.unfinished();
                passes.incomplete.retain(|date| unfinished.contains(date));
                (search, if unfinished.is_empty() { Refinement::Complete } else { Refinement::Shortened })
            }
        };
        if refinement == Refinement::Shortened {
            let stop = if end < until.searched { RefinementStop::Cap } else { RefinementStop::Deadline };
            passes.stop = Some(stop);
        }
        passes.refinement = refinement;
        passes.timings.refinement_ms = Some(milliseconds(began));
        Ok((search, passes))
    }
}

/// The whole milliseconds since then.
fn milliseconds(began: Instant) -> i64 {
    i64::try_from(began.elapsed().as_millis()).unwrap_or(i64::MAX)
}
