//! One technician's visits in the order they are given: at their best times, or kept at the starts they already have.
//!
//! Keeping the starts takes no timing of its own. Each visit's window shrinks to the second of its start, so the exact
//! timing ([`crate::timing`]) can only answer with those starts, and it finds the best place for the lunch as always.

use crate::checker::{PlannedRoute, Used, check_route};
use crate::day::{Day, Refused};
use crate::problem::Problem;
use crate::timing::{Timing, solve};

/// A route that holds.
#[derive(Debug, Clone)]
pub struct Timed {
    /// What it uses.
    pub timing: Timing,
    /// When everything happens.
    pub route: PlannedRoute,
}

/// Why a route does not hold at the starts it has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unheld {
    /// It would hold without the lunch.
    NoRoomForLunch,
    /// A start is outside its window or out of reach, or the day leaves the working hours or a limit.
    StartsNotKept,
    /// The technician may not do one of the visits' services.
    NotQualified,
}

/// These visits at their best times, or `None` when they do not hold.
///
/// # Errors
/// When the times break a rule, which would be a mistake in the engine.
pub fn timed(day: &Day, problem: &Problem, technician: usize, visits: &[usize]) -> Result<Option<Timed>, Refused> {
    let timing = solve(problem, technician, visits).filter(|_| able(problem, technician, visits));
    timing.map(|timing| checked(day, problem, technician, visits, timing)).transpose()
}

/// These visits at the starts they already have, given in the same order.
///
/// # Errors
/// As for [`timed`].
pub fn kept(
    day: &Day,
    problem: &Problem,
    technician: usize,
    visits: &[usize],
    starts: &[i64],
) -> Result<Result<Timed, Unheld>, Refused> {
    let mut held = problem.clone();
    held.buffered = false;
    let mut buffer = 0;
    for (&visit, &start) in visits.iter().zip(starts) {
        let window = &problem.visits[visit];
        if !(window.open..window.close).contains(&start) {
            return Ok(Err(Unheld::StartsNotKept));
        }
        buffer += (start - window.deadline + 1).max(0);
        held.hold(visit, start);
    }
    let Some(timing) = solve(&held, technician, visits) else {
        held.technicians[technician].lunch = None;
        let lunch = solve(&held, technician, visits).is_some();
        return Ok(Err(if lunch { Unheld::NoRoomForLunch } else { Unheld::StartsNotKept }));
    };
    if !able(problem, technician, visits) {
        return Ok(Err(Unheld::NotQualified));
    }
    // One second has no part to avoid, so the buffer is counted in the real windows.
    let value = timing.value + problem.weights.buffer * i128::from(buffer);
    checked(day, &held, technician, visits, Timing { value, buffer, ..timing }).map(Ok)
}

fn able(problem: &Problem, technician: usize, visits: &[usize]) -> bool {
    visits.iter().all(|&visit| problem.qualified(technician, visit))
}

fn checked(
    day: &Day,
    problem: &Problem,
    technician: usize,
    visits: &[usize],
    timing: Timing,
) -> Result<Timed, Refused> {
    let route = PlannedRoute::new(problem, technician, visits, &timing);
    let mut broken = Vec::new();
    let (found, claimed) = (check_route(day, technician, &route, &mut broken), Used::from(&timing));
    if found != claimed {
        broken.push(format!("the route claims {claimed:?} and uses {found:?}"));
    }
    if broken.is_empty() {
        Ok(Timed { timing, route })
    } else {
        Err(Refused(format!("a route breaks a rule: {}", broken.join("; "))))
    }
}
