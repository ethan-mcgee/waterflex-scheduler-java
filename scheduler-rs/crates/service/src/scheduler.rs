//! Everything that answers calls and works off the queue.

use crate::admission::Admission;
use crate::http::Caller;
use crate::metrics::Metrics;
use crate::places::Places;
use crate::queue::Queue;
use crate::roads::Roads;
use crate::settings::Settings;
use crate::store::Store;
use tokio::sync::watch;

/// The scheduler with its connections to the database and to the services beside it.
#[derive(Debug)]
pub struct Scheduler {
    pub(crate) store: Store,
    pub(crate) roads: Roads,
    pub(crate) places: Places,
    pub(crate) admission: Admission,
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
            store: Store::new(settings.database, settings.connections),
            roads: Roads::new(settings.metros, settings.routing_token, caller.clone()),
            places: Places::new(settings.geocoder, caller),
            admission: Admission::new(settings.searches),
            queue: settings.queue,
            metrics: Metrics::default(),
            threads: settings.threads,
            retention: settings.retention,
            release: settings.release,
            revision: settings.revision,
            stage: watch::Sender::new(Stage::Working),
        }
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
