//! What is wrong with a route that does not hold, in numbers a dispatcher can read.
//!
//! Such a route has no timing, so it is walked once in its order as if every rule could be broken: the technician leaves
//! in time for the first visit, never waits for a rule, and eats at the first place the lunch may go once it is due. A
//! walk that breaks no rule would be a timing, so a route without one always breaks something here.

use crate::checker::Used;
use crate::day::{Day, Leg, LunchOrder};
use crate::problem::{Lunch, Problem};
use crate::timing::solve;

/// How far a route is from holding. All of them 0 is a route that holds.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Broken {
    /// Visits that need a service the technician may not do.
    pub unqualified: usize,
    /// Legs that no road covers. Without them there is no walk, so the numbers below are then 0.
    pub roads: usize,
    /// Seconds past the ends of the visits' windows, together.
    pub late: i64,
    /// Seconds outside the shift, or in time off.
    pub outside: i64,
    /// Minutes over the paid limit and the overtime limit.
    pub over: i64,
    /// Seconds by which the lunch would end too late.
    pub lunch: i64,
}

impl Broken {
    /// Whether the route breaks no rule.
    #[must_use]
    pub fn holds(&self) -> bool {
        *self == Self::default()
    }
}

/// What the route planned for this technician now breaks.
#[must_use]
pub fn diagnose(day: &Day, problem: &Problem, technician: usize) -> Broken {
    let route = &day.technicians[technician].route;
    let unqualified = route.iter().filter(|&&visit| !problem.qualified(technician, visit)).count();
    let broken = Broken { unqualified, ..Broken::default() };
    if solve(problem, technician, route).is_some() {
        return broken;
    }
    let driven = match drive(day, problem, technician) {
        Ok(driven) => driven,
        Err(roads) => return Broken { roads, ..broken },
    };
    let Driven { departure, returned, late, eaten, used } = driven;
    let who = &problem.technicians[technician];
    // A lunch that found no place on the road is eaten off the clock, once back.
    let lunch = who.lunch.map_or(0, |rule| eaten.unwrap_or(returned.max(rule.earliest)) - rule.latest);
    let within = |start: i64, end: i64| (returned.min(end) - departure.max(start)).max(0);
    let worked: i64 = who.blocks.iter().map(|block| within(block.start, block.end)).sum();
    Broken {
        late,
        outside: returned - departure - worked,
        over: (used.paid - who.max_paid).max(0) + (used.overtime - who.max_overtime).max(0),
        lunch: lunch.max(0),
        ..broken
    }
}

/// What the route planned for this technician uses, driven whatever rule it breaks when it does not hold. `None` when
/// there is no road for one of its legs.
#[must_use]
pub fn uses(day: &Day, problem: &Problem, technician: usize) -> Option<Used> {
    match solve(problem, technician, &day.technicians[technician].route) {
        Some(timing) => Some(Used::from(&timing)),
        None => drive(day, problem, technician).ok().map(|driven| driven.used),
    }
}

/// A route driven whatever rule it breaks.
#[derive(Default)]
struct Driven {
    departure: i64,
    returned: i64,
    /// Seconds past the ends of the visits' windows, together.
    late: i64,
    /// When the lunch started, if it found a place on the road.
    eaten: Option<i64>,
    used: Used,
}

/// Drives the route planned for this technician, or counts the legs that no road covers.
fn drive(day: &Day, problem: &Problem, technician: usize) -> Result<Driven, usize> {
    let route = &day.technicians[technician].route;
    let (Some(&first), Some(&last)) = (route.first(), route.last()) else { return Ok(Driven::default()) };
    let mut from = technician;
    let mut legs: Vec<Option<Leg>> = Vec::with_capacity(route.len() + 1);
    for &visit in route {
        legs.push(problem.onward(from, visit));
        from = problem.place(visit);
    }
    legs.push(problem.homeward(last, technician));
    let roads = legs.iter().filter(|leg| leg.is_none()).count();
    if roads > 0 {
        return Err(roads);
    }
    let meters = legs.iter().flatten().map(|leg| i64::from(leg.meters)).sum();
    let legs: Vec<i64> = legs.into_iter().flatten().map(|leg| i64::from(leg.minutes) * 60).collect();

    let who = &problem.technicians[technician];
    let departure = (problem.visits[first].open - legs[0]).max(day.technicians[technician].shift.start);
    let mut walk = Walk { now: departure, lunch: who.lunch, eaten: None };
    let (mut late, mut buffer) = (0, 0);
    for (position, (&number, &leg)) in route.iter().zip(&legs).enumerate() {
        let visit = &problem.visits[number];
        if position > 0 {
            walk.eat(LunchOrder::LunchThenDrive, (walk.now + leg).max(visit.open) + visit.seconds);
        }
        walk.now += leg;
        walk.eat(LunchOrder::DriveThenLunch, walk.now.max(visit.open) + visit.seconds);
        let arrival = walk.now.max(visit.open);
        late += (arrival - visit.close + 1).max(0);
        buffer += (arrival.min(visit.close - 1) - visit.deadline + 1).max(0);
        walk.now = arrival + visit.seconds;
    }
    let home = legs[route.len()];
    walk.eat(LunchOrder::LunchThenDrive, walk.now + home);
    let returned = walk.now + home;

    let unpaid = who.lunch.zip(walk.eaten).map_or((0, 0), |(rule, start)| (start, start + rule.seconds));
    let paid = (returned - departure - (unpaid.1 - unpaid.0)) / 60;
    let evening = departure.max(who.shift_end);
    let overtime = (returned - evening - (unpaid.1 - unpaid.0.max(evening)).max(0)) / 60;
    let used = Used { paid, overtime: overtime.max(0), meters, buffer };
    Ok(Driven { departure, returned, late, eaten: walk.eaten, used })
}

/// The walk under way.
struct Walk {
    now: i64,
    lunch: Option<Lunch>,
    /// When the lunch started.
    eaten: Option<i64>,
}

impl Walk {
    /// Eats here, when the order allows it and the lunch is due: its time has come, or it would come too late after what
    /// is `done` next.
    fn eat(&mut self, order: LunchOrder, done: i64) {
        let due = |lunch: &Lunch| lunch.order == order && (self.now >= lunch.earliest || done > lunch.latest);
        if let (Some(lunch), None) = (self.lunch.filter(due), self.eaten) {
            let start = self.now.max(lunch.earliest);
            (self.eaten, self.now) = (Some(start), start + lunch.seconds);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{RATES, technician, visit};
    use crate::day::{ArrivalBuffer, Span, VERSION};

    /// Out at 0:40, at work from 1:00 to 1:30 and, five minutes after the window's end, from 1:55 to 2:25, back at 2:40.
    #[test]
    fn a_route_that_comes_too_late_still_uses_time_and_road() {
        let mut who = technician(0, Span { start: 0, end: 150 * 60 });
        who.route = vec![0, 1];
        let leg = |minutes| Some(Leg { minutes, meters: minutes * 100 });
        let mut day = Day {
            version: VERSION,
            name: "late".into(),
            rates: RATES,
            arrival_buffer: Some(ArrivalBuffer { percent: 25, min_minutes: 0, max_minutes: 60 }),
            technicians: vec![who],
            visits: vec![visit(0, 30, 60, 90), visit(1, 30, 90, 110)],
            onward: vec![vec![leg(20), None], vec![None, leg(25)], vec![None, None]],
            homeward: vec![vec![None], vec![leg(15)]],
        };
        let problem = Problem::new(&day).expect("a valid day");
        let broken = diagnose(&day, &problem, 0);
        assert_eq!(broken, Broken { late: 301, outside: 600, over: 10, ..Broken::default() });
        // Of the buffer it can use no more than the last five minutes of the second window.
        let used = Used { paid: 120, overtime: 10, meters: 6_000, buffer: 300 };
        assert_eq!(uses(&day, &problem, 0), Some(used));

        day.homeward[1][0] = None;
        let problem = Problem::new(&day).expect("a valid day");
        assert_eq!(diagnose(&day, &problem, 0), Broken { roads: 1, ..Broken::default() });
        assert_eq!(uses(&day, &problem, 0), None, "a route without a road cannot be driven");
        day.technicians[0].route.clear();
        assert_eq!(uses(&day, &problem, 0), Some(Used::default()), "nothing to do takes nothing");
    }
}
