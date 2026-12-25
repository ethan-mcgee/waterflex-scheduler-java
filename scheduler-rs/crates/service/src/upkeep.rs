//! What the scheduler does every night: it deletes what is old enough from the [store](crate::store). Every replica does
//! so, and those that come later find nothing left.

use crate::log;
use crate::scheduler::{Scheduler, Stage};
use crate::store::Failure;
use crate::time::{Instant, Zone};
use std::sync::Arc;
use std::time::Duration;
use tokio::time::sleep;

/// When it does so: at 03:45 where WaterFlex is.
const ZONE: &str = "America/Chicago";
const HOUR: i8 = 3;
const MINUTE: i8 = 45;
/// How often it looks at the clock, which can be set in between.
const LOOK: Duration = Duration::from_secs(60);
/// How many days a road is used after it was fetched, and how many roads are kept however new they are.
const ROAD_DAYS: i32 = 30;
const MOST_ROADS: i64 = 500_000;

impl Scheduler {
    /// Cleans up every night until the scheduler stops.
    pub async fn keep_clean(self: Arc<Self>) {
        let zone = Zone::find(ZONE).expect("a zone that there is");
        let mut due = zone.next(Instant::now(), HOUR, MINUTE);
        while let Some(at) = due {
            let next = async {
                sleep(LOOK).await;
                if Instant::now() < at {
                    return due;
                }
                self.clean_up().await;
                zone.next(Instant::now(), HOUR, MINUTE)
            };
            due = tokio::select! {
                due = next => due,
                () = self.reached(Stage::Draining) => return,
            };
        }
    }

    /// Deletes everything from the store that is old enough.
    pub async fn clean_up(&self) {
        let days = self.retention;
        self.metrics.deleted.add(all("old records", || self.store.purge(days)).await);
        all("old roads", || self.store.purge_roads(ROAD_DAYS, MOST_ROADS)).await;
    }
}

/// Deletes round after round until nothing is left to delete. Tells how much it was.
async fn all<F: Future<Output = Result<usize, Failure>>>(what: &str, round: impl Fn() -> F) -> usize {
    let mut deleted = 0;
    loop {
        match round().await {
            Ok(0) => {
                log::info(format_args!("Cleaned up: {deleted} {what}"));
                return deleted;
            }
            Ok(more) => deleted += more,
            Err(failure) => {
                log::warn(format_args!("Cleaned up {deleted} {what} and the rest tomorrow: {failure}"));
                return deleted;
            }
        }
    }
}
