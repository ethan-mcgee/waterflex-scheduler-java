//! Drawings: the routes of a date as lines on roads, in the order they have. Nothing is planned and nothing is kept.

use crate::answer::{ErrorCode, Problem, Reply, SkippedTechnicianDay};
use crate::context::{Phase, Timer};
use crate::draft::{Draft, Point, Seat, Stop};
use crate::evaluate::EvaluationRequest;
use crate::facts::{Address, Appointment, TechnicianDay};
use crate::http::Unanswered;
use crate::json::named;
use crate::refused::Refused;
use crate::roads::{Drawn, Metro};
use crate::scheduler::{Scheduler, in_time, unrouted};
use crate::time::Date;
use axum::http::StatusCode;
use futures_util::future::try_join_all;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

/// How long a drawing may take, with finding places.
const PATIENCE: Duration = Duration::from_secs(20);

named! {
    /// Who said where a visit is.
    pub enum Source {
        /// The host.
        Host = "HOST",
        /// The scheduler, which has looked the address up.
        Nominatim = "NOMINATIM",
    }
}

/// A visit on the map.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocatedStop {
    /// The appointment.
    pub appointment_id: String,
    /// Its place in the technician's order, as the host counts.
    pub sequence: i64,
    /// Degrees north.
    pub lat: f64,
    /// Degrees east.
    pub lng: f64,
    /// Who said so.
    pub source: Source,
}

/// The line from one place of a route to the next.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leg {
    /// How many times off are over when the technician drives here. Each stretch between two begins at the start point and
    /// ends at the end point.
    pub segment: usize,
    /// Its place in the stretch, from 0.
    pub leg_index: usize,
    /// How long the drive takes.
    pub seconds: i64,
    /// How far it is.
    pub meters: i64,
    /// The line, in degrees east and north.
    pub coordinates: Vec<[f64; 2]>,
}

/// The drawn day of a technician.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    /// The technician.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// The visits in order.
    pub stops: Vec<LocatedStop>,
    /// The lines in order; none on a day without visits.
    pub legs: Vec<Leg>,
}

/// The drawn routes of a date.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Drawing {
    /// The identity of the map that they are drawn on.
    pub routing_identity: String,
    /// The routes.
    pub routes: Vec<Route>,
    /// The technician-days that were not drawn.
    pub skipped_technician_days: Vec<SkippedTechnicianDay>,
}

/// A technician-day that is about to be drawn.
#[derive(Debug, Clone, PartialEq)]
pub struct Sketch {
    /// The route, still without its lines.
    route: Route,
    /// The points of each stretch between two times off, for those with a visit.
    paths: BTreeMap<usize, Vec<Point>>,
}

impl Sketch {
    fn new(seat: &Seat, stops: &[Stop], visits: &HashMap<&str, &Appointment>) -> Result<Self, Problem> {
        let mut paths = BTreeMap::new();
        let mut located = Vec::with_capacity(stops.len());
        for stop in stops {
            let visit = visits[stop.id];
            paths.entry(segment(seat.day, visit)?).or_insert_with(|| vec![seat.start]).push(stop.point);
            let known = visit.location.degrees();
            let (lat, lng) = known.unwrap_or_else(|| stop.point.degrees());
            located.push(LocatedStop {
                appointment_id: visit.id.clone(),
                sequence: visit.sequence,
                lat,
                lng,
                source: if known.is_some() { Source::Host } else { Source::Nominatim },
            });
        }
        paths.values_mut().for_each(|path| path.push(seat.end));
        let TechnicianDay { technician_id, service_date, .. } = seat.day;
        let route = Route {
            technician_id: technician_id.clone(),
            service_date: *service_date,
            stops: located,
            legs: Vec::new(),
        };
        Ok(Self { route, paths })
    }

    /// The paths to draw, each from the start point to the end point.
    pub fn paths(&self) -> impl Iterator<Item = &[Point]> {
        self.paths.values().map(Vec::as_slice)
    }

    /// The route with the roads along each of its paths.
    #[must_use]
    pub fn drawn(self, roads: Vec<Vec<Drawn>>) -> Route {
        let legs = self.paths.into_keys().zip(roads).flat_map(|(segment, roads)| {
            roads.into_iter().enumerate().map(move |(leg_index, Drawn { road, line })| Leg {
                segment,
                leg_index,
                seconds: road.seconds,
                meters: road.meters,
                coordinates: line,
            })
        });
        Route { legs: legs.collect(), ..self.route }
    }
}

/// How many times off are over when a visit is planned to start.
fn segment(day: &TechnicianDay, visit: &Appointment) -> Result<usize, Problem> {
    if day.absences.iter().any(|off| (off.start..off.end).contains(&visit.planned_start)) {
        let what = format!("Appointment {} starts during an absence of {}", visit.id, day.technician_id);
        return Err(Problem::new(ErrorCode::IncompleteFacts, what));
    }
    Ok(day.absences.iter().filter(|off| off.end <= visit.planned_start).count())
}

/// What there is to draw for a request, whose addresses are at these points, and the technician-days that are left out.
///
/// # Errors
/// When a visit is planned to start while its technician is off.
pub fn sketches(
    EvaluationRequest { date, snapshot, .. }: &EvaluationRequest,
    points: &HashMap<Address, Point>,
) -> Result<(Vec<Sketch>, Vec<SkippedTechnicianDay>), Problem> {
    let draft = Draft::new(snapshot, *date, points);
    let visits = snapshot.appointments.iter().map(|visit| (visit.id.as_str(), visit)).collect();
    let sketches = draft.routes().map(|(seat, stops)| Sketch::new(seat, stops, &visits)).collect::<Result<_, _>>()?;
    Ok((sketches, draft.skipped().to_vec()))
}

impl Scheduler {
    /// Draws the routes of a client.
    pub async fn draw(&self, body: &str) -> Reply {
        match EvaluationRequest::read(body) {
            Ok(request) => in_time(PATIENCE, self.drawing(&request)).await,
            Err(invalid) => Problem::from(invalid).into(),
        }
    }

    async fn drawing(&self, request: &EvaluationRequest) -> Result<Drawing, Refused> {
        let metro = self.metro(&request.snapshot)?;
        let points = self.locate(request.snapshot.addresses()).await?;
        let (sketches, skipped) = sketches(request, &points)?;
        let _timer = Timer::start(Phase::Routing);
        let map = self.roads.map(metro).await.map_err(|why| unrouted(&why))?;
        let routes = try_join_all(sketches.into_iter().map(|sketch| self.trace(metro, &map, sketch))).await?;
        Ok(Drawing { routing_identity: map, routes, skipped_technician_days: skipped })
    }

    /// Draws a technician-day on this map.
    async fn trace(&self, metro: &Metro, map: &str, sketch: Sketch) -> Result<Route, Refused> {
        let roads = try_join_all(sketch.paths().map(|path| self.roads.along(metro, map, path))).await;
        let roads = roads.map_err(|why| match why {
            Unanswered::Refused(StatusCode::UNPROCESSABLE_ENTITY) => {
                let Route { technician_id: who, service_date: date, .. } = &sketch.route;
                let what = format!("No road connects the places of {who} on {date}; check where they are");
                Problem::new(ErrorCode::IncompleteFacts, what).into()
            }
            why => unrouted(&why),
        })?;
        Ok(sketch.drawn(roads))
    }
}
