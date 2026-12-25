//! Finds arrival windows for a new job: the cheapest place for it in each window that may be offered, and then the offers
//! that can all be held at once.
//!
//! A date is searched as a sequence of arrangements of its visits. The first is the day as it stands. The others move,
//! swap and turn around visits of a few promising technicians, and go on from the cheapest arrangements that hold. The
//! job is tried in every place of each. An arrangement costs the same whatever the window, so all windows of a date share
//! one sequence, and a route costs the same whoever does the rest, so each route is timed once with the job in every
//! place and window, however many arrangements contain it.
//!
//! A place counts when the whole day still holds, with the slots held for other customers and without them, and uses no
//! more late-arrival buffer than it does now. The place that adds the fewest whole cents wins. Fairness only decides
//! between equal ones: of the technicians whose day changes, the busiest should be as little busy as can be.

use crate::checker::{Plan, check};
use crate::cost::cents;
use crate::day::{Day, Refused, Span};
use crate::fairness::Share;
use crate::plan::Route;
use crate::problem::Problem;
use crate::segment::Bound;
use crate::timing::solve;
use std::cmp::Reverse;
use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

/// One date to search.
#[derive(Debug, Clone)]
pub struct Date {
    /// The day as it stands, slots held for other customers included. Its last visits are the job, once for each offer
    /// that may be made: in nobody's route, each with a window of the offered length.
    pub day: Day,
    /// How many of the last visits are the job.
    pub copies: usize,
    /// The visits that are held slots and not appointments, as positions in [`Day::visits`].
    pub held: Vec<usize>,
    /// When the windows that may be offered start, in order.
    pub starts: Vec<i64>,
    /// For each technician the least road seconds the job adds to their route, or `None` when no roads lead there and on.
    pub detours: Vec<Option<i64>>,
}

/// How far a search looks.
#[derive(Debug, Clone, Copy)]
pub struct Reach {
    /// The technicians whose visits may move.
    pub technicians: usize,
    /// How many moves may follow each other.
    pub moves: usize,
    /// How many arrangements to go on from after each move but the last.
    pub kept: usize,
    /// The arrangements to weigh for one date, the day as it stands included.
    pub arrangements: usize,
}

impl Default for Reach {
    /// The limits of the Java scheduler.
    fn default() -> Self {
        Self { technicians: 6, moves: 2, kept: 8, arrangements: 500 }
    }
}

impl Reach {
    /// The same reach, but no visit moves: only the day as it stands is weighed.
    #[must_use]
    pub fn standing(self) -> Self {
        Self { arrangements: 1, ..self }
    }
}

/// A place for the job, with the other visits arranged around it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Slot {
    /// What the job adds to the cost of the day, in whole cents.
    pub cents: i64,
    /// Of the technicians whose day changes, how busy the busiest is with the job and without the held slots.
    pub busiest: Share,
    /// Who does the job.
    pub technician: usize,
    /// The job's position in their route.
    pub position: usize,
    /// Every technician's other visits, in order.
    pub routes: Vec<Vec<usize>>,
}

/// What a search found for one date.
#[derive(Debug, Clone)]
pub struct Found {
    /// The technicians whose visits may move, the most promising first.
    pub shortlist: Vec<usize>,
    /// For each window the best place, and after it the best place in the day as it stands when that is another one.
    pub windows: Vec<Vec<Slot>>,
    /// Whether everything within reach was weighed.
    pub finished: bool,
}

/// Searches every date for places in its windows. However soon it is told to stop, it has looked at each date as it
/// stands. After that the dates take turns, one arrangement at a time.
///
/// # Errors
/// When a date breaks the contract of [`Date`] or its day does not hold as it stands.
pub fn search(dates: &[Date], reach: Reach, stop: impl Fn() -> bool) -> Result<Vec<Found>, Refused> {
    let mut searches = dates.iter().map(|date| Search::new(date, reach)).collect::<Result<Vec<_>, _>>()?;
    let mut working: Vec<&mut Search> = searches.iter_mut().filter(|search| !search.finished).collect();
    while !working.is_empty() && !stop() {
        working.retain_mut(|search| {
            if !stop() {
                search.step();
            }
            !search.finished
        });
    }
    Ok(searches.into_iter().map(Search::found).collect())
}

/// A window to offer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Offer {
    /// The date, as a position in the dates searched.
    pub date: usize,
    /// When the window starts.
    pub start: i64,
    /// Who would do the job.
    pub technician: usize,
    /// The copy of the job that holds the slot, as a position in [`Day::visits`].
    pub visit: usize,
    /// What it adds to the cost of the day, in whole cents.
    pub cents: i64,
}

/// Offers that can all be held at once.
#[derive(Debug, Clone, Default)]
pub struct Offers {
    /// The offers, the best first.
    pub offers: Vec<Offer>,
    /// The day of each date that has offers, with all of them in place.
    pub days: BTreeMap<usize, Plan>,
}

/// Chooses up to `most` windows to offer, the cheapest first. The customer takes one of them, but until then all are held,
/// so those on one date share an arrangement of the other visits and the day holds with every one in place.
///
/// # Errors
/// When a chosen day breaks a rule, which would be a mistake in the engine.
pub fn offer(dates: &[Date], found: &[Found], most: usize) -> Result<Offers, Refused> {
    let mut slots: Vec<(usize, i64, &Slot)> = Vec::new();
    for (number, (date, found)) in dates.iter().zip(found).enumerate() {
        let windows = date.starts.iter().zip(&found.windows);
        slots.extend(windows.flat_map(|(&start, window)| window.iter().map(move |slot| (number, start, slot))));
    }
    slots.sort_by_key(|&(date, start, slot)| (slot.cents, slot.busiest, date, start, slot.technician, slot.position));
    let (mut offers, mut standing) = (Vec::new(), BTreeMap::new());
    // The two places of a window arrange the other visits differently, so no window is offered twice.
    for (number, start, slot) in slots {
        if offers.len() == most {
            break;
        }
        let held = match standing.entry(number) {
            std::collections::btree_map::Entry::Occupied(held) => held.into_mut(),
            std::collections::btree_map::Entry::Vacant(free) => free.insert(Held::new(&dates[number], slot)?),
        };
        if let Some(visit) = held.add(start, slot) {
            offers.push(Offer { date: number, start, technician: slot.technician, visit, cents: slot.cents });
        }
    }
    let days = standing.into_iter().map(|(number, held)| Ok((number, held.plan()?))).collect::<Result<_, Refused>>()?;
    Ok(Offers { offers, days })
}

/// A date while its offers are chosen.
struct Held {
    /// The day with the window of each copy of the job where it is held.
    day: Day,
    problem: Problem,
    /// The other visits as the first offer on the date arranged them.
    others: Vec<Vec<usize>>,
    routes: Vec<Vec<usize>>,
    /// The copies of the job not used yet.
    copies: std::ops::Range<usize>,
}

impl Held {
    fn new(date: &Date, slot: &Slot) -> Result<Self, Refused> {
        let visits = date.day.visits.len();
        Ok(Self {
            problem: Problem::new(&date.day)?,
            day: date.day.clone(),
            others: slot.routes.clone(),
            routes: slot.routes.clone(),
            copies: visits - date.copies..visits,
        })
    }

    /// Holds this slot too, before the same visit as when it was found. `None` when the others are arranged differently
    /// or the route does not hold any more.
    fn add(&mut self, start: i64, slot: &Slot) -> Option<usize> {
        if slot.routes != self.others {
            return None;
        }
        let visit = self.copies.next()?;
        let mut route = self.routes[slot.technician].clone();
        let next = slot.routes[slot.technician].get(slot.position);
        let position = next.and_then(|next| route.iter().position(|other| other == next)).unwrap_or(route.len());
        route.insert(position, visit);
        self.problem.promise(visit, start);
        if solve(&self.problem, slot.technician, &route).is_none() {
            self.copies.start = visit;
            return None;
        }
        let window = &mut self.day.visits[visit].window;
        *window = Span { start, end: start + window.end - window.start };
        self.routes[slot.technician] = route;
        Some(visit)
    }

    /// The whole day, checked on its own against the facts.
    fn plan(self) -> Result<Plan, Refused> {
        let plan = Plan::new(&self.problem, self.routes.iter().map(Vec::as_slice))
            .ok_or_else(|| Refused("a day with offers does not hold".into()))?;
        check(&self.day, &plan)
            .map_err(|broken| Refused(format!("a day with offers breaks a rule: {}", broken.join("; "))))?;
        Ok(plan)
    }
}

/// What a route takes.
#[derive(Debug, Clone, Copy)]
struct Part {
    /// The exact cost, as a numerator.
    cost: i64,
    /// Seconds of late-arrival buffer.
    buffer: i64,
    /// Paid minutes once the held slots are gone.
    work: i64,
}

/// A place for the job in a route and a window.
#[derive(Debug, Clone, Copy)]
struct Place {
    window: usize,
    position: usize,
    /// What the route takes with the job.
    part: Part,
}

/// One order of a technician's visits.
#[derive(Debug)]
struct Line {
    route: Route,
    /// `None` when it does not hold, with the held slots or without them.
    part: Option<Part>,
    /// Every place that holds, once it was asked for.
    places: Option<Vec<Place>>,
}

/// The [`Line`] of each technician.
type Arrangement = Rc<[usize]>;

/// The best place found for a window.
#[derive(Debug, Clone)]
struct Best {
    cents: i64,
    busiest: Share,
    technician: usize,
    position: usize,
    arrangement: Arrangement,
}

/// A visit's place in an arrangement: whose route and where in it.
type Spot = (usize, usize);

/// A step to the next arrangement. Positions are those before it.
#[derive(Debug, Clone, Copy)]
enum Move {
    /// The visit goes before the one in the other spot, or to the end of that route.
    Relocate(Spot, Spot),
    /// The two visits change places.
    Swap(Spot, Spot),
    /// The visits from the spot up to the position are done in the opposite order.
    Reverse(Spot, usize),
}

/// One date's search.
struct Search<'a> {
    date: &'a Date,
    reach: Reach,
    problem: Problem,
    job: usize,
    held: Vec<bool>,
    lines: Vec<Line>,
    numbers: HashMap<(usize, Vec<usize>), usize>,
    /// The day as it stands, what it costs and the late-arrival buffer it uses.
    standing: Arrangement,
    cents: i64,
    buffer: i64,
    /// The technicians who can do the job at all.
    able: Vec<usize>,
    shortlist: Vec<usize>,
    best: Vec<Option<Best>>,
    /// The best places in the day as it stands.
    first: Vec<Option<Best>>,
    /// The arrangements weighed, whether or not they hold.
    seen: HashSet<Arrangement>,
    /// Those of this step that hold, with their exact cost.
    ranked: Vec<(i64, Arrangement)>,
    /// How many moves they are away from the day as it stands.
    depth: usize,
    /// The arrangement being changed, what is left to try on it, and the ones to change after it.
    base: Arrangement,
    moves: std::vec::IntoIter<Move>,
    bases: std::vec::IntoIter<Arrangement>,
    finished: bool,
}

impl<'a> Search<'a> {
    fn new(date: &'a Date, reach: Reach) -> Result<Self, Refused> {
        let day = &date.day;
        let problem = Problem::new(day)?;
        let visits = day.visits.len().checked_sub(date.copies).filter(|_| date.copies > 0);
        let job = visits.ok_or_else(|| Refused("a booking search needs the job among the visits".into()))?;
        let known = date.held.iter().all(|&visit| visit < job) && date.detours.len() == day.technicians.len();
        let free = day.technicians.iter().all(|who| who.locked == 0 && who.route.iter().all(|&visit| visit < job));
        let regular = day.technicians.iter().all(|who| who.max_overtime_minutes == 0);
        if !known || !free || !regular {
            return Err(Refused("a booking search takes no overtime, no locked visits and the job in no route".into()));
        }
        let mut held = vec![false; day.visits.len()];
        date.held.iter().for_each(|&visit| held[visit] = true);
        let nobody: Arrangement = Rc::from([]);
        let mut search = Self {
            date,
            reach,
            job,
            held,
            lines: Vec::new(),
            numbers: HashMap::new(),
            standing: nobody.clone(),
            cents: 0,
            buffer: 0,
            able: (0..day.technicians.len())
                .filter(|&who| problem.technicians[who].capacity > 0 && problem.qualified(who, job))
                .collect(),
            problem,
            shortlist: Vec::new(),
            best: vec![None; date.starts.len()],
            first: Vec::new(),
            seen: HashSet::new(),
            ranked: Vec::new(),
            depth: 0,
            base: nobody,
            moves: Vec::new().into_iter(),
            bases: Vec::new().into_iter(),
            finished: true,
        };
        search.stand()?;
        Ok(search)
    }

    /// Times the day as it stands and tries the job in it. Nothing is searched when it has no windows, or when it would not
    /// hold any more once the held slots end: whatever is offered has to hold then as well.
    fn stand(&mut self) -> Result<(), Refused> {
        let mut cost = 0;
        for (technician, who) in self.date.day.technicians.iter().enumerate() {
            let timing = solve(&self.problem, technician, &who.route)
                .ok_or_else(|| Refused(format!("the route of technician {} does not hold", who.id)))?;
            cost += timing.cost;
            self.buffer += timing.buffer;
        }
        self.cents = cents(cost);
        let routes: Vec<Vec<usize>> = self.date.day.technicians.iter().map(|who| who.route.clone()).collect();
        self.standing = routes.into_iter().enumerate().map(|(who, visits)| self.number(who, visits)).collect();
        if !self.standing.iter().all(|&line| self.lines[line].part.is_some()) {
            return Ok(());
        }
        self.shortlist = self.promising();
        if !(self.date.starts.is_empty() || self.able.is_empty()) {
            let standing = self.standing.clone();
            self.seen.insert(standing.clone());
            self.weigh(&standing, &self.able.clone());
            self.first = self.best.clone();
            self.bases = vec![standing].into_iter();
            self.depth = 1;
            self.finished = self.reach.arrangements <= 1;
        }
        Ok(())
    }

    /// Weighs the next arrangement.
    fn step(&mut self) {
        let Some(next) = self.next() else {
            self.finished = true;
            return;
        };
        // Another way to an arrangement that was weighed before costs nothing.
        if self.seen.insert(next.clone()) && next.iter().all(|&line| self.lines[line].part.is_some()) {
            let cost = self.parts(&next).map(|part| part.cost).sum();
            self.ranked.push((cost, next.clone()));
            let able: Vec<usize> = self.shortlist.iter().copied().filter(|who| self.able.contains(who)).collect();
            self.weigh(&next, &able);
        }
        self.finished = self.seen.len() >= self.reach.arrangements;
    }

    /// The next arrangement, or `None` when there is none within reach.
    fn next(&mut self) -> Option<Arrangement> {
        loop {
            if let Some(change) = self.moves.next() {
                return Some(self.changed(change));
            }
            if let Some(base) = self.bases.next() {
                self.moves = self.moves(&base).into_iter();
                self.base = base;
                continue;
            }
            if self.depth >= self.reach.moves || self.ranked.is_empty() {
                return None;
            }
            // The sort is stable: of two that cost the same, the one found first comes first.
            self.ranked.sort_by_key(|&(cost, _)| cost);
            self.ranked.truncate(self.reach.kept);
            self.bases = self.ranked.drain(..).map(|(_, base)| base).collect::<Vec<_>>().into_iter();
            self.depth += 1;
        }
    }

    fn parts(&self, arrangement: &[usize]) -> impl Iterator<Item = Part> {
        arrangement.iter().filter_map(|&line| self.lines[line].part)
    }

    /// Tries the job in every place of these technicians' routes. The arrangement holds without it.
    fn weigh(&mut self, arrangement: &Arrangement, technicians: &[usize]) {
        for &technician in technicians {
            self.place(technician, arrangement[technician]);
        }
        let share = |who: usize, work| Share { paid: work, capacity: self.problem.technicians[who].capacity };
        let (cost, buffer) = self.parts(arrangement).fold((0, 0), |sum, part| (sum.0 + part.cost, sum.1 + part.buffer));
        for &technician in technicians {
            let line = &self.lines[arrangement[technician]];
            let (Some(without), Some(places)) = (line.part, &line.places) else { continue };
            for &Place { window, position, part } in places {
                let added = cents(cost - without.cost + part.cost) - self.cents;
                let known = self.best[window].as_ref();
                if buffer - without.buffer + part.buffer > self.buffer || known.is_some_and(|best| added > best.cents) {
                    continue;
                }
                let others = arrangement.iter().zip(self.standing.iter()).enumerate();
                let changed = others.filter(|&(who, (now, before))| who != technician && now != before);
                let busiest = changed
                    .filter_map(|(who, (&now, _))| self.lines[now].part.map(|part| share(who, part.work)))
                    .fold(share(technician, part.work), Share::max);
                let better = known.is_none_or(|best| {
                    (added, busiest, technician, position) < (best.cents, best.busiest, best.technician, best.position)
                });
                if better {
                    let arrangement = arrangement.clone();
                    self.best[window] = Some(Best { cents: added, busiest, technician, position, arrangement });
                }
            }
        }
    }

    /// Finds every place for the job in this route, once.
    fn place(&mut self, technician: usize, line: usize) {
        let Line { route, part: Some(_), places: places @ None } = &mut self.lines[line] else { return };
        let mut found = Vec::new();
        let mut order = Vec::with_capacity(route.visits.len() + 1);
        order.push(self.job);
        order.extend_from_slice(&route.visits);
        for position in 0..=route.visits.len() {
            if position > 0 {
                order.swap(position - 1, position);
            }
            for (window, &start) in self.date.starts.iter().enumerate() {
                self.problem.promise(self.job, start);
                if route.bound_with(&self.problem, technician, self.job, position) != Bound::Hopeless
                    && let Some(part) = part(&self.problem, &self.held, technician, &order)
                {
                    found.push(Place { window, position, part });
                }
            }
        }
        *places = Some(found);
    }

    /// The number of the line with these visits, which is timed when it is new.
    fn number(&mut self, technician: usize, visits: Vec<usize>) -> usize {
        match self.numbers.entry((technician, visits)) {
            Entry::Occupied(known) => *known.get(),
            Entry::Vacant(new) => {
                let mut route = Route::new(new.key().1.clone());
                let part = part(&self.problem, &self.held, technician, &route.visits)
                    .filter(|_| route.measure(&self.problem, technician));
                self.lines.push(Line { route, part, places: None });
                *new.insert(self.lines.len() - 1)
            }
        }
    }

    fn visits<'s>(&'s self, arrangement: &[usize], technician: usize) -> &'s [usize] {
        &self.lines[arrangement[technician]].route.visits
    }

    /// The technicians whose visits may move. First come those the job takes least out of their way, then those with work
    /// that fewest others can do, then those with the most time left. The least busy one who can do the job is always
    /// the first of all.
    fn promising(&self) -> Vec<usize> {
        let technicians = &self.date.day.technicians;
        let capacity = |who: usize| self.problem.technicians[who].capacity;
        let share = |who: usize| {
            let work = self.lines[self.standing[who]].part.map_or(0, |part| part.work);
            Share { paid: work, capacity: capacity(who) }
        };
        let working: Vec<usize> = (0..technicians.len()).filter(|&who| capacity(who) > 0).collect();
        let able_to_do = |visit: usize| working.iter().filter(|&&who| self.problem.qualified(who, visit)).count();
        let mut all = working.clone();
        all.sort_by_cached_key(|&who| {
            let detour = self.date.detours[who];
            let rarest = technicians[who].route.iter().chain([&self.job]).map(|&visit| able_to_do(visit)).min();
            let share = share(who);
            ((detour.is_none(), detour), rarest, Reverse(share.capacity - share.paid), share, who)
        });
        if let Some(&least) = self.able.iter().min_by_key(|&&who| (share(who), who)) {
            all.retain(|&who| who != least);
            all.insert(0, least);
        }
        all.truncate(self.reach.technicians);
        all
    }

    /// The moves of an arrangement in the order they are tried: relocations, swaps and reversals take turns, each in the
    /// order of the shortlist. This is the order of the Java scheduler, so that both weigh the same arrangements at the
    /// same limits. A swap comes up once from either side.
    fn moves(&self, base: &[usize]) -> Vec<Move> {
        let most = self.reach.arrangements;
        let route = |who: usize| self.visits(base, who);
        let able = |who: usize, (from, index): Spot| self.problem.qualified(who, route(from)[index]);
        let spots = || self.shortlist.iter().flat_map(|&who| (0..route(who).len()).map(move |index| (who, index)));
        let ends = || self.shortlist.iter().flat_map(|&who| (0..=route(who).len()).map(move |index| (who, index)));
        let relocations = spots().flat_map(|from| {
            let elsewhere = move |to: &Spot| to.0 != from.0 || (to.1 != from.1 && to.1 != from.1 + 1);
            ends().filter(elsewhere).filter(move |to| able(to.0, from)).map(move |to| Move::Relocate(from, to))
        });
        let swaps = spots().flat_map(|one| {
            let fits = move |other: &Spot| one != *other && able(other.0, one) && able(one.0, *other);
            spots().filter(fits).map(move |other| Move::Swap(one, other))
        });
        let reversals =
            spots().flat_map(|spot| (spot.1 + 2..=route(spot.0).len()).map(move |end| Move::Reverse(spot, end)));
        let mut turns: [Box<dyn Iterator<Item = Move>>; 3] =
            [Box::new(relocations), Box::new(swaps), Box::new(reversals)];
        let mut all = Vec::new();
        loop {
            let before = all.len();
            for turn in &mut turns {
                all.extend(turn.next().filter(|_| all.len() < most));
            }
            if all.len() == before {
                return all;
            }
        }
    }

    /// The arrangement being changed, after this move.
    fn changed(&mut self, change: Move) -> Arrangement {
        let base = self.base.clone();
        let mut next = base.to_vec();
        let mut one;
        match change {
            Move::Relocate((from, index), (to, position)) => {
                one = self.visits(&base, from).to_vec();
                let visit = one.remove(index);
                if from == to {
                    one.insert(position - usize::from(position > index), visit);
                } else {
                    let mut other = self.visits(&base, to).to_vec();
                    other.insert(position, visit);
                    next[to] = self.number(to, other);
                }
                next[from] = self.number(from, one);
            }
            Move::Swap((from, index), (to, position)) => {
                one = self.visits(&base, from).to_vec();
                if from == to {
                    one.swap(index, position);
                } else {
                    let mut other = self.visits(&base, to).to_vec();
                    std::mem::swap(&mut one[index], &mut other[position]);
                    next[to] = self.number(to, other);
                }
                next[from] = self.number(from, one);
            }
            Move::Reverse((from, index), end) => {
                one = self.visits(&base, from).to_vec();
                one[index..end].reverse();
                next[from] = self.number(from, one);
            }
        }
        next.into()
    }

    fn found(self) -> Found {
        let slot = |best: &Best| Slot {
            cents: best.cents,
            busiest: best.busiest,
            technician: best.technician,
            position: best.position,
            routes: (0..best.arrangement.len()).map(|who| self.visits(&best.arrangement, who).to_vec()).collect(),
        };
        let windows = self.best.iter().enumerate().map(|(window, best)| {
            let first = self.first.get(window).and_then(Option::as_ref);
            let moved = best.as_ref().filter(|best| best.arrangement != self.standing);
            moved.into_iter().chain(first).map(slot).collect()
        });
        Found { windows: windows.collect(), finished: self.finished, shortlist: self.shortlist }
    }
}

/// What these visits take, when they hold in this order with the held slots and without them.
fn part(problem: &Problem, held: &[bool], technician: usize, visits: &[usize]) -> Option<Part> {
    let timing = solve(problem, technician, visits)?;
    let work = if visits.iter().any(|&visit| held[visit]) {
        let confirmed: Vec<usize> = visits.iter().copied().filter(|&visit| !held[visit]).collect();
        solve(problem, technician, &confirmed)?.paid
    } else {
        timing.paid
    };
    Some(Part { cost: timing.cost, buffer: timing.buffer, work })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::day::{Leg, Rates, Technician, VERSION, Visit};

    /// Two technicians with four and two visits that fit in any order, and the job.
    fn date() -> Date {
        let day = Span { start: 0, end: 36_000 };
        let who = |id: &str, route: Vec<usize>| Technician {
            id: id.into(),
            shift: day,
            max_paid_minutes: 600,
            max_overtime_minutes: 0,
            services: vec!["s".into()],
            absences: Vec::new(),
            lunch: None,
            route,
            locked: 0,
            regular_minutes: None,
            capacity: None,
        };
        let visit = |id: usize| Visit {
            id: id.to_string(),
            service: "s".into(),
            minutes: 20,
            window: day,
            prize: None,
            load: None,
            starts_with: None,
        };
        let road = Some(Leg { minutes: 5, meters: 4_000 });
        let day = Day {
            version: VERSION,
            name: "moves".into(),
            rates: Rates { regular_hourly: 300_000, overtime_hourly: 450_000, mileage_per_mile: 6_700 },
            arrival_buffer: None,
            technicians: vec![who("a", vec![0, 1, 2, 3]), who("b", vec![4, 5])],
            visits: (0..7).map(visit).collect(),
            onward: vec![vec![road; 7]; 9],
            homeward: vec![vec![road; 2]; 7],
        };
        Date { day, copies: 1, held: Vec::new(), starts: vec![0], detours: vec![Some(600); 2] }
    }

    #[test]
    fn a_moved_visit_goes_where_the_move_says() {
        let date = date();
        let mut search = Search::new(&date, Reach::default()).expect("a day that holds");
        let standing = search.standing.clone();
        search.base = standing.clone();
        let moves = search.moves(&standing);
        let mut relocated = 0;
        for change in moves {
            let Move::Relocate((from, index), (to, position)) = change else { continue };
            let visit = search.visits(&standing, from)[index];
            let next = search.visits(&standing, to).get(position).copied();
            let after = search.changed(change);
            let route = search.visits(&after, to);
            let place = route.iter().position(|&other| other == visit).expect("the visit in its new route");
            assert_eq!(route.get(place + 1).copied(), next, "{change:?} makes {route:?}");
            assert_ne!(after, standing, "{change:?}");
            relocated += 1;
        }
        // Each of the four can go to three other places at home and three with the other technician, and so on.
        assert_eq!(relocated, 4 * (3 + 3) + 2 * (1 + 5));
    }
}
