//! What the scheduler keeps of the bookings on one date in a metro.
//!
//! A host learns of a held slot only when its job is confirmed, and then too of the appointments that were moved to make
//! room. Until then the scheduler plans with other routes than the host has. It keeps both for each technician, so that it
//! can tell a change that the host made from one that the host does not know of yet.
//!
//! The Java scheduler reads and writes the same rows. All of a row is checked whenever it is read.

use crate::draft::{Draft, Point, Stop};
use crate::facts::{TechnicianDay, TechnicianDayVersion, Window};
use crate::json::{Invalid, Node, named};
use crate::time::Instant;
use serde::{Serialize, Serializer};
use std::collections::{BTreeMap, HashMap, HashSet};

/// How many earlier versions of a technician-day are kept.
const HISTORY: usize = 32;

/// When the host last changed a technician-day. Versions are only compared for being the same, so it does not matter what
/// the host's clock says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Version(pub Instant);

impl Version {
    /// Checks that a row can hold the versions of these technician-days, as the nanoseconds since 1970.
    pub(crate) fn check(days: &[TechnicianDay]) -> Result<(), String> {
        let fits = |day: &TechnicianDay| i64::try_from(day.last_modified.nanoseconds()).is_ok_and(|number| number >= 0);
        match days.iter().find(|day| !fits(day)) {
            None => Ok(()),
            Some(TechnicianDay { technician_id: technician, service_date: date, .. }) => {
                Err(format!("Technician-day {technician} on {date} must have a lastModified from 1970 to 2262"))
            }
        }
    }

    fn read(node: Node) -> Result<Self, Invalid> {
        match node.whole()? {
            nanoseconds @ 0.. => Ok(Self(Instant::from_nanoseconds(nanoseconds))),
            _ => Err(node.refuse("A version must not be negative")),
        }
    }
}

impl Serialize for Version {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_i128(self.0.nanoseconds())
    }
}

/// What the host was told to write and may not have written yet. As long as it has not, its snapshots are from before.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unwritten {
    /// The appointments that the host had until then, in order.
    pub before: Vec<String>,
    /// When the scheduler stops waiting for the host to write.
    pub until: Instant,
}

impl Unwritten {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("unwritten.", &["before", "until"])?;
        Ok(Self { before: object.ids("before")?, until: object.required("until", Node::instant)? })
    }
}

/// What the scheduler keeps of a technician's day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TechnicianState {
    /// The host's version of the day that was used last.
    pub version: Version,
    /// The appointments that the host has or was told to write, in order.
    pub expected: Vec<String>,
    /// The route that the scheduler plans with: the same, but with the held slots and with the moves that the host does not
    /// know of.
    pub route: Vec<String>,
    /// Earlier versions, the oldest first. A snapshot with one of them is late. `None` in rows from before they were kept.
    pub superseded: Option<Vec<Version>>,
    /// The last thing that the host was told to write, as long as the scheduler waits for it.
    pub unwritten: Option<Unwritten>,
}

impl TechnicianState {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["version", "expected", "route", "superseded", "unwritten"])?;
        let state = Self {
            version: object.required("version", Version::read)?,
            expected: object.ids("expected")?,
            route: object.ids("route")?,
            superseded: object.optional("superseded", |node| node.list("superseded", Version::read))?,
            unwritten: object.optional("unwritten", Unwritten::read)?,
        };
        let mut known = HashSet::from([state.version]);
        let earlier = state.superseded.as_deref().unwrap_or_default();
        if earlier.len() > HISTORY || !earlier.iter().all(|version| known.insert(*version)) {
            return Err(object.refuse(format_args!("superseded must be at most {HISTORY} different earlier versions")));
        }
        Ok(state)
    }

    /// Whether a snapshot with this version and these appointments is from before something that was used already.
    pub(super) fn is_past(&self, version: Version, visits: &[String], now: Instant) -> bool {
        let unwritten = || self.unwritten.as_ref().filter(|unwritten| unwritten.until > now);
        self.superseded.as_ref().is_some_and(|earlier| earlier.contains(&version))
            || (version == self.version && unwritten().is_some_and(|unwritten| unwritten.before == visits))
    }

    /// The earlier versions once the host has this one. The oldest are forgotten.
    pub(super) fn superseded_by(&self, next: Version) -> Option<Vec<Version>> {
        if next == self.version {
            return self.superseded.clone();
        }
        let earlier = self.superseded.iter().flatten().copied().filter(|version| *version != next);
        let earlier: Vec<Version> = earlier.chain([self.version]).collect();
        Some(earlier[earlier.len().saturating_sub(HISTORY)..].to_vec())
    }
}

named! {
    /// Who said where a job is.
    pub enum CoordinateSource {
        /// The host, in degrees.
        Host = "HOST",
        /// The scheduler's own search for the address.
        Nominatim = "NOMINATIM",
    }
}

/// A slot that is held for a job.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldState {
    /// The job.
    pub job_id: String,
    /// The offer that the slot is held for.
    pub offer_id: String,
    /// The offers that it was made with.
    pub offer_set_id: String,
    /// The first moment when it is no longer held.
    pub expires_at: Instant,
    /// The service that the job needs.
    pub service_id: String,
    /// The first moment of the arrival window.
    pub window_start: Instant,
    /// The first moment after it.
    pub window_end: Instant,
    /// How long the job takes.
    pub duration_minutes: i64,
    /// Where it is, in degrees north.
    pub lat: f64,
    /// And in degrees east.
    pub lng: f64,
    /// When the technician was to arrive as the slot was found.
    pub planned_start: Instant,
    /// Who was to go there.
    pub technician_id: String,
    /// Who said where the job is. `None` in rows from before that was kept.
    pub source: Option<CoordinateSource>,
}

impl HoldState {
    fn read(node: Node) -> Result<Self, Invalid> {
        let ids = ["jobId", "offerId", "offerSetId", "serviceId", "technicianId"];
        let times = ["expiresAt", "windowStart", "windowEnd", "plannedStart", "durationMinutes"];
        let object = node.object("hold.", &[&ids[..], &times, &["lat", "lng", "source"]].concat())?;
        let degrees = |name, most: f64| {
            let degrees = object.required(name, Node::number)?;
            let known = (-most..=most).contains(&degrees);
            known.then_some(degrees).ok_or_else(|| object.refuse(format_args!("Invalid hold.{name}")))
        };
        let hold = Self {
            job_id: object.id("jobId")?,
            offer_id: object.id("offerId")?,
            offer_set_id: object.id("offerSetId")?,
            expires_at: object.required("expiresAt", Node::instant)?,
            service_id: object.id("serviceId")?,
            window_start: object.required("windowStart", Node::instant)?,
            window_end: object.required("windowEnd", Node::instant)?,
            duration_minutes: object.whole("durationMinutes", 1..=720)?,
            lat: degrees("lat", 90.0)?,
            lng: degrees("lng", 180.0)?,
            planned_start: object.required("plannedStart", Node::instant)?,
            technician_id: object.id("technicianId")?,
            source: object.optional("source", CoordinateSource::read)?,
        };
        if hold.window_start >= hold.window_end {
            return Err(object.refuse("hold.windowStart must be before hold.windowEnd"));
        }
        Ok(hold)
    }

    /// The slot as a visit with this ID.
    fn stop<'a>(&'a self, id: &'a str) -> Stop<'a> {
        Stop {
            id,
            service: &self.service_id,
            minutes: self.duration_minutes,
            window: Window { start: self.window_start, end: self.window_end },
            point: Point::new(self.lat, self.lng),
        }
    }
}

/// What the scheduler keeps of a date in a metro.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayState {
    /// The technicians by their IDs.
    pub technicians: BTreeMap<String, TechnicianState>,
    /// The held slots by their IDs, which stand in the routes like those of appointments.
    pub holds: BTreeMap<String, HoldState>,
}

impl DayState {
    /// Reads what was stored.
    ///
    /// # Errors
    /// When it is not what a scheduler stores.
    pub fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["technicians", "holds"])?;
        let state = Self {
            technicians: object.required("technicians", |node| node.map(TechnicianState::read))?,
            holds: object.required("holds", |node| node.map(HoldState::read))?,
        };
        state.check().map_err(|what| object.refuse(what))?;
        Ok(state)
    }

    /// Checks that every appointment is expected of one technician and on the route of one, and that every held slot is on
    /// the route of its technician.
    ///
    /// # Errors
    /// With what is wrong.
    pub fn check(&self) -> Result<(), String> {
        let (mut expected, mut placed) = (HashSet::new(), HashMap::new());
        for (technician, state) in &self.technicians {
            if let Some(twice) = state.expected.iter().find(|visit| !expected.insert(*visit)) {
                return Err(format!("Appointment {twice} is expected twice"));
            }
            if let Some(twice) = state.route.iter().find(|visit| placed.insert(*visit, technician).is_some()) {
                return Err(format!("Visit {twice} is on the routes twice"));
            }
        }
        for (id, hold) in &self.holds {
            if placed.remove(id) != Some(&hold.technician_id) {
                return Err(format!("Hold {id} is not on the route of its technician"));
            }
        }
        if placed.into_keys().collect::<HashSet<_>>() != expected {
            return Err("The routes have other appointments than the host".into());
        }
        Ok(())
    }

    /// The same without the slots that are no longer held. The appointments stay where they were moved for them.
    #[must_use]
    pub fn without(mut self, ended: impl Fn(&str) -> bool) -> Self {
        self.holds.retain(|id, _| !ended(id));
        for technician in self.technicians.values_mut() {
            technician.route.retain(|visit| !ended(visit));
        }
        self
    }

    /// The same, but the host is not expected any more to write a receipt that is for these versions. Its next snapshot then
    /// counts as it is, just as when it has not written for too long.
    #[must_use]
    pub fn giving_up<'a>(mut self, receipt: impl IntoIterator<Item = &'a TechnicianDayVersion>) -> Self {
        for day in receipt {
            // What it was told to write since then is for a later version.
            let known = self.technicians.get_mut(&day.technician_id);
            if let Some(known) = known.filter(|known| known.version.0 == day.last_modified) {
                known.unwritten = None;
            }
        }
        self
    }

    /// The host's day with the routes that the scheduler plans with. `None` when the host has other technicians or
    /// appointments than these.
    #[must_use]
    pub fn arrange<'a>(&'a self, host: &Draft<'a>) -> Option<Draft<'a>> {
        let own: HashMap<&str, Stop<'a>> = host.stops().iter().map(|stop| (stop.id, *stop)).collect();
        let stop =
            |id: &'a String| own.get(id.as_str()).copied().or_else(|| self.holds.get(id).map(|hold| hold.stop(id)));
        host.with_routes(|technician| self.technicians.get(technician)?.route.iter().map(stop).collect())
    }
}
