//! Everything that answers calls.

use crate::admission::Admission;
use crate::http::Caller;
use crate::places::Places;
use crate::roads::Roads;
use crate::settings::Settings;
use crate::store::Store;

/// The scheduler with its connections to the database and to the services beside it.
#[derive(Debug)]
pub struct Scheduler {
    pub(crate) store: Store,
    pub(crate) roads: Roads,
    pub(crate) places: Places,
    pub(crate) admission: Admission,
    /// How many threads a calculation has.
    pub(crate) threads: usize,
    pub(crate) release: String,
    pub(crate) revision: String,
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
            threads: settings.threads,
            release: settings.release,
            revision: settings.revision,
        }
    }
}
