//! Everything that answers calls and works off the queue.

use crate::admission::Admission;
use crate::answer::{ErrorCode, Problem, Reply};
use crate::booking::Turns;
use crate::context::{Phase, Timer};
use crate::draft::Point;
use crate::facts::{Address, Snapshot};
use crate::http::{Caller, Unanswered};
use crate::log;
use crate::metrics::Metrics;
use crate::places::Places;
use crate::queue::Queue;
use crate::refused::Refused;
use crate::roads::{self, Found, Metro, Roads};
use crate::settings::{Role, Settings};
use crate::store::{Drive, Store};
use crate::time::Date;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::{Semaphore, watch};
use tokio::time::timeout;

/// The most drives that one date may have, which is that of 250 visits with 75 technicians or 300 with 16.
const MOST_DRIVES: usize = 100_000;

/// The scheduler with its connections to the database and to the services beside it.
#[derive(Debug)]
pub struct Scheduler {
    pub(crate) role: Role,
    pub(crate) store: Store,
    pub(crate) roads: Roads,
    pub(crate) places: Places,
    pub(crate) admission: Admission,
    /// How many more insertions may be worked out now.
    pub(crate) insertions: Semaphore,
    pub(crate) bookings: Turns,
    /// How long the second pass of a search for offers may take when it could be left out.
    pub(crate) refinement: Duration,
    /// How much of its time a search for offers keeps for storing them.
    pub(crate) storing: Duration,
    pub(crate) queue: Queue,
    pub(crate) metrics: Metrics,
    /// How many threads a calculation has.
    pub(crate) threads: usize,
    /// How many days the store keeps its records.
    pub(crate) retention: i32,
    pub(crate) release: String,
    pub(crate) revision: String,
    stage: watch::Sender<Stage>,
}

/// Does something that keeps a processor busy, apart from the calls that wait for an answer from elsewhere. It is told to
/// stop when nobody waits any more for what it finds.
pub(crate) async fn aside<T: Send + 'static>(
    work: impl FnOnce(&AtomicBool) -> T + Send + 'static,
) -> Result<T, Refused> {
    let _timer = Timer::start(Phase::Calculation);
    let wanted = Wanted::default();
    let stop = wanted.0.clone();
    tokio::task::spawn_blocking(move || work(&stop)).await.map_err(Refused::broken)
}

/// The answer to a call that asks for something which is found within this time or not at all.
pub(crate) async fn in_time<T: Serialize>(patience: Duration, find: impl Future<Output = Result<T, Refused>>) -> Reply {
    match timeout(patience, find).await.unwrap_or_else(|_| Err(Refused::late())) {
        Ok(found) => Reply::new(200, &found),
        Err(refused) => refused.into(),
    }
}

/// Says stop when it is dropped.
#[derive(Default)]
struct Wanted(Arc<AtomicBool>);

impl Drop for Wanted {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// What a host is told when the routing service has no roads.
pub(crate) fn unrouted(why: &Unanswered) -> Refused {
    log::warn(format_args!("Routing failed: {why}"));
    Refused::unrouted("Road routing unavailable")
}

/// How far the scheduler has come with stopping.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Stage {
    /// It does not stop.
    Working,
    /// It takes nothing more from the queue.
    Draining,
    /// It gives those requests back to the queue that it still works on.
    Drained,
    /// It takes no more calls.
    Closing,
    /// It gives up the calls that it still works on.
    Closed,
}

impl Scheduler {
    /// A scheduler with these settings. It connects to nothing yet.
    #[must_use]
    pub fn new(settings: Settings) -> Self {
        let caller = Caller::default();
        Self {
            role: settings.role,
            store: Store::new(settings.database, settings.connections),
            roads: Roads::new(settings.metros, settings.routing_token, caller.clone()),
            places: Places::new(settings.geocoder, caller),
            admission: Admission::new(settings.searches),
            insertions: Semaphore::new(settings.insertions),
            bookings: Turns::new(settings.bookings),
            refinement: settings.refinement,
            storing: settings.storing,
            queue: settings.queue,
            metrics: Metrics::default(),
            threads: settings.threads,
            retention: settings.retention,
            release: settings.release,
            revision: settings.revision,
            stage: watch::Sender::new(Stage::Working),
        }
    }

    /// The routing service for these facts, unless there is none or they are too many to work with.
    pub(crate) fn metro(&self, snapshot: &Snapshot) -> Result<&Metro, Refused> {
        let incomplete = |what| Err(Problem::new(ErrorCode::IncompleteFacts, what).into());
        let Some(metro) = self.roads.metro(&snapshot.metro_id) else {
            return incomplete(format!("No routing service is configured for metro {}", snapshot.metro_id));
        };
        let mut dates: BTreeMap<Date, (usize, usize)> = BTreeMap::new();
        snapshot.appointments.iter().for_each(|visit| dates.entry(visit.service_date).or_default().0 += 1);
        snapshot.technician_days.iter().for_each(|day| dates.entry(day.service_date).or_default().1 += 1);
        let large = |&(visits, days): &(usize, usize)| visits.saturating_mul(visits + 2 * days) > MOST_DRIVES;
        match dates.into_values().find(large) {
            None => Ok(metro),
            Some((visits, days)) => {
                incomplete(format!("{visits} appointments on {days} technician-days are more than one date can have"))
            }
        }
    }

    /// Where these addresses are, as far as that is certain.
    pub(crate) async fn locate(
        &self,
        addresses: impl Iterator<Item = &Address>,
    ) -> Result<HashMap<Address, Point>, Refused> {
        let _timer = Timer::start(Phase::Routing);
        self.places.find(addresses).await.map_err(|why| {
            log::warn(format_args!("Address lookup failed: {why}"));
            Refused::unrouted(match why {
                Unanswered::Late => "Address lookup timed out",
                Unanswered::Malformed => "Address lookup returned invalid data",
                Unanswered::Unreachable | Unanswered::Refused(_) => "Address lookup unavailable",
            })
        })
    }

    /// The roads for these drives.
    pub(crate) async fn between(&self, metro: &Metro, drives: HashSet<Drive>) -> Result<Found, Refused> {
        let _timer = Timer::start(Phase::Routing);
        self.roads.between(&self.store, metro, drives).await.map_err(|why| match why {
            roads::Failure::Store(failure) => failure.into(),
            roads::Failure::Unavailable(why) => unrouted(&why),
        })
    }

    /// Goes on to this stage.
    pub fn enter(&self, stage: Stage) {
        self.stage.send_replace(stage);
    }

    /// Waits until this stage has come.
    pub async fn reached(&self, stage: Stage) {
        // The channel lasts as long as the scheduler, so the only answer is that the stage has come.
        drop(self.stage.subscribe().wait_for(|now| *now >= stage).await);
    }
}
