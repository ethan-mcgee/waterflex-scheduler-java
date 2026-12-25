//! Exact timing of one technician's visits in a given order: when to leave, where to eat and which working interval to
//! do each job in, for the least value ([`crate::cost`]).
//!
//! A *trip* is one working interval's run of visits, from the start point to the end point. A trip is walked at its
//! earliest, and leaving later then only absorbs waiting. The policy lets a technician leave later than the late-arrival
//! buffer allows for free only when the trip is over the paid limit otherwise. So the best departure is known without
//! trying the others: as late as is free, or the first later minute that is within the limit. Only a day split by time
//! off weighs trips against each other, because their minutes share one paid limit.

use crate::cost::numerator;
use crate::day::LunchOrder;
use crate::problem::{Block, Lunch, Problem, Technician};
use smallvec::{SmallVec, smallvec};
use std::cmp::Ordering;

/// Where a trip takes the lunch. Positions count along the whole route.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// At the start point, before leaving.
    Start,
    /// At the customer in this position, before the job.
    Before(usize),
    /// At the customer in this position, after the job.
    After(usize),
    /// At the end point, after returning.
    End,
}

/// One working interval's run of visits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Trip {
    /// The working interval.
    pub block: usize,
    /// The first visit's position in the route.
    pub first: usize,
    /// The position after the last visit's.
    pub end: usize,
    /// Where the lunch is taken, when it falls in this working interval.
    pub place: Option<Place>,
    /// Minutes the departure is later than the earliest sensible one.
    delay: i64,
    /// When the technician leaves the start point.
    pub departure: i64,
    /// When the technician is back at the end point.
    pub returned: i64,
}

/// A route's best timing and what it uses.
#[derive(Debug, Clone)]
pub struct Timing {
    /// The objective: overtime, buffer and cost as one integer.
    pub value: i128,
    /// Minutes past the shift's end.
    pub overtime: i64,
    /// Seconds of late-arrival buffer.
    pub buffer: i64,
    /// Paid minutes, without the lunch.
    pub paid: i64,
    /// Road meters.
    pub meters: i64,
    /// Buffered driving minutes.
    pub drive: i64,
    /// Minutes of paid waiting.
    pub waiting: i64,
    /// The exact cost, as a numerator.
    pub cost: i64,
    /// When the lunch starts, on a day with one.
    pub lunch: Option<i64>,
    /// The trips, in order.
    pub trips: SmallVec<[Trip; 1]>,
}

impl Timing {
    fn idle(lunch: Option<i64>) -> Self {
        Self {
            value: 0,
            overtime: 0,
            buffer: 0,
            paid: 0,
            meters: 0,
            drive: 0,
            waiting: 0,
            cost: 0,
            lunch,
            trips: smallvec![],
        }
    }

    /// This timing followed by one more trip.
    fn then(&self, trip: &Self) -> Self {
        let mut trips = self.trips.clone();
        trips.extend_from_slice(&trip.trips);
        Self {
            value: self.value + trip.value,
            overtime: self.overtime + trip.overtime,
            buffer: self.buffer + trip.buffer,
            paid: self.paid + trip.paid,
            meters: self.meters + trip.meters,
            drive: self.drive + trip.drive,
            waiting: self.waiting + trip.waiting,
            cost: self.cost + trip.cost,
            lunch: trip.lunch.or(self.lunch),
            trips,
        }
    }

    fn fits(&self, technician: &Technician) -> bool {
        self.paid <= technician.max_paid && self.overtime <= technician.max_overtime
    }

    /// Which departures are earlier; with the same ones, fewer trips come first.
    fn departures(&self, other: &Self) -> Ordering {
        self.trips.iter().map(|trip| trip.departure).cmp(other.trips.iter().map(|trip| trip.departure))
    }

    /// The order timings are chosen in: the value, then less waiting, fewer paid minutes, leaving earlier, eating earlier.
    fn order(&self, other: &Self) -> Ordering {
        (self.value, self.waiting, self.paid)
            .cmp(&(other.value, other.waiting, other.paid))
            .then_with(|| self.departures(other))
            .then_with(|| self.lunch.cmp(&other.lunch))
    }

    /// Whether whatever follows, `other` can never end better: it is worth no less and leaves no more of either limit.
    fn dominates(&self, other: &Self) -> bool {
        let limits = self.paid <= other.paid && self.overtime <= other.overtime;
        let ties = || {
            self.waiting <= other.waiting
                && self.trips.len() == other.trips.len()
                && self.departures(other).is_le()
                && self.lunch <= other.lunch
        };
        limits && (self.value < other.value || (self.value == other.value && ties()))
    }
}

/// The best timing of these visits in this order, or `None` when no timing keeps every rule. Qualifications are not a
/// question of timing: see [`Problem::qualified`].
#[must_use]
pub fn solve(problem: &Problem, technician: usize, route: &[usize]) -> Option<Timing> {
    let who = &problem.technicians[technician];
    if route.is_empty() {
        return Some(Timing::idle(who.lunch.map(|lunch| lunch.earliest)));
    }
    match who.blocks.len() {
        0 => None,
        1 => {
            let walk = Walk::new(problem, technician, route, 0, 0);
            walk.whole().map(|ending| walk.written(route.len(), &ending))
        }
        _ => {
            let (usual, refused) = split(problem, technician, route, false);
            if refused { split(problem, technician, route, true).0 } else { usual }
        }
    }
}

/// The value of [`solve`]'s timing, for a search that weighs many routes and keeps few.
#[inline]
pub(crate) fn value(problem: &Problem, technician: usize, route: &[usize]) -> Option<i128> {
    if route.is_empty() || problem.technicians[technician].blocks.len() != 1 {
        return solve(problem, technician, route).map(|timing| timing.value);
    }
    Walk::new(problem, technician, route, 0, 0).whole().map(|ending| ending.value)
}

/// When the technician arrives at each visit of the route.
#[must_use]
pub fn arrivals(problem: &Problem, technician: usize, route: &[usize], timing: &Timing) -> Vec<i64> {
    let mut all = Vec::with_capacity(route.len());
    for trip in &timing.trips {
        let walk = Walk::new(problem, technician, route, trip.block, trip.first);
        let (stops, _) = walk.stops(trip.place, trip.end);
        all.extend(stops.iter().map(|stop| stop.after(trip.delay)));
    }
    all
}

/// The best way to spread the route over several working intervals, and whether some way was refused for paid minutes
/// that a later departure could still save. With `every`, every departure that absorbs waiting is tried.
fn split(problem: &Problem, technician: usize, route: &[usize], every: bool) -> (Option<Timing>, bool) {
    let who = &problem.technicians[technician];
    let mut refused = false;
    // The timings worth keeping, by how many visits they have done.
    let mut done: Vec<Vec<Timing>> = vec![Vec::new(); route.len() + 1];
    done[0].push(Timing::idle(None));
    for block in 0..who.blocks.len() {
        let eats = who.lunch.filter(|lunch| lunch.block == block);
        let mut next: Vec<Vec<Timing>> = vec![Vec::new(); route.len() + 1];
        for first in 0..=route.len() {
            if done[first].is_empty() {
                continue;
            }
            for before in &done[first] {
                // Staying in for this interval: a lunch that falls in it is eaten as early as it may be.
                let lunch = eats.map(|lunch| lunch.earliest).or(before.lunch);
                keep(&mut next[first], Timing { lunch, ..before.clone() });
            }
            if first == route.len() {
                continue;
            }
            let walk = Walk::new(problem, technician, route, block, first);
            walk.trips(every, |end, trip| {
                for before in &done[first] {
                    let joined = before.then(&trip);
                    if joined.fits(who) {
                        keep(&mut next[end], joined);
                    } else {
                        let over = joined.paid - who.max_paid;
                        refused |= problem.buffered && over > 0 && over <= joined.waiting;
                    }
                }
            });
        }
        done = next;
    }
    (done.pop().and_then(|whole| whole.into_iter().min_by(Timing::order)), refused)
}

/// Adds a timing unless one there is at least as good whatever follows, and drops those it beats.
fn keep(kept: &mut Vec<Timing>, timing: Timing) {
    if kept.iter().any(|other| other.dominates(&timing)) {
        return;
    }
    kept.retain(|other| !timing.dominates(other));
    kept.push(timing);
}

/// A visit reached as early as possible.
struct Stop {
    arrival: i64,
    /// Waiting minutes up to and at this visit: a departure this much later still arrives at the same time.
    absorbed: i64,
}

impl Stop {
    fn after(&self, delay: i64) -> i64 {
        self.arrival + (delay - self.absorbed).max(0) * 60
    }
}

/// One trip walked at its earliest, as far as it has come.
#[derive(Debug, Clone, Copy)]
struct Lane {
    place: Option<Place>,
    departure: i64,
    /// When the technician is free to go on.
    free: i64,
    drive: i64,
    waiting: i64,
    meters: i64,
    buffer: i64,
    /// Minutes the departure may move later before that costs buffer, breaks a window or makes the lunch late.
    slack: i64,
    ate: Option<i64>,
    /// Waiting minutes up to and at the lunch.
    ate_absorbed: i64,
    /// The place the technician is at.
    at: usize,
}

impl Lane {
    /// Eats at the first moment the lunch allows, or reports that it is too late.
    #[inline(always)]
    fn eat(&mut self, lunch: &Lunch) -> bool {
        let start = self.free.max(lunch.earliest);
        if start > lunch.latest {
            return false;
        }
        self.waiting += (start - self.free) / 60;
        self.slack = self.slack.min((lunch.latest - start) / 60 + self.waiting);
        self.ate = Some(start);
        self.ate_absorbed = self.waiting;
        self.free = start + lunch.seconds;
        true
    }
}

/// How a trip can end, in numbers alone: many are weighed for each one written out.
#[derive(Debug, Clone, Copy)]
struct Ending {
    value: i128,
    overtime: i64,
    buffer: i64,
    paid: i64,
    meters: i64,
    drive: i64,
    waiting: i64,
    cost: i64,
    lunch: Option<i64>,
    place: Option<Place>,
    delay: i64,
    departure: i64,
    returned: i64,
}

impl Ending {
    fn fits(&self, technician: &Technician) -> bool {
        self.paid <= technician.max_paid && self.overtime <= technician.max_overtime
    }

    /// Smaller is better: the order of [`Timing::order`] for a single trip.
    fn order(&self) -> impl Ord + use<> {
        (self.value, self.waiting, self.paid, self.departure, self.lunch)
    }
}

/// The visits from one position on, walked in one working interval.
///
/// A search times millions of routes a second, so the steps of the walk are always inlined into the loop over the lanes.
/// Left to the compiler they are calls, and the search is 7% to 9% slower.
struct Walk<'a> {
    problem: &'a Problem,
    who: &'a Technician,
    technician: usize,
    route: &'a [usize],
    index: usize,
    block: Block,
    first: usize,
    /// The lunch, when it falls in this working interval.
    lunch: Option<Lunch>,
}

impl<'a> Walk<'a> {
    fn new(problem: &'a Problem, technician: usize, route: &'a [usize], index: usize, first: usize) -> Self {
        let who = &problem.technicians[technician];
        let lunch = who.lunch.filter(|lunch| lunch.block == index);
        Self { problem, who, technician, route, index, block: who.blocks[index], first, lunch }
    }

    fn lane(&self, place: Option<Place>) -> Lane {
        Lane {
            place,
            departure: self.block.start,
            free: self.block.start,
            drive: 0,
            waiting: 0,
            meters: 0,
            buffer: 0,
            slack: i64::MAX,
            ate: None,
            ate_absorbed: 0,
            at: self.technician,
        }
    }

    /// Goes on to the visit in this position and does its job, or returns `None` when the lane ends here.
    #[inline(always)]
    fn step(&self, lane: &mut Lane, position: usize) -> Option<Stop> {
        let number = self.route[position];
        let visit = &self.problem.visits[number];
        let leg = self.problem.onward(lane.at, number)?;
        let travel = i64::from(leg.minutes) * 60;
        let eats_before = self.lunch.filter(|_| lane.place == Some(Place::Before(position)));
        if position == self.first {
            // Leave so as to reach the first stop as it opens, or as the lunch does.
            let opens = eats_before.map_or(visit.open, |lunch| lunch.earliest);
            let mut departure = self.block.start.max(opens - travel);
            if let (Some(Place::Start), Some(lunch)) = (lane.place, self.lunch) {
                departure = departure.max(lunch.earliest + lunch.seconds);
            }
            lane.departure = departure;
            lane.free = departure;
        }
        lane.free += travel;
        if let Some(lunch) = eats_before
            && !lane.eat(&lunch)
        {
            return None;
        }
        let arrival = lane.free.max(visit.open);
        if arrival >= visit.close {
            return None;
        }
        lane.waiting += (arrival - lane.free) / 60;
        let stop = Stop { arrival, absorbed: lane.waiting };
        let room = if arrival >= visit.deadline {
            // Already in the buffer: only waiting may be absorbed without using more of it.
            lane.buffer += arrival - visit.deadline + 1;
            0
        } else {
            (visit.deadline - 1 - arrival) / 60
        };
        lane.slack = lane.slack.min(room + lane.waiting);
        lane.free = arrival + visit.seconds;
        lane.drive += i64::from(leg.minutes);
        lane.meters += i64::from(leg.meters);
        lane.at = self.problem.place(number);
        if lane.free > self.block.end {
            return None;
        }
        if let (true, Some(lunch)) = (lane.place == Some(Place::After(position)), self.lunch)
            && (!lane.eat(&lunch) || lane.free > self.block.end)
        {
            return None;
        }
        Some(stop)
    }

    /// The trip back after the visit before `end`, having left this many minutes later than the walk did.
    #[inline(always)]
    fn finish(&self, lane: &Lane, end: usize, delay: i64, buffer: i64) -> Option<Ending> {
        let home = self.problem.homeward(self.route[end - 1], self.technician)?;
        let returned = lane.free + i64::from(home.minutes) * 60;
        if returned > self.block.end {
            return None;
        }
        let departure = lane.departure + delay * 60;
        let mut unpaid = 0;
        let lunch = match (lane.place, self.lunch) {
            (Some(place), Some(lunch)) => Some(match place {
                Place::Start => lunch.earliest,
                Place::End => {
                    let start = returned.max(lunch.earliest);
                    if start > lunch.latest {
                        return None;
                    }
                    start
                }
                Place::Before(_) | Place::After(_) => {
                    unpaid = lunch.seconds / 60;
                    lane.ate? + (delay - lane.ate_absorbed).max(0) * 60
                }
            }),
            _ => None,
        };
        let paid = (returned - departure) / 60 - unpaid;
        let overtime = ((returned - departure.max(self.who.shift_end)) / 60).max(0);
        let meters = lane.meters + i64::from(home.meters);
        let cost = numerator(&self.problem.rates, paid, overtime, meters);
        Some(Ending {
            value: self.problem.weights.value(overtime, buffer, cost),
            overtime,
            buffer,
            paid,
            meters,
            drive: lane.drive + i64::from(home.minutes),
            waiting: lane.waiting - delay,
            cost,
            lunch,
            place: lane.place,
            delay,
            departure,
            returned,
        })
    }

    /// The timing of a trip that ends like this after the visit before `end`.
    fn written(&self, end: usize, ending: &Ending) -> Timing {
        let &Ending { value, overtime, buffer, paid, meters, drive, waiting, cost, lunch, .. } = ending;
        let &Ending { place, delay, departure, returned, .. } = ending;
        let trip = Trip { block: self.index, first: self.first, end, place, delay, departure, returned };
        Timing { value, overtime, buffer, paid, meters, drive, waiting, cost, lunch, trips: smallvec![trip] }
    }

    /// The trip back, leaving as late as is free.
    #[inline]
    fn usual(&self, lane: &Lane, end: usize) -> Option<Ending> {
        self.finish(lane, end, lane.waiting.min(lane.slack).max(0), lane.buffer)
    }

    /// The trip back, leaving later than is free: `None` when that misses a window or the latest lunch.
    fn later(&self, lane: &Lane, end: usize, delay: i64) -> Option<Ending> {
        let (stops, ate) = self.stops(lane.place, end);
        let mut buffer = 0;
        for (stop, &number) in stops.iter().zip(&self.route[self.first..end]) {
            let (arrival, visit) = (stop.after(delay), &self.problem.visits[number]);
            if arrival >= visit.close {
                return None;
            }
            buffer += (arrival - visit.deadline + 1).max(0);
        }
        if let (Some(ate), Some(lunch)) = (ate, self.lunch)
            && ate.after(delay) > lunch.latest
        {
            return None;
        }
        self.finish(lane, end, delay, buffer)
    }

    /// Every stop of the trip at its earliest, and the lunch when it is taken at a customer.
    fn stops(&self, place: Option<Place>, end: usize) -> (Vec<Stop>, Option<Stop>) {
        let mut lane = self.lane(place);
        let mut stops = Vec::with_capacity(end - self.first);
        for position in self.first..end {
            let Some(stop) = self.step(&mut lane, position) else { break };
            stops.push(stop);
        }
        let ate = lane.ate.map(|start| Stop { arrival: start, absorbed: lane.ate_absorbed });
        (stops, ate)
    }

    /// The best end of the whole route in this one interval.
    #[inline]
    fn whole(&self) -> Option<Ending> {
        let end = self.route.len();
        let mut best: Option<Ending> = None;
        self.lanes(|position, lane| {
            if position == end
                && let Some(ending) = self.best(lane, end)
                && best.is_none_or(|known| ending.order() < known.order())
            {
                best = Some(ending);
            }
        });
        best
    }

    /// The lane's best end inside the paid limit.
    #[inline]
    fn best(&self, lane: &Lane, end: usize) -> Option<Ending> {
        let usual = self.usual(lane, end)?;
        if usual.fits(self.who) {
            return Some(usual);
        }
        let over = usual.paid - self.who.max_paid;
        if !self.problem.buffered || over <= 0 || over > usual.waiting {
            return None;
        }
        // Each minute later uses more buffer and saves one paid minute, so the first that fits is the best. Only a trip
        // that leaves after the shift's end also saves overtime by leaving later, and then every minute is tried.
        let first = lane.waiting - usual.waiting + over;
        let ending = self.later(lane, end, first)?;
        debug_assert!(ending.fits(self.who), "the working interval ends where the overtime does");
        if ending.overtime == 0 {
            return Some(ending);
        }
        let rest = (first + 1..=lane.waiting).map_while(|delay| self.later(lane, end, delay));
        std::iter::once(ending).chain(rest).min_by_key(Ending::order)
    }

    /// Hands over every trip worth weighing: one for each number of visits done and each place to eat, leaving as late
    /// as is free or, with `every`, at each later minute as well.
    fn trips(&self, every: bool, mut each: impl FnMut(usize, Timing)) {
        self.lanes(|end, lane| {
            let Some(usual) = self.usual(lane, end) else { return };
            let free = lane.waiting - usual.waiting;
            each(end, self.written(end, &usual));
            if every {
                for delay in free + 1..=lane.waiting {
                    let Some(ending) = self.later(lane, end, delay) else { break };
                    each(end, self.written(end, &ending));
                }
            }
        });
    }

    /// Walks every place the lunch may be taken at once, and shows each lane still going after each visit.
    fn lanes(&self, mut each: impl FnMut(usize, &Lane)) {
        let end = self.route.len();
        let Some(lunch) = self.lunch else {
            let mut lane = self.lane(None);
            for position in self.first..end {
                if self.step(&mut lane, position).is_none() {
                    return;
                }
                each(position + 1, &lane);
            }
            return;
        };
        // The lane that eats only after returning is every other lane up to its lunch, and never later than any.
        let mut plain = self.lane(Some(Place::End));
        let mut lanes: SmallVec<[Lane; 12]> = smallvec![self.lane(Some(Place::Start))];
        for position in self.first..end {
            if position == self.first || plain.free <= lunch.latest {
                let place = match lunch.order {
                    LunchOrder::LunchThenDrive => Place::After(position),
                    LunchOrder::DriveThenLunch => Place::Before(position),
                };
                lanes.push(Lane { place: Some(place), ..plain });
            }
            if self.step(&mut plain, position).is_none() {
                return;
            }
            lanes.retain(|lane| self.step(lane, position).is_some());
            for lane in &lanes {
                each(position + 1, lane);
            }
            each(position + 1, &plain);
        }
    }
}
