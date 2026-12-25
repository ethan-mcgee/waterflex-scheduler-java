//! Days that change after they were planned: a technician gets time off, or the day has begun.
//!
//! What has happened is written into the day itself, so a search of it needs no rules of its own:
//!
//! - A visit that has begun is locked, and its window is the minute it began in. The same goes for the visit a
//!   technician is on the way to: whoever drives finishes the drive.
//! - A technician at the start point has the time that has passed as time off, so the next trip leaves from now on.
//! - No road leads on from the last visit of a trip that has ended or is on its way home.
//! - A lunch that has begun on the road keeps its time. One that is still to come has what is left of its window, and
//!   one eaten off the clock is over.
//! - [`regular_minutes`](crate::day::Technician::regular_minutes) keeps what fairness counts of the whole day.

use crate::checker::{Plan, PlannedRoute, PlannedTrip, check};
use crate::day::{Day, LunchOrder, Refused, Span};
use crate::pricing::whole_minutes;
use crate::problem::{Problem, regular_minutes};
use crate::timing::solve;

/// The same day with more time off for one technician, for a repair. A lunch whose window the time off overlaps is
/// dropped, as it would be if the time off had been known.
///
/// # Errors
/// When the day has no such technician, or the time off ends before it starts.
pub fn with_absence(day: &Day, technician: usize, absence: Span) -> Result<Day, Refused> {
    let mut day = day.clone();
    let who = day.technicians.get_mut(technician);
    let who = who.ok_or_else(|| Refused(format!("the day has no technician {technician}")))?;
    let given = who.regular_minutes.take();
    let before = regular_minutes(who);
    who.absences.push(absence);
    who.lunch = who.lunch.filter(|lunch| lunch.window.end <= absence.start || absence.end <= lunch.window.start);
    let lost = before - regular_minutes(who);
    who.regular_minutes = given.map(|minutes| minutes - lost);
    day.validate()?;
    Ok(day)
}

/// The day as it stands at `now` when everything went by this plan, which its technicians go on with until a search
/// finds a better one. Nothing that has happened by then can change any more. A plan of the changed day costs what the
/// whole day costs, but the late-arrival buffer that is already used is not counted again.
///
/// # Errors
/// When the plan breaks a rule of the day, a time is not on a whole minute, or a technician left or came back at another
/// time than the engine would plan, which the changed day could not repeat.
pub fn in_progress(day: &Day, plan: &Plan, now: i64) -> Result<Day, Refused> {
    check(day, plan).map_err(|broken| Refused(broken.join("; ")))?;
    if now % 60 != 0 || !whole_minutes(&Problem::new(day)?) {
        return Err(Refused("a day in progress needs every time on a whole minute".into()));
    }
    let mut later = day.clone();
    for (index, route) in plan.routes.iter().enumerate() {
        go_on(&mut later, index, route, now);
    }
    let problem = Problem::new(&later)?;
    for (index, (who, route)) in later.technicians.iter().zip(&plan.routes).enumerate() {
        let going_on = solve(&problem, index, &who.route)
            .map(|timing| PlannedRoute::new(&problem, index, &who.route, &timing))
            .ok_or_else(|| Refused(format!("technician {}: cannot go on as planned", who.id)))?;
        if passed(&going_on, now) != passed(route, now) {
            return Err(Refused(format!("technician {}: the times before now are not the engine's", who.id)));
        }
    }
    Ok(later)
}

/// The departures, arrivals and returns before `now`.
fn passed(route: &PlannedRoute, now: i64) -> Vec<i64> {
    let moments = route.trips.iter().flat_map(|trip| {
        let ends = [trip.departure, trip.returned];
        trip.arrivals.iter().copied().chain(ends)
    });
    moments.filter(|moment| *moment < now).collect()
}

/// Writes what this technician has done by `now` into the day.
fn go_on(day: &mut Day, index: usize, route: &PlannedRoute, now: i64) {
    let (crew, visits) = (day.technicians.len(), day.visits.len());
    let who = &mut day.technicians[index];
    who.regular_minutes = Some(regular_minutes(who));
    let lunch = who.lunch.zip(route.lunch).map(|(rule, start)| (rule, start, start + rule.minutes * 60));
    let (mut begun, mut away) = (0, false);
    // Unless they are on the road, the technician is at the start point from here to there.
    let (mut since, mut until) = (who.shift.start, now);
    for trip in route.trips.iter().take_while(|trip| trip.departure < now) {
        let mut left = trip.departure;
        let mut last = None;
        for (position, (&number, &arrival)) in trip.visits.iter().zip(&trip.arrivals).enumerate() {
            if left >= now {
                break;
            }
            let visit = &mut day.visits[number];
            visit.window = Span { start: arrival, end: arrival + 60 };
            (begun, last) = (begun + 1, Some(number));
            left = arrival + visit.minutes * 60;
            let next = trip.arrivals.get(position + 1).copied().unwrap_or(trip.returned);
            // Whoever waits at a customer for the lunch to start is there, and not on the way, until it is over.
            if let Some((rule, start, end)) = lunch
                && rule.order == LunchOrder::LunchThenDrive
                && (left..next).contains(&start)
            {
                visit.minutes = visit.minutes.max((now.min(start) - arrival) / 60);
                left = end;
            }
        }
        away = left >= now;
        if let (false, Some(last)) = (away, last) {
            day.onward[crew + last] = vec![None; visits];
            // Another trip leaves a minute after this one at the earliest, so that they stay two trips.
            (since, until) = (trip.returned, now.max(trip.returned + 60));
        }
    }
    if let Some((mut rule, start, end)) = lunch {
        let on_it = |trip: &PlannedTrip| start < trip.returned && trip.departure < end;
        let kept = if start >= now {
            rule.window.start = rule.window.start.max(until);
            rule.window.start + rule.minutes * 60 <= rule.window.end
        } else {
            rule.window = Span { start, end };
            route.trips.iter().any(on_it)
        };
        who.lunch = kept.then_some(rule);
        if !kept && !away {
            until = until.max(end);
        }
    }
    if !away && since < until {
        who.absences.push(Span { start: since, end: until });
    }
    who.route = route.trips.iter().flat_map(|trip| trip.visits.iter().copied()).collect();
    who.locked = who.locked.max(begun);
}
