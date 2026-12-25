//! Insertions: every place that one job could have in the routes of some days, and every start it could have there.
//!
//! A host draws them on a calendar while somebody holds the job over it. A call is therefore done within seconds or not at
//! all, and it never waits: not for a calculation, and not for its turn when enough others are at work.

use crate::answer::{ErrorCode, PlannedStop, Problem, Reply, SkippedTechnicianDay};
use crate::calculate::Failed;
use crate::draft::{Draft, Point, Road, Stop};
use crate::facts::{Address, Location, Snapshot, Window};
use crate::json::{self, Invalid, Node};
use crate::refused::Refused;
use crate::scheduler::{Scheduler, aside, in_time};
use crate::time::{Date, Instant};
use engine::cost::cents;
use engine::day::{Day, Span};
use engine::evaluate::timed;
use engine::problem::Problem as Tables;
use engine::timing::Timing;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::iter::successors;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// How long a call may take. A calendar has no use for a later answer.
const PATIENCE: Duration = Duration::from_secs(5);
/// The most technician-days of a request.
const MOST_DAYS: usize = 200;

/// The job that is looking for a place.
#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    /// The host's ID.
    pub id: String,
    /// The service it needs.
    pub service_id: String,
    /// How long it takes.
    pub duration_minutes: i64,
    /// Where.
    pub location: Location,
    /// The arrival window that its customer was promised; `None` when there was no promise yet.
    pub window: Option<Window>,
}

impl Job {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("job.", &["id", "serviceId", "durationMinutes", "location", "window"])?;
        Ok(Self {
            id: object.id("id")?,
            service_id: object.id("serviceId")?,
            duration_minutes: object.whole("durationMinutes", 1..=720)?,
            location: object.required("location", Location::read)?,
            window: object.optional("window", Window::read)?,
        })
    }
}

/// A request for every place that a job could have.
#[derive(Debug, Clone, PartialEq)]
pub struct InsertionRequest {
    /// The facts of one date or several, without the job.
    pub snapshot: Snapshot,
    /// The job.
    pub job: Job,
    /// How long the arrival windows are that the client promises, in whole hours.
    pub window_minutes: i64,
    /// How far apart two starts are.
    pub step_minutes: i64,
    /// Whether the answer has the timed visits of every route, and not only what the route uses.
    pub routes: bool,
}

impl InsertionRequest {
    /// Reads the body of a request.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(body: &str) -> Result<Self, Invalid> {
        json::read(body, |node| {
            let object = node.object("", &["snapshot", "job", "windowMinutes", "startStepMinutes", "routes"])?;
            let request = Self {
                snapshot: object.required("snapshot", Snapshot::read)?,
                job: object.required("job", Job::read)?,
                window_minutes: object.whole("windowMinutes", 60..=480)?,
                step_minutes: object.required("startStepMinutes", Node::whole)?,
                routes: object.required("routes", Node::boolean)?,
            };
            request.check().map_err(|what| object.refuse(what))?;
            Ok(request)
        })
    }

    fn check(&self) -> Result<(), String> {
        let (id, days) = (&self.job.id, &self.snapshot.technician_days);
        if self.window_minutes % 60 != 0 {
            Err("windowMinutes must be whole hours".into())
        } else if ![15, 30, 60].contains(&self.step_minutes) {
            Err("startStepMinutes must be 15, 30 or 60".into())
        } else if days.len() > MOST_DAYS {
            Err(format!("A route insertion covers at most {MOST_DAYS} technician-days"))
        } else if days.iter().any(|day| day.technician_id == *id) {
            Err(format!("job.id {id} is also a technician ID"))
        } else if self.snapshot.appointments.iter().any(|visit| visit.id == *id) {
            Err(format!("job.id {id} is already an appointment in the snapshot"))
        } else {
            Ok(())
        }
    }

    /// Where the job is.
    fn place(&self, points: &HashMap<Address, Point>) -> Result<Point, Problem> {
        self.job.location.point(points).ok_or_else(|| {
            let what = "No coordinates and no certain address match for job.location; send coordinates";
            Problem::new(ErrorCode::IncompleteFacts, what)
        })
    }

    /// The technician-days of each date.
    fn drafts(&self, points: &HashMap<Address, Point>) -> impl Iterator<Item = Draft<'_>> {
        let dates: BTreeSet<Date> = self.snapshot.technician_days.iter().map(|day| day.service_date).collect();
        dates.into_iter().map(|date| Draft::new(&self.snapshot, date, points))
    }
}

/// What a timed route uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    /// Minutes that are planned for driving.
    pub drive_minutes: i64,
    /// Road meters.
    pub meters: i64,
    /// Paid minutes.
    pub paid_minutes: i64,
    /// What it costs.
    pub cost_cents: i64,
    /// Seconds of late-arrival buffer.
    pub buffer_seconds: i64,
}

impl From<&Timing> for Totals {
    fn from(timing: &Timing) -> Self {
        Self {
            drive_minutes: timing.drive,
            meters: timing.meters,
            paid_minutes: timing.paid,
            cost_cents: cents(timing.cost),
            buffer_seconds: timing.buffer,
        }
    }
}

/// A road beside the job.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leg {
    /// How long the drive takes.
    pub seconds: i64,
    /// How far it is.
    pub meters: i64,
    /// The minutes that are planned for it.
    pub buffered_minutes: i64,
}

/// The roads of a gap.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Legs {
    /// To the job.
    pub to_job: Leg,
    /// And on from there.
    pub from_job: Leg,
    /// The one that is not driven any more; `None` on a day without visits, on which nobody drives.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaced: Option<Leg>,
    /// How much longer the route takes.
    pub added_seconds: i64,
    /// How much further it is.
    pub added_meters: i64,
    /// How many more minutes are planned for driving.
    pub added_buffered_minutes: i64,
}

impl Legs {
    fn new(to_job: Leg, from_job: Leg, replaced: Option<Leg>) -> Self {
        let added = |part: fn(&Leg) -> i64| part(&to_job) + part(&from_job) - replaced.as_ref().map_or(0, part);
        Self {
            to_job,
            from_job,
            replaced,
            added_seconds: added(|leg| leg.seconds),
            added_meters: added(|leg| leg.meters),
            added_buffered_minutes: added(|leg| leg.buffered_minutes),
        }
    }
}

/// A start with which the day holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    /// When the technician arrives and starts.
    pub planned_start: Instant,
    /// The arrival window that this would promise.
    pub window: Window,
    /// Whether that is the window the customer was promised; `None` when there was no promise yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keeps_window: Option<bool>,
    /// What the route uses with the job.
    pub timed: Totals,
    /// Its visits, with the job; `None` unless they were asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stops: Option<Vec<PlannedStop>>,
}

/// A place that the job could have in a route.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    /// The visit before it; `None` at the beginning of the day.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_appointment_id: Option<String>,
    /// The visit after it; `None` at the end of the day.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before_appointment_id: Option<String>,
    /// Whether there is a road for every drive.
    pub routable: bool,
    /// The roads, if there are.
    #[serde(flatten)]
    pub legs: Option<Legs>,
    /// The starts in order.
    pub starts: Vec<Start>,
}

/// The places that the job could have on a technician-day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertionDay {
    /// The technician.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// Whether the day holds without the job. If not, it has no start for the job either.
    pub holds_as_given: bool,
    /// Whether the technician may do the job's service. If not, there is no start either.
    pub qualified: bool,
    /// What the route uses without the job; `None` when it does not hold.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub as_given: Option<Totals>,
    /// Its visits without the job; `None` when it does not hold, and unless they were asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stops: Option<Vec<PlannedStop>>,
    /// The places in order, one more than there are visits.
    pub gaps: Vec<Gap>,
}

/// Every place that the job could have.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Insertions {
    /// The identity of the map that the roads are from.
    pub routing_identity: String,
    /// The technician-days by their date and then by technician.
    pub technician_days: Vec<InsertionDay>,
    /// The technician-days that were left out, in the same order.
    pub skipped_technician_days: Vec<SkippedTechnicianDay>,
}

impl Scheduler {
    /// Finds the places that a client's job could have.
    pub async fn insert(&self, body: &str) -> Reply {
        let request = match InsertionRequest::read(body) {
            Ok(request) => request,
            Err(invalid) => return Problem::from(invalid).into(),
        };
        let Ok(_turn) = self.insertions.try_acquire() else {
            return Problem::new(ErrorCode::Busy, "Route insertion capacity exhausted").into();
        };
        in_time(PATIENCE, self.find_places(request)).await
    }

    async fn find_places(&self, request: InsertionRequest) -> Result<Insertions, Refused> {
        let metro = self.metro(&request.snapshot)?;
        let points = self.locate(request.snapshot.addresses().chain(request.job.location.unknown())).await?;
        let place = request.place(&points)?;
        let mut drives = HashSet::new();
        for draft in request.drafts(&points) {
            drives.extend(draft.current_drives().chain(draft.drives_through(place)));
        }
        let found = self.between(metro, drives).await?;
        let map = found.map.clone();
        let days = aside(move |stop| insertions(&request, &points, |from, to| found.road(from, to), stop));
        let (technician_days, skipped_technician_days) = days.await??;
        Ok(Insertions { routing_identity: map, technician_days, skipped_technician_days })
    }
}

/// Every place that the job could have with these roads, and the technician-days that are left out. The addresses are at
/// these points. It ends early once it is told to `stop`, when nobody waits for the answer any more.
///
/// # Errors
/// When nobody knows where the job is, when the engine does not take a day, or when it is broken.
pub fn insertions(
    request: &InsertionRequest,
    points: &HashMap<Address, Point>,
    road: impl Fn(Point, Point) -> Option<Road>,
    stop: &AtomicBool,
) -> Result<(Vec<InsertionDay>, Vec<SkippedTechnicianDay>), Failed> {
    let place = request.place(points).map_err(Failed::Facts)?;
    let (mut days, mut skipped) = (Vec::new(), Vec::new());
    for draft in request.drafts(points) {
        let mut out = draft.skipped().to_vec();
        out.sort_by(|a, b| a.technician_id.cmp(&b.technician_id));
        skipped.append(&mut out);
        for own in draft.each().take_while(|_| !stop.load(Ordering::Relaxed)) {
            days.push(Trial::new(request, own, place, &road)?.gaps(place, &road)?);
        }
    }
    Ok((days, skipped))
}

/// A technician-day in which the job is tried.
struct Trial<'a> {
    request: &'a InsertionRequest,
    /// The technician-day alone, with the job as its last visit, which is in nobody's route.
    draft: Draft<'a>,
    day: Day,
    tables: Tables,
    /// The number of the job, which is also how many visits there are without it.
    job: usize,
}

impl<'a> Trial<'a> {
    fn new(
        request: &'a InsertionRequest,
        mut draft: Draft<'a>,
        place: Point,
        road: impl Fn(Point, Point) -> Option<Road>,
    ) -> Result<Self, Failed> {
        let Job { id, service_id, duration_minutes, .. } = &request.job;
        // It may come at any time of the shift, until one is tried.
        let window = draft.days().next().ok_or_else(|| Failed::Broken("a draft has no technician-day".into()))?.shift;
        let job = draft.add(Stop { id, service: service_id, minutes: *duration_minutes, window, point: place });
        let day = draft.day(road);
        let tables = Tables::new(&day).map_err(|refused| Failed::uncountable(&refused))?;
        Ok(Self { request, draft, day, tables, job })
    }

    fn gaps(mut self, place: Point, road: impl Fn(Point, Point) -> Option<Road>) -> Result<InsertionDay, Failed> {
        let given: Vec<usize> = (0..self.job).collect();
        let given = timed(&self.day, &self.tables, 0, &given)?;
        let qualified = self.tables.qualified(0, self.job);
        let mut gaps = Vec::with_capacity(self.job + 1);
        for position in 0..=self.job {
            let legs = self.legs(position, place, &road);
            let starts = match (&legs, &given) {
                (Some(legs), Some(given)) if qualified => self.starts(position, legs, given.timing.buffer)?,
                _ => Vec::new(),
            };
            let id = |visit: usize| self.draft.stops()[visit].id.to_owned();
            gaps.push(Gap {
                after_appointment_id: position.checked_sub(1).map(id),
                before_appointment_id: (position < self.job).then(|| id(position)),
                routable: legs.is_some(),
                legs,
                starts,
            });
        }
        let route = given.as_ref().filter(|_| self.request.routes).map(|given| self.draft.route(0, &given.route));
        Ok(InsertionDay {
            technician_id: self.day.technicians[0].id.clone(),
            service_date: self.draft.date(),
            holds_as_given: given.is_some(),
            qualified,
            as_given: given.map(|given| Totals::from(&given.timing)),
            stops: route.map(|route| route.stops),
            gaps,
        })
    }

    /// The roads of the gap before this position, or `None` when there is no road for one of its drives.
    fn legs(&self, position: usize, place: Point, road: impl Fn(Point, Point) -> Option<Road>) -> Option<Legs> {
        let (seat, stops) = self.draft.routes().next()?;
        let before = position.checked_sub(1).map_or(seat.start, |before| stops[before].point);
        let after = stops.get(position).map_or(seat.end, |after| after.point);
        let leg = |from, to| {
            let road = road(from, to)?;
            let buffered_minutes = self.request.snapshot.rates.drive_minutes(road);
            Some(Leg { seconds: road.seconds, meters: road.meters, buffered_minutes })
        };
        let replaced = if stops.is_empty() { None } else { Some(leg(before, after)?) };
        Some(Legs::new(leg(before, place)?, leg(place, after)?, replaced))
    }

    /// Tries every start in the gap before this position. The day may use this much late-arrival buffer, which is what it
    /// uses without the job.
    fn starts(&mut self, position: usize, legs: &Legs, buffer: i64) -> Result<Vec<Start>, Failed> {
        let request = self.request;
        let (stops, shift) = (self.draft.stops(), self.draft.stops()[self.job].window);
        // No timing is earlier or later than this. Whether there is one for a start in between is tried.
        let before = position.checked_sub(1).map(|before| stops[before]);
        let ready = before.map_or(shift.start, |stop| stop.window.start.max(shift.start).minutes_after(stop.minutes));
        let earliest = ready.minutes_after(legs.to_job.buffered_minutes);
        let due = if position < self.job { stops[position].window.end.min(shift.end) } else { shift.end };
        let latest = due.minutes_after(-(legs.from_job.buffered_minutes + request.job.duration_minutes));
        let marks = successors(Some(request.snapshot.time_zone.full_hour(earliest)), |mark| {
            Some(mark.minutes_after(request.step_minutes))
        });
        let order: Vec<usize> = (0..position).chain([self.job]).chain(position..self.job).collect();
        let mut starts = Vec::new();
        for start in marks.skip_while(|mark| *mark < earliest).take_while(|mark| *mark <= latest) {
            let Some((window, keeps_window)) = self.promise(start) else { continue };
            let second = self.draft.second(start);
            self.day.visits[self.job].window = Span { start: second, end: second + 1 };
            self.tables.hold(self.job, second);
            let Some(found) = timed(&self.day, &self.tables, 0, &order)? else { continue };
            if found.timing.buffer > buffer {
                continue;
            }
            let stops = request.routes.then(|| {
                let mut stops = self.draft.route(0, &found.route).stops;
                stops[position].arrival_buffer_start = self.draft.buffer_start(window);
                stops
            });
            starts.push(Start {
                planned_start: start,
                window,
                keeps_window,
                timed: Totals::from(&found.timing),
                stops,
            });
        }
        Ok(starts)
    }

    /// The arrival window that a start would promise, and whether it is the one that the customer was promised: that one if
    /// the start lies in it, and else one of the client's that opens on the full hour. `None` when the start would lie in
    /// the window's late-arrival buffer.
    fn promise(&self, start: Instant) -> Option<(Window, Option<bool>)> {
        let InsertionRequest { snapshot, job, window_minutes, .. } = self.request;
        let kept = job.window.filter(|promised| (promised.start..promised.end).contains(&start));
        let window = kept.unwrap_or_else(|| {
            let opens = snapshot.time_zone.full_hour(start);
            Window { start: opens, end: opens.minutes_after(*window_minutes) }
        });
        let late = self.draft.buffer_start(window).is_some_and(|buffer| start >= buffer);
        (!late).then(|| (window, job.window.map(|_| kept.is_some())))
    }
}
