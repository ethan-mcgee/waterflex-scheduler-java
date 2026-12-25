//! Offers: up to four arrival windows for a new job, of which its customer can choose one.

use crate::answer::{Document, ErrorCode, Problem, SkippedTechnicianDay};
use crate::booking::state::Version;
use crate::draft::{Draft, Point};
use crate::facts::{Address, Appointment, Job, Snapshot, Window};
use crate::json::{self, Invalid, Node, named};
use crate::request::own_id;
use crate::time::{Date, Instant};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::iter::successors;

/// The most offers of a search.
const MOST_OFFERS: u8 = 4;
/// The most dates of a search.
const MOST_DATES: usize = 21;

/// The dates that a search covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Horizon {
    /// The first of them.
    pub first_date: Date,
    /// The last of them.
    pub last_date: Date,
}

impl Horizon {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("horizon.", &["firstDate", "lastDate"])?;
        let horizon = Self {
            first_date: object.required("firstDate", Node::date)?,
            last_date: object.required("lastDate", Node::date)?,
        };
        if horizon.last_date < horizon.first_date {
            return Err(object.refuse("horizon.lastDate is before horizon.firstDate"));
        }
        if horizon.dates().nth(MOST_DATES).is_some() {
            return Err(object.refuse(format_args!("A horizon covers at most {MOST_DATES} dates")));
        }
        Ok(horizon)
    }

    /// Every date from the first to the last.
    pub fn dates(self) -> impl Iterator<Item = Date> {
        successors(Some(self.first_date), |date| date.next()).take_while(move |date| *date <= self.last_date)
    }
}

/// A request for offers.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OffersRequest {
    /// The host's ID for the request, a UUID. The same request sent again gets the same answer.
    pub request_id: String,
    /// The job.
    pub job: Job,
    /// The dates that its customer can choose from.
    pub horizon: Horizon,
    /// The most offers that the client wants.
    pub offer_limit: i64,
    /// How long the client's arrival windows are.
    pub window_hours: i64,
    /// The facts of those dates, without the job.
    pub snapshot: Snapshot,
}

impl OffersRequest {
    /// Reads the body of a request.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(body: &str) -> Result<Self, Invalid> {
        json::read(body, |node| {
            let object = node.object("", &["requestId", "job", "horizon", "offerLimit", "windowHours", "snapshot"])?;
            let request = Self {
                request_id: own_id(&object)?,
                job: object.required("job", |node| Job::of(&node.object("job.", &Job::FIELDS)?))?,
                horizon: object.required("horizon", Horizon::read)?,
                offer_limit: object.whole("offerLimit", 1..=MOST_OFFERS.into())?,
                window_hours: object.whole("windowHours", 1..=8)?,
                snapshot: object.required("snapshot", Snapshot::read)?,
            };
            request.check().map_err(|what| object.refuse(what))?;
            Ok(request)
        })
    }

    fn check(&self) -> Result<(), String> {
        let covered = self.horizon.first_date..=self.horizon.last_date;
        if let Some(day) = self.snapshot.technician_days.iter().find(|day| !covered.contains(&day.service_date)) {
            return Err(format!("Technician-day {} on {} is outside the horizon", day.technician_id, day.service_date));
        }
        Version::check(&self.snapshot.technician_days)?;
        self.snapshot.lacks(&self.job.id)
    }

    /// The addresses that the host sent without coordinates.
    pub fn addresses(&self) -> impl Iterator<Item = &Address> {
        self.snapshot.addresses().chain(self.job.location.unknown())
    }

    /// Where the job is, and what the host has on each date, even if nobody works on it. The addresses are at these points.
    ///
    /// # Errors
    /// When nobody knows where the job is, or when the facts contradict each other.
    pub fn facts(&self, points: &HashMap<Address, Point>) -> Result<(Point, Vec<Draft<'_>>), Problem> {
        let place = self.job.location.point(points).ok_or_else(|| {
            let what = "No coordinates and no certain address match for the job location; send coordinates to book it";
            Problem::new(ErrorCode::IncompleteFacts, what)
        })?;
        in_one_order(&self.snapshot.appointments)?;
        Ok((place, self.horizon.dates().map(|date| Draft::new(&self.snapshot, date, points)).collect()))
    }
}

/// Checks that `sequence` puts every technician's appointments of a date in the order in which they start. Those that start
/// at the same moment have to be in the order of their IDs.
pub(super) fn in_one_order(appointments: &[Appointment]) -> Result<(), Problem> {
    let mut visits: Vec<&Appointment> = appointments.iter().collect();
    visits.sort_unstable_by_key(|visit| (&visit.technician_id, visit.service_date, visit.sequence));
    let mut days =
        visits.chunk_by(|one, next| (&one.technician_id, one.service_date) == (&next.technician_id, next.service_date));
    match days.find(|day| !day.is_sorted_by_key(|visit| (visit.planned_start, &visit.id))) {
        None => Ok(()),
        Some(day) => {
            let Appointment { technician_id: technician, service_date: date, .. } = day[0];
            let what = format!(
                "Technician-day {technician} on {date} has appointments whose sequence and plannedStart disagree"
            );
            Err(Problem::new(ErrorCode::IncompleteFacts, what))
        }
    }
}

/// An arrival window that the customer can choose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    /// The scheduler's ID for it.
    pub offer_id: String,
    /// The date.
    pub service_date: Date,
    /// When the technician would arrive.
    pub window: Window,
}

impl Offer {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["offerId", "serviceDate", "window"])?;
        Ok(Self {
            offer_id: object.id("offerId")?,
            service_date: object.required("serviceDate", Node::date)?,
            window: object.required("window", Window::read)?,
        })
    }
}

named! {
    /// What became of the second pass of a search, which finds better places than the first.
    pub enum Refinement {
        /// It has looked at everything.
        Complete = "COMPLETE",
        /// It was stopped, and the offers are the best that it had.
        Shortened = "SHORTENED",
        /// It never began, because there was no time for it or the client wants none.
        Skipped = "SKIPPED",
        /// It failed, and the offers are those of the first pass.
        Unavailable = "UNAVAILABLE",
        /// It could be left out, and other searches were waiting.
        Shed = "SHED",
    }
}

named! {
    /// What stopped the second pass of a search.
    pub enum RefinementStop {
        /// The time that it has when it could be left out.
        Cap = "CAP",
        /// The time of the whole search.
        Deadline = "DEADLINE",
    }
}

/// How long the passes of a search took.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageTimings {
    /// Milliseconds of the first pass.
    pub insertion_ms: i64,
    /// Milliseconds of the second pass with fetching its roads; `None` when it never began.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refinement_ms: Option<i64>,
}

impl StageTimings {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("stageTimings.", &["insertionMs", "refinementMs"])?;
        Ok(Self {
            insertion_ms: object.whole("insertionMs", 0..=i64::MAX)?,
            refinement_ms: object.optional_whole("refinementMs", 0..=i64::MAX)?,
        })
    }
}

/// The answer to a request for offers. Answers from before a field was in the contract do not have it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferSet {
    /// The scheduler's ID for the offers together.
    pub offer_set_id: String,
    /// The first moment when their slots are no longer held.
    pub expires_at: Instant,
    /// The offers by the start of their windows.
    pub offers: Vec<Offer>,
    /// Whether the search has looked at everything that the offers depend on.
    pub search_complete: bool,
    /// The technician-days on which nothing is offered.
    pub skipped_technician_days: Vec<SkippedTechnicianDay>,
    /// What became of the second pass.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refinement: Option<Refinement>,
    /// The dates on which a pass did not finish that the offers depend on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub incomplete_dates: Option<Vec<Date>>,
    /// What stopped the second pass, if something did.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refinement_stop: Option<RefinementStop>,
    /// How many windows the first pass found; `None` when it did not finish.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regular_windows_found: Option<i64>,
    /// How long the passes took.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage_timings: Option<StageTimings>,
}

impl OfferSet {
    fn check(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        let dates = self.incomplete_dates.as_deref().unwrap_or_default();
        if self.offers.len() > MOST_OFFERS.into() {
            Err(format!("At most {MOST_OFFERS} offers"))
        } else if let Some(twice) = self.offers.iter().find(|offer| !ids.insert(&offer.offer_id)) {
            Err(format!("Duplicate offer {}", twice.offer_id))
        } else if !dates.is_sorted_by(|one, next| one < next) {
            Err("incompleteDates must be ascending without repeats".into())
        } else if self.search_complete && !dates.is_empty() {
            Err("A complete search has no incompleteDates".into())
        } else if self.refinement_stop.is_some() && self.refinement != Some(Refinement::Shortened) {
            Err("refinementStop goes with SHORTENED".into())
        } else {
            Ok(())
        }
    }
}

impl Document for OfferSet {
    const STATUS: u16 = 201;

    fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["offerSetId", "expiresAt", "offers", "searchComplete", "skippedTechnicianDays"];
        let later = ["refinement", "incompleteDates", "refinementStop", "regularWindowsFound", "stageTimings"];
        let object = node.object("", &[known, later].concat())?;
        let set = Self {
            offer_set_id: object.id("offerSetId")?,
            expires_at: object.required("expiresAt", Node::instant)?,
            offers: object.list("offers", Offer::read)?,
            search_complete: object.required("searchComplete", Node::boolean)?,
            skipped_technician_days: object.list("skippedTechnicianDays", SkippedTechnicianDay::read)?,
            refinement: object.optional("refinement", Refinement::read)?,
            incomplete_dates: object
                .optional("incompleteDates", |dates| dates.list("incompleteDates", |date| date.date()))?,
            refinement_stop: object.optional("refinementStop", RefinementStop::read)?,
            regular_windows_found: object.optional_whole("regularWindowsFound", 0..=i32::MAX.into())?,
            stage_timings: object.optional("stageTimings", StageTimings::read)?,
        };
        set.check().map_err(|what| object.refuse(what))?;
        Ok(set)
    }
}
