//! A bound on a route that joins in constant time, to reject hopeless moves before they are timed exactly.
//!
//! A [`Stretch`] summarizes a run of stops by the least time it takes and when it may start. Two stretches join without
//! looking inside either, so a move that cuts routes into a few pieces is bounded from the pieces. The bound leaves out
//! what does not join: the lunch and the late-arrival buffer. Leaving those out can only make a route look better, so a
//! route the bound rejects has no timing.
//!
//! It says nothing for a technician whose day is split by time off. Going home for the time off is unpaid, so a split
//! day can be cheaper than the one continuous trip this module reads, and those routes are always timed exactly.

use crate::cost::numerator;
use crate::day::{Leg, Rates};
use crate::problem::Problem;

/// A run of stops, in seconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stretch {
    /// The least time from its start to its end, waiting included.
    duration: i64,
    /// Seconds by which its windows cannot be met.
    warp: i64,
    /// The earliest start that takes no longer than needed.
    early: i64,
    /// The latest start that breaks no more windows.
    late: i64,
    /// Driving and working time alone.
    busy: i64,
    /// Road meters.
    meters: i64,
}

impl Stretch {
    /// A single visit.
    #[must_use]
    pub fn visit(problem: &Problem, visit: usize) -> Self {
        let facts = &problem.visits[visit];
        Self {
            duration: facts.seconds,
            warp: 0,
            early: facts.open,
            late: facts.close - 1,
            busy: facts.seconds,
            meters: 0,
        }
    }

    /// A start or end point open for the whole of `[early, late]`.
    fn point(early: i64, late: i64) -> Self {
        Self { duration: 0, warp: 0, early, late, busy: 0, meters: 0 }
    }

    /// This stretch, the road, then the other stretch. Always inlined, like [`bound`]: a search asks this for every place
    /// it tries, and a call each time makes it 7% to 10% slower.
    #[inline(always)]
    #[must_use]
    pub fn join(&self, road: Leg, next: &Self) -> Self {
        let travel = i64::from(road.minutes) * 60;
        let reached = self.duration - self.warp + travel;
        let wait = (next.early - reached - self.late).max(0);
        let warp = (self.early + reached - next.late).max(0);
        Self {
            duration: self.duration + next.duration + travel + wait,
            warp: self.warp + next.warp + warp,
            early: (next.early - reached).max(self.early) - wait,
            late: (next.late - reached).min(self.late) + warp,
            busy: self.busy + next.busy + travel,
            meters: self.meters + next.meters + i64::from(road.meters),
        }
    }
}

/// What a route costs at least.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bound {
    /// The bound says nothing about this technician.
    Unknown,
    /// No timing of this route keeps every rule.
    Hopeless,
    /// Any timing costs at least this numerator.
    Cost(i64),
}

/// Bounds the technician's route over this stretch, given the roads out and back.
#[inline(always)]
#[must_use]
pub fn bound(problem: &Problem, technician: usize, out: Leg, visits: &Stretch, back: Leg) -> Bound {
    let who = &problem.technicians[technician];
    let [block] = who.blocks.as_slice() else {
        return if who.blocks.is_empty() { Bound::Hopeless } else { Bound::Unknown };
    };
    let point = Stretch::point(block.start, block.end);
    let whole = point.join(out, visits).join(back, &point);
    // A lunch inside the trip can hide its own length of waiting from the paid time, but never driving or work.
    let lunch = who.lunch.map_or(0, |lunch| lunch.seconds);
    let paid = (whole.duration - lunch).max(whole.busy) / 60;
    if whole.warp > 0 || paid > who.max_paid {
        return Bound::Hopeless;
    }
    // The overtime of a timing is not known here; pricing every minute at the cheaper rate stays below any split.
    let rates = &problem.rates;
    let hourly =
        if who.max_overtime > 0 { rates.regular_hourly.min(rates.overtime_hourly) } else { rates.regular_hourly };
    Bound::Cost(numerator(&Rates { regular_hourly: hourly, ..*rates }, paid, 0, whole.meters))
}

/// Bounds a whole route from nothing, for tests and for building a route's stretches.
#[must_use]
pub fn bound_route(problem: &Problem, technician: usize, route: &[usize]) -> Bound {
    let Some((&first, rest)) = route.split_first() else { return Bound::Cost(0) };
    if problem.technicians[technician].blocks.len() > 1 {
        // Time off may also send the technician home between two visits no road connects.
        return Bound::Unknown;
    }
    let mut whole = Stretch::visit(problem, first);
    let mut at = first;
    for &visit in rest {
        let Some(road) = problem.onward(problem.place(at), visit) else { return Bound::Hopeless };
        whole = whole.join(road, &Stretch::visit(problem, visit));
        at = visit;
    }
    match (problem.onward(technician, first), problem.homeward(at, technician)) {
        (Some(out), Some(back)) => bound(problem, technician, out, &whole, back),
        _ => Bound::Hopeless,
    }
}
