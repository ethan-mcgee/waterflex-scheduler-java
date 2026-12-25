//! What is wrong with a route that does not hold, in numbers a dispatcher can read.
//!
//! Such a route has no timing, so it is walked once in its order as if every rule could be broken: the technician leaves
//! in time for the first visit, never waits for a rule, and eats at the first place the lunch may go once it is due. A
//! walk that breaks no rule would be a timing, so a route without one always breaks something here.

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
    let (Some(&first), Some(&last)) = (route.first(), route.last()) else { return broken };
    if solve(problem, technician, route).is_some() {
        return broken;
    }
    let mut from = technician;
    let mut legs: Vec<Option<Leg>> = Vec::with_capacity(route.len() + 1);
    for &visit in route {
        legs.push(problem.onward(from, visit));
        from = problem.place(visit);
    }
    legs.push(problem.homeward(last, technician));
    let roads = legs.iter().filter(|leg| leg.is_none()).count();
    if roads > 0 {
        return Broken { roads, ..broken };
    }
    let legs: Vec<i64> = legs.into_iter().flatten().map(|leg| i64::from(leg.minutes) * 60).collect();

    let who = &problem.technicians[technician];
    let departure = (problem.visits[first].open - legs[0]).max(day.technicians[technician].shift.start);
    let mut walk = Walk { now: departure, lunch: who.lunch, eaten: None };
    let mut late = 0;
    for (position, (&number, &leg)) in route.iter().zip(&legs).enumerate() {
        let visit = &problem.visits[number];
        if position > 0 {
            walk.eat(LunchOrder::LunchThenDrive, (walk.now + leg).max(visit.open) + visit.seconds);
        }
        walk.now += leg;
        walk.eat(LunchOrder::DriveThenLunch, walk.now.max(visit.open) + visit.seconds);
        let arrival = walk.now.max(visit.open);
        if arrival >= visit.close {
            late += arrival - visit.close + 1;
        }
        walk.now = arrival + visit.seconds;
    }
    let home = legs[route.len()];
    walk.eat(LunchOrder::LunchThenDrive, walk.now + home);
    let returned = walk.now + home;

    // A lunch that found no place on the road is eaten off the clock, once back.
    let lunch = who.lunch.map_or(0, |rule| walk.eaten.unwrap_or(returned.max(rule.earliest)) - rule.latest);
    let unpaid = who.lunch.zip(walk.eaten).map_or((0, 0), |(rule, start)| (start, start + rule.seconds));
    let paid = (returned - departure - (unpaid.1 - unpaid.0)) / 60;
    let evening = departure.max(who.shift_end);
    let overtime = (returned - evening - (unpaid.1 - unpaid.0.max(evening)).max(0)) / 60;
    let within = |start: i64, end: i64| (returned.min(end) - departure.max(start)).max(0);
    let worked: i64 = who.blocks.iter().map(|block| within(block.start, block.end)).sum();
    Broken {
        late,
        outside: returned - departure - worked,
        over: (paid - who.max_paid).max(0) + (overtime.max(0) - who.max_overtime).max(0),
        lunch: lunch.max(0),
        ..broken
    }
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
