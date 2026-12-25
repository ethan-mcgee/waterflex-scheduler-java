//! From a request to the engine's day, and from the engine's plan to the answer.

use crate::answer::{Decision, PlannedLunch, PlannedRoute, PlannedStop, Proposal, SkipReason, SkippedTechnicianDay};
use crate::decimal::Decimal;
use crate::facts::{self, Address, Appointment, Location, Lunch, LunchOrder, TechnicianDay, Window};
use crate::request::Request;
use crate::time::Instant;
use engine::checker::Plan;
use engine::day::{self, Day, Leg, Span};
use std::collections::HashSet;
use std::fmt;

/// The furthest from the day itself that time off is told to the engine, in seconds: nine years.
const HORIZON: i64 = 9 * 365 * 86_400;

/// A place on the map in units of 0.00001 degrees, which is how finely roads are looked up and kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Point {
    lat: i32,
    lng: i32,
}

impl Point {
    /// The point at these degrees north and east.
    #[must_use]
    pub fn new(lat: f64, lng: f64) -> Self {
        Self { lat: rounded(lat), lng: rounded(lng) }
    }

    /// The degrees north and east.
    #[must_use]
    pub fn degrees(self) -> (f64, f64) {
        (f64::from(self.lat) / 1e5, f64::from(self.lng) / 1e5)
    }
}

impl fmt::Display for Point {
    /// As roads are kept: `41.24050,-96.01020`.
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        let mut degrees = |units: i32, end: &str| {
            let sign = if units < 0 { "-" } else { "" };
            write!(formatter, "{sign}{}.{:05}{end}", units.abs() / 100_000, units.abs() % 100_000)
        };
        degrees(self.lat, ",")?;
        degrees(self.lng, "")
    }
}

/// Degrees in units of 0.00001. A half is rounded away from 0 as the number is written in decimals, not as it is stored,
/// because the Java scheduler keeps its roads under numbers rounded like that.
fn rounded(degrees: f64) -> i32 {
    let text = degrees.abs().to_string();
    let (whole, fraction) = text.split_once('.').unwrap_or((&text, ""));
    let digits = whole.bytes().chain(fraction.bytes().chain(std::iter::repeat(b'0')).take(6));
    let units = (digits.fold(0, |units, digit| units * 10 + i32::from(digit - b'0')) + 5) / 10;
    if degrees < 0.0 { -units } else { units }
}

/// A road from one point to another, as the map has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Road {
    /// How long the drive takes.
    pub seconds: i64,
    /// How far it is.
    pub meters: i64,
}

impl Road {
    /// The road that is this long, unless a number is missing or below 0.
    #[must_use]
    pub fn new(seconds: Option<i32>, meters: Option<i32>) -> Option<Self> {
        let length = |number: Option<i32>| number.filter(|number| *number >= 0).map(i64::from);
        Some(Self { seconds: length(seconds)?, meters: length(meters)? })
    }
}

/// A technician whose every place is known.
#[derive(Debug)]
struct Seat<'a> {
    day: &'a TechnicianDay,
    services: &'a [String],
    start: Point,
    end: Point,
}

/// A request's facts in the engine's order: technicians by their ID, and each one's visits in the current order.
#[derive(Debug)]
pub struct Draft<'a> {
    request: &'a Request,
    technicians: Vec<Seat<'a>>,
    visits: Vec<(&'a Appointment, Point)>,
    skipped: Vec<SkippedTechnicianDay>,
}

impl<'a> Draft<'a> {
    /// Takes the technician-days whose every place is known. The others stay as they are, and the answer says so. `find`
    /// tells where an address is and is asked only about places without coordinates.
    #[must_use]
    pub fn new(request: &'a Request, find: impl Fn(&Address) -> Option<Point>) -> Self {
        let snapshot = &request.snapshot;
        let locate = |place: &Location| {
            let known = place.lat.zip(place.lng).map(|(lat, lng)| Point::new(lat, lng));
            known.or_else(|| place.address.as_ref().and_then(&find))
        };
        let mut draft = Self { request, technicians: Vec::new(), visits: Vec::new(), skipped: Vec::new() };
        for day in &snapshot.technician_days {
            let own = snapshot.appointments.iter().filter(|visit| visit.technician_id == day.technician_id);
            let own: Vec<(&Appointment, Option<Point>)> = own.map(|visit| (visit, locate(&visit.location))).collect();
            let (start, end) = (locate(&day.start), locate(&day.end));
            let mut unknown = Vec::new();
            unknown.extend(start.is_none().then(|| "start location".to_owned()));
            unknown.extend(end.is_none().then(|| "end location".to_owned()));
            unknown
                .extend(own.iter().filter(|own| own.1.is_none()).map(|(visit, _)| format!("appointment {}", visit.id)));
            if let (Some(start), Some(end), true) = (start, end, unknown.is_empty()) {
                let who = snapshot.technicians.iter().find(|technician| technician.id == day.technician_id);
                let services = who.map_or(&[][..], |technician| &technician.qualifications);
                draft.technicians.push(Seat { day, services, start, end });
                draft.visits.extend(own.into_iter().filter_map(|(visit, point)| Some((visit, point?))));
            } else {
                draft.skipped.push(SkippedTechnicianDay {
                    technician_id: day.technician_id.clone(),
                    service_date: day.service_date,
                    reason: SkipReason::LocationUnresolved,
                    message: format!(
                        "No coordinates and no certain address match for {}; send coordinates to include this technician-day",
                        unknown.join(", ")
                    ),
                });
            }
        }
        draft.technicians.sort_by_key(|seat| &seat.day.technician_id);
        draft.visits.sort_by_key(|(visit, _)| (&visit.technician_id, visit.sequence));
        draft
    }

    /// The request.
    #[must_use]
    pub fn request(&self) -> &'a Request {
        self.request
    }

    /// The technician-days in the engine's order.
    pub fn days(&self) -> impl ExactSizeIterator<Item = &'a TechnicianDay> {
        self.technicians.iter().map(|seat| seat.day)
    }

    /// Whether there is no visit to plan.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.visits.is_empty()
    }

    /// The position of a technician, unless their day was skipped.
    #[must_use]
    pub fn position(&self, technician: &str) -> Option<usize> {
        self.technicians.iter().position(|seat| seat.day.technician_id == technician)
    }

    /// Every drive that a plan of the day could have, each pair of points once.
    #[must_use]
    pub fn drives(&self) -> HashSet<(Point, Point)> {
        let visits = || self.visits.iter().map(|&(_, point)| point);
        let ends = self
            .technicians
            .iter()
            .flat_map(|seat| visits().flat_map(|visit| [(seat.start, visit), (visit, seat.end)]));
        let between = self.visits.iter().enumerate().flat_map(|(from, &(_, origin))| {
            visits().enumerate().filter(move |&(to, _)| from != to).map(move |(_, visit)| (origin, visit))
        });
        ends.chain(between).collect()
    }

    /// The engine's day with these roads. `road` tells the road for each of the [drives](Self::drives), or that there is
    /// none.
    #[must_use]
    pub fn day(&self, road: impl Fn(Point, Point) -> Option<Road>) -> Day {
        let rates = &self.request.snapshot.rates;
        // What the engine cannot hold becomes a number that it refuses.
        let units = |rate: &Decimal| rate.ten_thousandths().unwrap_or(i64::MAX);
        let small = |number: i64| u32::try_from(number).unwrap_or(u32::MAX);
        let leg = |from, to| {
            road(from, to).map(|road| Leg {
                minutes: small(
                    rates.travel_buffer_pct.longer_minutes(road.seconds).saturating_add(rates.travel_buffer_minutes),
                ),
                meters: small(road.meters),
            })
        };
        let places = self.technicians.iter().map(|seat| seat.start).chain(self.visits.iter().map(|&(_, point)| point));
        let onward = places.enumerate().map(|(row, from)| {
            let same = row.checked_sub(self.technicians.len());
            let visits = self.visits.iter().enumerate();
            visits.map(|(to, &(_, point))| if same == Some(to) { None } else { leg(from, point) }).collect()
        });
        let homeward =
            self.visits.iter().map(|&(_, from)| self.technicians.iter().map(|seat| leg(from, seat.end)).collect());
        Day {
            version: day::VERSION,
            name: self.request.request_id.clone(),
            rates: day::Rates {
                regular_hourly: units(&rates.regular_hourly),
                overtime_hourly: units(&rates.overtime_hourly),
                mileage_per_mile: units(&rates.mileage_per_mile),
            },
            arrival_buffer: self.buffer(),
            technicians: self.technicians.iter().map(|seat| self.technician(seat)).collect(),
            visits: self.visits.iter().map(|&(visit, _)| self.visit(visit)).collect(),
            onward: onward.collect(),
            homeward: homeward.collect(),
        }
    }

    fn technician(&self, seat: &Seat) -> day::Technician {
        let day = seat.day;
        let own = self.visits.iter().enumerate().filter(|(_, (visit, _))| visit.technician_id == day.technician_id);
        day::Technician {
            id: day.technician_id.clone(),
            shift: self.inside(day.shift.start, day.shift.end),
            max_paid_minutes: day.max_paid_minutes,
            max_overtime_minutes: 0,
            services: seat.services.to_vec(),
            absences: day.absences.iter().map(|absence| self.off(absence)).collect(),
            lunch: day.lunch.map(|Lunch { earliest_start, latest_end, duration_minutes, order }| day::Lunch {
                window: self.inside(earliest_start, latest_end),
                minutes: duration_minutes,
                order: match order {
                    LunchOrder::LunchThenDrive => day::LunchOrder::LunchThenDrive,
                    LunchOrder::DriveThenLunch => day::LunchOrder::DriveThenLunch,
                },
            }),
            route: own.map(|(index, _)| index).collect(),
            locked: 0,
            regular_minutes: None,
            capacity: None,
        }
    }

    fn visit(&self, visit: &Appointment) -> day::Visit {
        day::Visit {
            id: visit.id.clone(),
            service: visit.service_id.clone(),
            minutes: visit.duration_minutes,
            // The end is the first moment that is too late, so the second it lies in is still a second to arrive in.
            window: Span {
                start: visit.window.start.ceil() - self.origin(),
                end: visit.window.end.ceil() - self.origin(),
            },
            prize: None,
            load: None,
            starts_with: None,
        }
    }

    /// The engine counts seconds from here.
    fn origin(&self) -> i64 {
        self.request.date().second()
    }

    /// The whole seconds within a shift or a lunch, both of which may last until their end.
    fn inside(&self, start: Instant, end: Instant) -> Span {
        Span { start: start.ceil() - self.origin(), end: end.floor() - self.origin() }
    }

    /// The whole seconds that time off touches. It may have begun long ago or have no end in sight, so it is cut to the
    /// years around the day.
    #[must_use]
    pub fn off(&self, absence: &Window) -> Span {
        Span {
            start: (absence.start.floor() - self.origin()).clamp(-HORIZON, HORIZON - 1),
            end: (absence.end.ceil() - self.origin()).clamp(1 - HORIZON, HORIZON),
        }
    }

    /// The client's late-arrival buffer, unless it is none.
    fn buffer(&self) -> Option<day::ArrivalBuffer> {
        let facts::ArrivalBuffer { percent, min_minutes, max_minutes } = self.request.snapshot.rates.arrival_buffer?;
        (max_minutes > 0).then_some(day::ArrivalBuffer { percent, min_minutes, max_minutes })
    }

    /// The answer with this plan's routes.
    #[must_use]
    pub fn proposal(&self, id: String, decision: Decision, reason: &str, plan: &Plan, bound: Option<i64>) -> Proposal {
        let routes: Vec<PlannedRoute> =
            self.technicians.iter().zip(&plan.routes).map(|(seat, route)| self.route(seat, route)).collect();
        let inside = routes.iter().flat_map(|route| &route.stops).filter(|stop| stop.inside_buffer()).count();
        Proposal {
            proposal_id: id,
            input_revision: self.request.revision(),
            decision,
            reason: reason.into(),
            routes,
            unresolved_appointment_ids: plan.unassigned.iter().map(|&visit| self.visits[visit].0.id.clone()).collect(),
            skipped_technician_days: self.skipped.clone(),
            cost_cents: plan.cost_cents,
            overtime_minutes: plan.overtime_minutes,
            stops_inside_buffer: self.buffer().and(i64::try_from(inside).ok()),
            cost_lower_bound_cents: bound,
        }
    }

    fn route(&self, seat: &Seat, route: &engine::checker::PlannedRoute) -> PlannedRoute {
        let at = |second: i64| Instant::at(self.origin() + second);
        let buffer_start = |window: Window| {
            let minutes = self.buffer()?.minutes(window.end.minutes_since(window.start));
            Some(window.end.minutes_before(minutes))
        };
        let visits = route.trips.iter().flat_map(|trip| trip.visits.iter().zip(&trip.arrivals));
        let stops = visits.zip(0..).map(|((&visit, &arrival), sequence)| {
            let visit = self.visits[visit].0;
            PlannedStop {
                appointment_id: visit.id.clone(),
                sequence,
                planned_start: at(arrival),
                planned_end: at(arrival + visit.duration_minutes * 60),
                arrival_buffer_start: buffer_start(visit.window),
            }
        });
        let lunch = seat.day.lunch.zip(route.lunch);
        PlannedRoute {
            technician_id: seat.day.technician_id.clone(),
            service_date: seat.day.service_date,
            stops: stops.collect(),
            lunch: lunch
                .map(|(rule, start)| PlannedLunch { start: at(start), end: at(start + rule.duration_minutes * 60) }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_point_is_rounded_as_the_java_scheduler_does() {
        for (lat, lng, text) in [
            (41.2405, -96.0102, "41.24050,-96.01020"),
            // Stored as a little less than its decimal form, which ends in a half.
            (41.240_505, -96.010_205, "41.24051,-96.01021"),
            (1.000_005, -0.000_005, "1.00001,-0.00001"),
            (41.240_504_999, 90.0, "41.24050,90.00000"),
            (-90.0, 180.0, "-90.00000,180.00000"),
            (0.0, -0.1, "0.00000,-0.10000"),
            (1e-7, 9.999_999, "0.00000,10.00000"),
        ] {
            assert_eq!(Point::new(lat, lng).to_string(), text);
        }
    }
}
