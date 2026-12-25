//! An independent check of a finished plan against the day as it was given.
//!
//! The checker reads the [`Day`] and not the engine's derived tables, and it looks for no timing: it takes the times it
//! is given and tests each rule on them. A mistake in a table or in the timing search therefore cannot agree with
//! itself here.

use crate::cost;
use crate::day::{Day, Leg, LunchOrder, Rates, Technician, Visit};
use crate::problem::Problem;
use crate::timing::{Timing, arrivals, solve};
use serde::{Deserialize, Serialize};
use std::ops::AddAssign;

/// One run of visits from the start point to the end point.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlannedTrip {
    /// Leaving the start point.
    pub departure: i64,
    /// Back at the end point.
    pub returned: i64,
    /// The visits in order, as positions in [`Day::visits`].
    pub visits: Vec<usize>,
    /// The arrival at each visit.
    pub arrivals: Vec<i64>,
}

/// A technician's timed day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlannedRoute {
    /// The trips in order.
    pub trips: Vec<PlannedTrip>,
    /// When the lunch starts, on a day with one.
    pub lunch: Option<i64>,
}

/// A timed plan with what it claims to use.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    /// One route for each technician, in the day's order.
    pub routes: Vec<PlannedRoute>,
    /// The visits left out.
    pub unassigned: Vec<usize>,
    /// Whole cents.
    pub cost_cents: i64,
    /// Overtime minutes.
    pub overtime_minutes: i64,
    /// Seconds of late-arrival buffer.
    pub buffer_seconds: i64,
}

impl PlannedTrip {
    /// The lunch from and to these seconds, if any of it falls between leaving and coming back.
    fn eaten(&self, lunch: Option<(i64, i64)>) -> Option<(i64, i64)> {
        lunch.filter(|&(start, end)| start < self.returned && self.departure < end)
    }

    fn paid(&self, lunch: Option<(i64, i64)>) -> i64 {
        (self.returned - self.departure) / 60 - self.eaten(lunch).map_or(0, |(start, end)| (end - start) / 60)
    }
}

impl PlannedRoute {
    /// The paid minutes of this technician's route: from leaving to coming back, without a lunch in between.
    #[must_use]
    pub fn paid(&self, who: &Technician) -> i64 {
        let lunch = self.lunch.zip(who.lunch).map(|(start, rule)| (start, start + rule.minutes * 60));
        self.trips.iter().map(|trip| trip.paid(lunch)).sum()
    }

    /// Writes out a route's timing.
    #[must_use]
    pub fn new(problem: &Problem, technician: usize, route: &[usize], timing: &Timing) -> Self {
        let all = arrivals(problem, technician, route, timing);
        let trips = timing.trips.iter().map(|trip| PlannedTrip {
            departure: trip.departure,
            returned: trip.returned,
            visits: route[trip.first..trip.end].to_vec(),
            arrivals: all[trip.first..trip.end].to_vec(),
        });
        Self { trips: trips.collect(), lunch: timing.lunch }
    }
}

impl Plan {
    /// Writes out the timing of these routes, one for each technician. `None` when one of them does not hold.
    #[must_use]
    pub fn new<'a>(problem: &Problem, routes: impl IntoIterator<Item = &'a [usize]>) -> Option<Self> {
        let mut plan =
            Self { routes: Vec::new(), unassigned: Vec::new(), cost_cents: 0, overtime_minutes: 0, buffer_seconds: 0 };
        let mut absent = vec![true; problem.visits.len()];
        let mut total = 0;
        for (technician, route) in routes.into_iter().enumerate() {
            let timing = solve(problem, technician, route)?;
            total += timing.cost;
            plan.overtime_minutes += timing.overtime;
            plan.buffer_seconds += timing.buffer;
            plan.routes.push(PlannedRoute::new(problem, technician, route, &timing));
            route.iter().for_each(|&visit| absent[visit] = false);
        }
        plan.cost_cents = cost::cents(total);
        plan.unassigned = (0..absent.len()).filter(|&visit| absent[visit]).collect();
        Some(plan)
    }

    /// Each technician's visits in order.
    #[must_use]
    pub fn order(&self) -> Vec<Vec<usize>> {
        let visits = |route: &PlannedRoute| route.trips.iter().flat_map(|trip| trip.visits.iter().copied()).collect();
        self.routes.iter().map(visits).collect()
    }
}

/// What a route uses, or several together.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Used {
    /// Paid minutes.
    pub paid: i64,
    /// Overtime minutes.
    pub overtime: i64,
    /// Road meters.
    pub meters: i64,
    /// Seconds of late-arrival buffer.
    pub buffer: i64,
}

impl AddAssign for Used {
    fn add_assign(&mut self, other: Self) {
        self.paid += other.paid;
        self.overtime += other.overtime;
        self.meters += other.meters;
        self.buffer += other.buffer;
    }
}

impl From<&Timing> for Used {
    fn from(timing: &Timing) -> Self {
        let &Timing { paid, overtime, meters, buffer, .. } = timing;
        Self { paid, overtime, meters, buffer }
    }
}

/// Checks every rule and every total.
///
/// # Errors
/// Lists each rule the plan breaks.
pub fn check(day: &Day, plan: &Plan) -> Result<(), Vec<String>> {
    let mut broken = Vec::new();
    if plan.routes.len() != day.technicians.len() {
        return Err(vec!["the plan has another number of technicians".into()]);
    }
    let mut seen = vec![0_usize; day.visits.len()];
    let served = plan.routes.iter().flat_map(|route| &route.trips).flat_map(|trip| &trip.visits);
    for &visit in served.chain(&plan.unassigned) {
        match seen.get_mut(visit) {
            Some(count) => *count += 1,
            None => return Err(vec![format!("the plan names visit {visit}, which the day does not have")]),
        }
    }
    for (visit, count) in day.visits.iter().zip(&seen) {
        if *count != 1 {
            broken.push(format!("visit {} is listed {count} times", visit.id));
        }
    }
    for (who, route) in day.technicians.iter().zip(&plan.routes) {
        let mut planned = route.trips.iter().flat_map(|trip| &trip.visits);
        if who.route[..who.locked].iter().any(|locked| planned.next() != Some(locked)) {
            broken.push(format!("technician {}: the locked visits do not come first", who.id));
        }
    }
    let mut total = Used::default();
    for (index, route) in plan.routes.iter().enumerate() {
        total += check_route(day, index, route, &mut broken);
    }
    let mut claim = |name: &str, claimed: i64, found: i64| {
        if claimed != found {
            broken.push(format!("the plan claims {claimed} {name} and uses {found}"));
        }
    };
    claim("cents", plan.cost_cents, cents(&day.rates, &total));
    claim("overtime minutes", plan.overtime_minutes, total.overtime);
    claim("buffer seconds", plan.buffer_seconds, total.buffer);
    if broken.is_empty() { Ok(()) } else { Err(broken) }
}

/// Whole cents from dollars per hour and per mile of 1,609.344 meters, rounded half up once.
#[must_use]
pub fn cents(rates: &Rates, used: &Used) -> i64 {
    let labor = i128::from(used.paid - used.overtime) * i128::from(rates.regular_hourly)
        + i128::from(used.overtime) * i128::from(rates.overtime_hourly);
    let miles = i128::from(used.meters) * i128::from(rates.mileage_per_mile);
    // labor / 60 + miles / 1609.344, in units of 1e-4 dollars, a hundred to the cent.
    let (above, below) = (labor * 1_609_344 + miles * 60_000, 60 * 1_609_344 * 100);
    i64::try_from((2 * above + below) / (2 * below)).unwrap_or(i64::MAX)
}

/// Checks one route's rules, adding each broken one to the list, and returns what the route uses.
pub fn check_route(day: &Day, index: usize, route: &PlannedRoute, broken: &mut Vec<String>) -> Used {
    let who = &day.technicians[index];
    let mut fail = |message: String| broken.push(format!("technician {}: {message}", who.id));
    let mut used = Used::default();
    let lunch = check_lunch_window(who, route.lunch, &mut fail);
    let mut last = i64::MIN;
    for trip in &route.trips {
        let (from, to) = (trip.departure, trip.returned);
        if trip.visits.is_empty() || trip.visits.len() != trip.arrivals.len() || from > to || from < last {
            fail("a trip is empty, incomplete or out of order".into());
            return used;
        }
        last = to;
        if from < who.shift.start || to > who.shift.end + who.max_overtime_minutes * 60 {
            fail(format!("the trip from {from} to {to} leaves the shift"));
        }
        for off in &who.absences {
            if from < off.end && off.start < to {
                fail(format!("the trip from {from} to {to} overlaps time off"));
            }
        }
        used.paid += trip.paid(lunch);
        used.overtime += ((to - from.max(who.shift.end)) / 60).max(0);
        check_trip(day, index, trip, trip.eaten(lunch), &mut used, &mut fail);
    }
    if used.paid > who.max_paid_minutes {
        fail(format!("{} paid minutes exceed {}", used.paid, who.max_paid_minutes));
    }
    if used.overtime > who.max_overtime_minutes {
        fail(format!("{} overtime minutes exceed {}", used.overtime, who.max_overtime_minutes));
    }
    used
}

fn check_lunch_window(who: &Technician, start: Option<i64>, fail: &mut impl FnMut(String)) -> Option<(i64, i64)> {
    match (who.lunch, start) {
        (None, None) => None,
        (Some(rule), Some(start)) => {
            let end = start + rule.minutes * 60;
            if start < rule.window.start || end > rule.window.end {
                fail(format!("the lunch from {start} to {end} leaves its window"));
            }
            Some((start, end))
        }
        _ => {
            fail("the plan and the day do not agree on having a lunch".into());
            None
        }
    }
}

/// Follows one trip, taking a lunch that falls inside it at the one place where the times leave room for it.
fn check_trip(
    day: &Day,
    index: usize,
    trip: &PlannedTrip,
    lunch: Option<(i64, i64)>,
    used: &mut Used,
    fail: &mut impl FnMut(String),
) {
    let technicians = day.technicians.len();
    let who = &day.technicians[index];
    let order = who.lunch.map(|rule| rule.order);
    let mut placed = lunch.is_none();
    let mut free = trip.departure;
    let mut row = index;
    for (position, (&number, &arrival)) in trip.visits.iter().zip(&trip.arrivals).enumerate() {
        let visit = &day.visits[number];
        let Some(road) = day.onward[row][number] else {
            fail(format!("no road leads to visit {}", visit.id));
            return;
        };
        if !who.services.contains(&visit.service) {
            fail(format!("not qualified for visit {}", visit.id));
        }
        let drive = i64::from(road.minutes) * 60;
        let mut ready = free + drive;
        // A lunch lies between the last job and this one: before the drive at the last customer, or after it at this one.
        if let (false, Some((start, end))) = (placed, lunch)
            && start < arrival
        {
            ready = match order {
                Some(LunchOrder::LunchThenDrive) if position > 0 && start >= free => end + drive,
                Some(LunchOrder::DriveThenLunch) if start >= free + drive => end,
                _ => {
                    fail(format!("no place for the lunch before visit {}", visit.id));
                    return;
                }
            };
            placed = true;
        }
        if arrival < ready {
            fail(format!("visit {} is reached at {arrival}, before {ready}", visit.id));
        }
        if arrival < visit.window.start || arrival >= visit.window.end {
            fail(format!("visit {} is reached at {arrival}, outside its window", visit.id));
        }
        used.buffer += buffer_seconds(day, visit, arrival);
        used.meters += i64::from(road.meters);
        free = arrival + visit.minutes * 60;
        row = technicians + number;
    }
    let Some(Leg { minutes, meters }) = day.homeward[row - technicians][index] else {
        fail("no road leads back".into());
        return;
    };
    if let (false, Some((start, end))) = (placed, lunch) {
        if order == Some(LunchOrder::LunchThenDrive) && start >= free {
            free = end;
        } else {
            fail("no place for the lunch before returning".into());
        }
    }
    if trip.returned < free + i64::from(minutes) * 60 {
        fail(format!("back at {}, before the drive allows", trip.returned));
    }
    used.meters += i64::from(meters);
}

/// The seconds of this visit's buffer an arrival uses, by the policy's own words.
fn buffer_seconds(day: &Day, visit: &Visit, arrival: i64) -> i64 {
    let Some(rule) = day.arrival_buffer else { return 0 };
    let window = (visit.window.end - visit.window.start).div_euclid(60);
    let share = window * rule.percent / 100;
    let held = if share < rule.min_minutes { rule.min_minutes } else { share };
    let held = if held > rule.max_minutes { rule.max_minutes } else { held };
    let held = if held > window / 2 { window / 2 } else { held };
    let deadline = visit.window.end - held * 60;
    if arrival < deadline { 0 } else { arrival - deadline + 1 }
}
