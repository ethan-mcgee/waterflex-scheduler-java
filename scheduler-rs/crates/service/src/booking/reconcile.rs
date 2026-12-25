//! Brings what the scheduler [keeps](super::state) of a date together with what the host has now.
//!
//! Nothing is guessed. A held slot either still stands exactly where it was found, or it is lost and the host is told so.
//! Whether the routes still hold with it is for the caller to find out, who has the roads.

use super::state::{DayState, HoldState, TechnicianState, Version};
use crate::draft::Draft;
use crate::facts::TechnicianDayVersion;
use crate::json::named;
use crate::time::{Date, Instant};
use std::collections::BTreeMap;

named! {
    /// Why a slot is no longer held.
    pub enum Ending {
        /// Its time was over.
        Expired = "EXPIRED",
        /// The job it was held for has a new search.
        Superseded = "SUPERSEDED",
        /// The host changed something that it depended on.
        Lost = "LOST",
    }
}

/// A technician's day as the host has it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostRoute {
    /// Its version.
    pub version: Version,
    /// The appointments in order.
    pub visits: Vec<String>,
}

impl HostRoute {
    /// What the scheduler keeps of it when it plans with the same route. `known` is what it kept until now.
    fn state(&self, known: Option<&TechnicianState>) -> TechnicianState {
        TechnicianState {
            version: self.version,
            expected: self.visits.clone(),
            route: self.visits.clone(),
            superseded: known.map_or_else(|| Some(Vec::new()), |known| known.superseded_by(self.version)),
            unwritten: None,
        }
    }
}

/// The technicians' days on a date as the host has them, by the IDs of the technicians.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostDay(pub BTreeMap<String, HostRoute>);

impl From<&Draft<'_>> for HostDay {
    fn from(draft: &Draft) -> Self {
        let routes = draft.routes().map(|(seat, stops)| {
            let visits = stops.iter().map(|stop| stop.id.to_owned()).collect();
            (seat.day.technician_id.clone(), HostRoute { version: Version(seat.day.last_modified), visits })
        });
        Self(routes.collect())
    }
}

impl HostDay {
    /// The technician-days that are from before something that the scheduler has used already, with the version that it used
    /// last. Such a snapshot was on its way while the host wrote. It must not be taken for a new change of the host's, or
    /// the slots would be lost that depend on what was written.
    #[must_use]
    pub fn outdated(&self, stored: &DayState, date: Date, now: Instant) -> Vec<TechnicianDayVersion> {
        let known = self.0.iter().filter_map(|(id, day)| Some((id, day, stored.technicians.get(id)?)));
        let outdated = known.filter(|(_, day, known)| known.is_past(day.version, &day.visits, now));
        let versions = outdated.map(|(id, _, known)| TechnicianDayVersion {
            technician_id: id.clone(),
            service_date: date,
            last_modified: known.version.0,
        });
        versions.collect()
    }

    /// The state to go on with, given what is stored. The slots that are held for `job` end, because it has a new search.
    #[must_use]
    pub fn reconcile(&self, stored: Option<DayState>, job: Option<&str>, now: Instant) -> Reconciled {
        let Some(stored) = stored else { return self.start_over(&DayState::default(), BTreeMap::new()) };
        let ending = |hold: &HoldState| {
            let superseded = || (job == Some(&hold.job_id)).then_some(Ending::Superseded);
            if hold.expires_at <= now { Some(Ending::Expired) } else { superseded() }
        };
        let ended = stored.holds.iter().filter_map(|(id, hold)| Some((id.clone(), ending(hold)?)));
        let ended: BTreeMap<String, Ending> = ended.collect();
        let kept = stored.without(|visit| ended.contains_key(visit));
        match self.follow(&kept, now) {
            Some(state) => Reconciled { state, ended },
            None => self.start_over(&kept, ended),
        }
    }

    /// The same as [reconciled](Self::reconcile), but with no slot held any more, because the routes do not hold with them.
    #[must_use]
    pub fn without_holds(&self, reconciled: Reconciled) -> Reconciled {
        self.start_over(&reconciled.state, reconciled.ended)
    }

    /// The state with what the host changed, unless a held slot or a move that the host does not know of depends on that.
    fn follow(&self, kept: &DayState, now: Instant) -> Option<DayState> {
        let mut state = DayState { holds: kept.holds.clone(), ..DayState::default() };
        for (id, known) in &kept.technicians {
            let day = self.0.get(id);
            let as_expected = day.is_some_and(|day| day.visits == known.expected);
            if !as_expected && known.route != known.expected {
                return None;
            }
            // Who is not at the host any more has no appointments to look after.
            let Some(day) = day else { continue };
            let mut next = day.state(Some(known));
            if as_expected {
                next.route.clone_from(&known.route);
            }
            if day.version == known.version {
                next.unwritten = known.unwritten.clone().filter(|unwritten| unwritten.until > now);
            }
            state.technicians.insert(id.clone(), next);
        }
        for (id, day) in &self.0 {
            state.technicians.entry(id.clone()).or_insert_with(|| day.state(None));
        }
        state.check().is_ok().then_some(state)
    }

    /// The host's routes as they are. All slots that are still held are lost.
    fn start_over(&self, kept: &DayState, mut ended: BTreeMap<String, Ending>) -> Reconciled {
        ended.extend(kept.holds.keys().map(|id| (id.clone(), Ending::Lost)));
        let technicians = self.0.iter().map(|(id, day)| (id.clone(), day.state(kept.technicians.get(id))));
        Reconciled { state: DayState { technicians: technicians.collect(), holds: BTreeMap::new() }, ended }
    }
}

/// What the scheduler goes on with.
#[derive(Debug, Clone, PartialEq)]
pub struct Reconciled {
    /// The new state of the date.
    pub state: DayState,
    /// The slots that are not held any more, by their IDs.
    pub ended: BTreeMap<String, Ending>,
}
