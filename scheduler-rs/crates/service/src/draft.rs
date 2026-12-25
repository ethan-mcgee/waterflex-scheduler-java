//! From the facts of a date to the engine's day, and from the engine's routes to the answer.

use crate::answer::{
    Decision, Load, PlannedLunch, PlannedRoute, PlannedStop, Proposal, SkipReason, SkippedTechnicianDay,
};
use crate::decimal::Decimal;
use crate::facts::{self, Address, Appointment, Lunch, LunchOrder, Rates, Snapshot, TechnicianDay, Window};
use crate::request::Request;
use crate::store::Drive;
use crate::time::{Date, Instant};
use engine::checker::Plan;
use engine::day::{self, Day, Leg, Span};
use engine::problem::capacity;
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::ops::Range;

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

/// A visit whose place is known.
#[derive(Debug, Clone, Copy)]
pub struct Stop<'a> {
    /// The host's ID.
    pub id: &'a str,
    /// The service it needs.
    pub service: &'a str,
    /// How long the job takes.
    pub minutes: i64,
    /// When the technician has to arrive.
    pub window: Window,
    /// Where.
    pub point: Point,
}

/// A technician-day whose every place is known.
#[derive(Debug, Clone)]
pub struct Seat<'a> {
    /// The facts of the day.
    pub day: &'a TechnicianDay,
    /// Where the technician leaves from.
    pub start: Point,
    /// Where the technician goes in the end.
    pub end: Point,
    services: &'a [String],
    /// Its visits among all of the draft, in the current order.
    route: Range<usize>,
}

/// The facts of one date in the engine's order: technicians by their ID, and each one's visits in the current order.
#[derive(Debug, Clone)]
pub struct Draft<'a> {
    rates: &'a Rates,
    date: Date,
    seats: Vec<Seat<'a>>,
    stops: Vec<Stop<'a>>,
    skipped: Vec<SkippedTechnicianDay>,
}

impl<'a> Draft<'a> {
    /// Takes the technician-days of this date whose every place is known, by its coordinates or because its address is one
    /// of these. The others stay as they are, and the answer says so.
    #[must_use]
    pub fn new(snapshot: &'a Snapshot, date: Date, known: &HashMap<Address, Point>) -> Self {
        let mut booked: HashMap<&str, Vec<&Appointment>> = HashMap::new();
        for visit in snapshot.appointments.iter().filter(|visit| visit.service_date == date) {
            booked.entry(&visit.technician_id).or_default().push(visit);
        }
        let (mut located, mut skipped) = (Vec::new(), Vec::new());
        for day in snapshot.technician_days.iter().filter(|day| day.service_date == date) {
            let own = booked.remove(day.technician_id.as_str()).unwrap_or_default();
            let (start, end) = (day.start.point(known), day.end.point(known));
            let mut unknown = Vec::new();
            unknown.extend(start.is_none().then(|| "start location".to_owned()));
            unknown.extend(end.is_none().then(|| "end location".to_owned()));
            let mut stops = Vec::with_capacity(own.len());
            for visit in own {
                let Appointment { id, service_id: service, duration_minutes: minutes, window, .. } = visit;
                match visit.location.point(known) {
                    Some(point) => {
                        stops.push((visit.sequence, Stop { id, service, minutes: *minutes, window: *window, point }));
                    }
                    None => unknown.push(format!("appointment {id}")),
                }
            }
            stops.sort_by_key(|&(sequence, _)| sequence);
            if let (Some(start), Some(end), true) = (start, end, unknown.is_empty()) {
                let who = snapshot.technicians.iter().find(|technician| technician.id == day.technician_id);
                let services = who.map_or(&[][..], |technician| &technician.qualifications);
                located.push((Seat { day, services, start, end, route: 0..0 }, stops));
            } else {
                skipped.push(SkippedTechnicianDay {
                    technician_id: day.technician_id.clone(),
                    service_date: date,
                    reason: SkipReason::LocationUnresolved,
                    message: format!(
                        "No coordinates and no certain address match for {}; send coordinates to include this technician-day",
                        unknown.join(", ")
                    ),
                });
            }
        }
        located.sort_by_key(|(seat, _)| &seat.day.technician_id);
        let mut draft = Self { rates: &snapshot.rates, date, seats: Vec::new(), stops: Vec::new(), skipped };
        for (seat, stops) in located {
            let first = draft.stops.len();
            draft.stops.extend(stops.into_iter().map(|(_, stop)| stop));
            draft.seats.push(Seat { route: first..draft.stops.len(), ..seat });
        }
        draft
    }

    /// Each technician-day as a draft of its own.
    pub fn each(&self) -> impl Iterator<Item = Self> {
        self.seats.iter().map(|seat| {
            let stops = self.stops[seat.route.clone()].to_vec();
            let seats = vec![Seat { route: 0..stops.len(), ..seat.clone() }];
            Self { rates: self.rates, date: self.date, seats, stops, skipped: Vec::new() }
        })
    }

    /// The same technician-days with other visits, of which `stops` tells each technician's in order. `None` when it does not
    /// know them.
    pub fn with_routes<'b>(&self, stops: impl Fn(&str) -> Option<Vec<Stop<'b>>>) -> Option<Draft<'b>>
    where
        'a: 'b,
    {
        let mut draft = Draft { stops: Vec::with_capacity(self.stops.len()), ..self.clone() };
        for seat in &mut draft.seats {
            let first = draft.stops.len();
            draft.stops.extend(stops(&seat.day.technician_id)?);
            seat.route = first..draft.stops.len();
        }
        Some(draft)
    }

    /// The same with only those of its technicians that are wanted.
    #[must_use]
    pub fn only(&self, wanted: impl Fn(&str) -> bool) -> Self {
        let mut draft = Self { seats: Vec::new(), stops: Vec::new(), skipped: self.skipped.clone(), ..*self };
        for (seat, stops) in self.routes().filter(|(seat, _)| wanted(&seat.day.technician_id)) {
            let first = draft.stops.len();
            draft.stops.extend(stops);
            draft.seats.push(Seat { route: first..draft.stops.len(), ..seat.clone() });
        }
        draft
    }

    /// Adds a visit that is in nobody's route, and tells its position among all of them.
    pub fn add(&mut self, stop: Stop<'a>) -> usize {
        self.stops.push(stop);
        self.stops.len() - 1
    }

    /// The date.
    #[must_use]
    pub fn date(&self) -> Date {
        self.date
    }

    /// The technician-days in the engine's order.
    pub fn days(&self) -> impl ExactSizeIterator<Item = &'a TechnicianDay> {
        self.seats.iter().map(|seat| seat.day)
    }

    /// The technician-days, each with its visits in the current order.
    pub fn routes(&self) -> impl Iterator<Item = (&Seat<'a>, &[Stop<'a>])> {
        self.seats.iter().map(|seat| (seat, &self.stops[seat.route.clone()]))
    }

    /// The technician-days that are left as they are.
    #[must_use]
    pub fn skipped(&self) -> &[SkippedTechnicianDay] {
        &self.skipped
    }

    /// The visits in the engine's order.
    #[must_use]
    pub fn stops(&self) -> &[Stop<'a>] {
        &self.stops
    }

    /// The position of a technician, unless their day was skipped.
    #[must_use]
    pub fn position(&self, technician: &str) -> Option<usize> {
        self.seats.iter().position(|seat| seat.day.technician_id == technician)
    }

    /// Every drive that a plan of the day could have, each pair of points once.
    #[must_use]
    pub fn drives(&self) -> HashSet<Drive> {
        let points = || self.stops.iter().map(|stop| stop.point).enumerate();
        let ends =
            self.seats.iter().flat_map(|seat| points().flat_map(|(_, point)| [(seat.start, point), (point, seat.end)]));
        let between = points().flat_map(|(from, origin)| {
            points().filter(move |&(to, _)| from != to).map(move |(_, point)| (origin, point))
        });
        ends.chain(between).collect()
    }

    /// The drives that the current routes can have. Time off can lie between any two visits, so that is from the start to
    /// each and from each to the end, besides from one to the next.
    pub fn current_drives(&self) -> impl Iterator<Item = Drive> {
        self.routes().flat_map(|(seat, stops)| {
            let ends = stops.iter().flat_map(|stop| [(seat.start, stop.point), (stop.point, seat.end)]);
            ends.chain(stops.windows(2).map(|pair| (pair[0].point, pair[1].point)))
        })
    }

    /// The drives that the current routes can have besides, once there is another visit at this point.
    pub fn drives_through(&self, point: Point) -> impl Iterator<Item = Drive> {
        self.routes().flat_map(move |(seat, stops)| {
            let around = stops.iter().flat_map(move |stop| [(stop.point, point), (point, stop.point)]);
            around.chain([(seat.start, point), (point, seat.end)])
        })
    }

    /// The client's rates in the engine's units.
    #[must_use]
    pub fn rates(&self) -> day::Rates {
        // What the engine cannot hold becomes a number that it refuses.
        let units = |rate: &Decimal| rate.ten_thousandths().unwrap_or(i64::MAX);
        day::Rates {
            regular_hourly: units(&self.rates.regular_hourly),
            overtime_hourly: units(&self.rates.overtime_hourly),
            mileage_per_mile: units(&self.rates.mileage_per_mile),
        }
    }

    /// The engine's day with these roads. `road` tells the road for a drive, or that there is none or that nobody asked.
    #[must_use]
    pub fn day(&self, road: impl Fn(Point, Point) -> Option<Road>) -> Day {
        // As with the rates, a number that is too large for the engine becomes one that it refuses.
        let small = |number: i64| u32::try_from(number).unwrap_or(u32::MAX);
        let leg = |from, to| {
            let road = road(from, to)?;
            Some(Leg { minutes: small(self.rates.drive_minutes(road)), meters: small(road.meters) })
        };
        let places = self.seats.iter().map(|seat| seat.start).chain(self.stops.iter().map(|stop| stop.point));
        let onward = places.enumerate().map(|(row, from)| {
            let same = row.checked_sub(self.seats.len());
            let stops = self.stops.iter().enumerate();
            stops.map(|(to, stop)| if same == Some(to) { None } else { leg(from, stop.point) }).collect()
        });
        let homeward = self.stops.iter().map(|stop| self.seats.iter().map(|seat| leg(stop.point, seat.end)).collect());
        Day {
            version: day::VERSION,
            name: self.date.to_string(),
            rates: self.rates(),
            arrival_buffer: self.buffer(),
            technicians: self.seats.iter().map(|seat| self.technician(seat)).collect(),
            visits: self.stops.iter().map(|stop| self.visit(stop)).collect(),
            onward: onward.collect(),
            homeward: homeward.collect(),
        }
    }

    fn technician(&self, seat: &Seat) -> day::Technician {
        let day = seat.day;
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
            route: seat.route.clone().collect(),
            locked: 0,
            regular_minutes: None,
            capacity: None,
        }
    }

    fn visit(&self, stop: &Stop) -> day::Visit {
        day::Visit {
            id: stop.id.into(),
            service: stop.service.into(),
            minutes: stop.minutes,
            // The end is the first moment that is too late, so the second it lies in is still a second to arrive in.
            window: Span { start: self.second(stop.window.start), end: self.second(stop.window.end) },
            prize: None,
            load: None,
            starts_with: None,
        }
    }

    /// The engine counts seconds from here.
    fn origin(&self) -> i64 {
        self.date.second()
    }

    /// The first of the engine's seconds that is not before this moment.
    #[must_use]
    pub fn second(&self, moment: Instant) -> i64 {
        moment.ceil() - self.origin()
    }

    /// The whole seconds within a shift or a lunch, both of which may last until their end.
    fn inside(&self, start: Instant, end: Instant) -> Span {
        Span { start: self.second(start), end: end.floor() - self.origin() }
    }

    /// The whole seconds that time off touches. It may have begun long ago or have no end in sight, so it is cut to the
    /// years around the day.
    #[must_use]
    pub fn off(&self, absence: &Window) -> Span {
        Span {
            start: (absence.start.floor() - self.origin()).clamp(-HORIZON, HORIZON - 1),
            end: self.second(absence.end).clamp(1 - HORIZON, HORIZON),
        }
    }

    /// The client's late-arrival buffer, unless it is none.
    fn buffer(&self) -> Option<day::ArrivalBuffer> {
        let facts::ArrivalBuffer { percent, min_minutes, max_minutes } = self.rates.arrival_buffer?;
        (max_minutes > 0).then_some(day::ArrivalBuffer { percent, min_minutes, max_minutes })
    }

    /// When the late-arrival buffer of a window begins; `None` when the client has none.
    #[must_use]
    pub fn buffer_start(&self, window: Window) -> Option<Instant> {
        let minutes = self.buffer()?.minutes(window.end.minutes_since(window.start));
        Some(window.end.minutes_after(-minutes))
    }

    /// How many visits are planned within their late-arrival buffer; `None` when the client has none.
    #[must_use]
    pub fn inside_buffer(&self, routes: &[PlannedRoute]) -> Option<i64> {
        let stops = routes.iter().flat_map(|route| &route.stops);
        self.buffer().and(i64::try_from(stops.filter(|stop| stop.inside_buffer()).count()).ok())
    }

    /// The answer to this request with this plan's routes, which are for this day.
    #[must_use]
    pub fn proposal(
        &self,
        request: &Request,
        id: String,
        (decision, reason): (Decision, &str),
        (day, plan): (&Day, &Plan),
        bound: Option<i64>,
    ) -> Proposal {
        let routes = plan.routes.iter().enumerate().map(|(technician, route)| self.route(day, technician, route));
        let routes: Vec<PlannedRoute> = routes.collect();
        Proposal {
            proposal_id: id,
            input_revision: request.revision(),
            decision,
            reason: reason.into(),
            unresolved_appointment_ids: plan.unassigned.iter().map(|&visit| self.stops[visit].id.into()).collect(),
            skipped_technician_days: self.skipped.clone(),
            cost_cents: plan.cost_cents,
            overtime_minutes: plan.overtime_minutes,
            stops_inside_buffer: self.inside_buffer(&routes),
            cost_lower_bound_cents: bound,
            routes,
        }
    }

    /// The route that this technician has on the engine's day, as an answer tells it.
    #[must_use]
    pub fn route(&self, day: &Day, technician: usize, route: &engine::checker::PlannedRoute) -> PlannedRoute {
        let (who, at) = (&day.technicians[technician], |second| self.date.at(second));
        let visits = route.trips.iter().flat_map(|trip| trip.visits.iter().zip(&trip.arrivals));
        let stops = visits.zip(0..).map(|((&visit, &arrival), sequence)| {
            let stop = &self.stops[visit];
            PlannedStop {
                appointment_id: stop.id.into(),
                sequence,
                planned_start: at(arrival),
                planned_end: at(arrival + stop.minutes * 60),
                arrival_buffer_start: self.buffer_start(stop.window),
            }
        });
        let lunch = who.lunch.zip(route.lunch);
        PlannedRoute {
            technician_id: who.id.clone(),
            service_date: self.date,
            stops: stops.collect(),
            lunch: lunch.map(|(rule, start)| PlannedLunch { start: at(start), end: at(start + rule.minutes * 60) }),
            load: Some(Load { paid_minutes: route.paid(who), regular_minutes: capacity(who) }),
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
