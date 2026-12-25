//! Evaluations: the routes of a date, timed in the order they have. Nothing is planned and nothing is kept, so a host can
//! see what a change to its own facts would do before it makes the change.

use crate::answer::{PlannedRoute, Problem, Reply, SkippedTechnicianDay};
use crate::calculate::Failed;
use crate::draft::{Draft, Point, Road};
use crate::facts::{Address, Snapshot};
use crate::json::{self, Invalid, Node, named};
use crate::refused::Refused;
use crate::scheduler::{Scheduler, aside, in_time};
use crate::time::{Date, Instant};
use engine::checker::{Used, cents};
use engine::diagnosis::uses;
use engine::evaluate::{Timed, Unheld, kept, timed};
use engine::problem::Problem as Tables;
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;

/// How long an evaluation may take, with finding places and roads.
const PATIENCE: Duration = Duration::from_secs(20);
/// The most overtime that the contract has a number for.
const MOST_OVERTIME: i64 = 1440;

/// A request to time or to [draw](crate::geometry) the routes of a date as they are.
#[derive(Debug, Clone, PartialEq)]
pub struct EvaluationRequest {
    /// The date of every technician-day.
    pub date: Date,
    /// The facts.
    pub snapshot: Snapshot,
    /// Whether every visit keeps the start it has, so that only the lunch is still to be placed.
    pub keep_starts: bool,
}

impl EvaluationRequest {
    /// Reads the body of a request.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(body: &str) -> Result<Self, Invalid> {
        json::read(body, |node| {
            let object = node.object("", &["serviceDate", "snapshot", "keepPlannedStarts"])?;
            let request = Self {
                date: object.required("serviceDate", Node::date)?,
                snapshot: object.required("snapshot", Snapshot::read)?,
                keep_starts: object.optional("keepPlannedStarts", Node::boolean)?.unwrap_or(false),
            };
            request.snapshot.only_on(request.date).map_err(|what| object.refuse(what))?;
            Ok(request)
        })
    }
}

named! {
    /// Why a technician-day does not hold at the starts that its visits have.
    pub enum UnheldReason {
        /// It would hold without the lunch.
        NoRoomForLunch = "NO_ROOM_FOR_LUNCH",
        /// A start is outside its window or out of reach, or the day leaves the working hours or the paid limit.
        PlannedStartsNotKept = "PLANNED_STARTS_NOT_KEPT",
        /// The technician may not do one of the services.
        NotQualified = "NOT_QUALIFIED",
    }
}

impl From<Unheld> for UnheldReason {
    fn from(why: Unheld) -> Self {
        match why {
            Unheld::NoRoomForLunch => Self::NoRoomForLunch,
            Unheld::StartsNotKept => Self::PlannedStartsNotKept,
            Unheld::NotQualified => Self::NotQualified,
        }
    }
}

/// A technician-day that does not hold at the starts that its visits have.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnheldTechnicianDay {
    /// The technician.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// Why.
    pub reason: UnheldReason,
}

/// The timed routes of a date.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evaluation {
    /// Whether every technician-day holds.
    pub feasible: bool,
    /// The routes. When the visits keep their starts these are the ones that hold, and otherwise all or none.
    pub routes: Vec<PlannedRoute>,
    /// The technician-days that were not timed.
    pub skipped_technician_days: Vec<SkippedTechnicianDay>,
    /// What the routes cost. For a day that does not hold it is only a hint.
    pub cost_cents: i64,
    /// The overtime of a day that does not hold, as a hint as well. A day that holds has none.
    pub overtime_minutes: i64,
    /// How many visits are within their late-arrival buffer; `None` when the client has none or a day does not hold.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stops_inside_buffer: Option<i64>,
    /// The technician-days that do not hold; `None` unless the visits keep their starts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unheld_technician_days: Option<Vec<UnheldTechnicianDay>>,
}

impl Scheduler {
    /// Times the routes of a client.
    pub async fn evaluate(&self, body: &str) -> Reply {
        match EvaluationRequest::read(body) {
            Ok(request) => in_time(PATIENCE, self.time(request)).await,
            Err(invalid) => Problem::from(invalid).into(),
        }
    }

    async fn time(&self, request: EvaluationRequest) -> Result<Evaluation, Refused> {
        let metro = self.metro(&request.snapshot)?;
        let points = self.locate(request.snapshot.addresses()).await?;
        let drives = Draft::new(&request.snapshot, request.date, &points).current_drives().collect();
        let found = self.between(metro, drives).await?;
        Ok(aside(move |_| evaluate(&request, &points, |from, to| found.road(from, to))).await??)
    }
}

/// Times the routes of a request with these roads. Its addresses are at these points.
///
/// # Errors
/// When the engine does not take a day, or is broken.
pub fn evaluate(
    request: &EvaluationRequest,
    points: &HashMap<Address, Point>,
    road: impl Fn(Point, Point) -> Option<Road>,
) -> Result<Evaluation, Failed> {
    let EvaluationRequest { date, snapshot, keep_starts } = request;
    let draft = Draft::new(snapshot, *date, points);
    let planned: HashMap<&str, Instant> =
        snapshot.appointments.iter().map(|visit| (visit.id.as_str(), visit.planned_start)).collect();
    let (mut feasible, mut used) = (true, Used::default());
    let (mut routes, mut unheld) = (Vec::new(), Vec::new());
    for own in draft.each() {
        let day = own.day(&road);
        let tables = Tables::new(&day).map_err(|refused| Failed::uncountable(&refused))?;
        let visits: Vec<usize> = (0..own.stops().len()).collect();
        let found = if *keep_starts {
            let starts: Vec<i64> = own.stops().iter().map(|stop| own.second(planned[stop.id])).collect();
            kept(&day, &tables, 0, &visits, &starts)?.map_err(Some)
        } else {
            timed(&day, &tables, 0, &visits)?.ok_or(None)
        };
        match found {
            Ok(Timed { timing, route }) => {
                used += Used::from(&timing);
                let mut route = own.route(&day, 0, &route);
                for (stop, answer) in own.stops().iter().zip(&mut route.stops).filter(|_| *keep_starts) {
                    // The engine knows a start to the second, and the host may know it better.
                    answer.planned_start = planned[stop.id];
                    answer.planned_end = answer.planned_start.minutes_after(stop.minutes);
                }
                routes.push(route);
            }
            Err(why) => {
                feasible = false;
                // A route that no road leads along uses nothing that could be told.
                used += uses(&day, &tables, 0).unwrap_or_default();
                unheld.extend(why.map(|why| UnheldTechnicianDay {
                    technician_id: day.technicians[0].id.clone(),
                    service_date: *date,
                    reason: why.into(),
                }));
            }
        }
    }
    if !feasible && !keep_starts {
        routes.clear();
    }
    Ok(Evaluation {
        feasible,
        skipped_technician_days: draft.skipped().to_vec(),
        cost_cents: cents(&draft.rates(), &used),
        overtime_minutes: used.overtime.min(MOST_OVERTIME),
        stops_inside_buffer: draft.inside_buffer(&routes).filter(|_| feasible),
        unheld_technician_days: keep_starts.then_some(unheld),
        routes,
    })
}
