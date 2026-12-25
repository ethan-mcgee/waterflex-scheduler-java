//! Pricing: the routes of one technician that are worth more than they cost, when every visit has a price.
//!
//! Routes are grown visit by visit as *labels*. A label that is no better than another at the same place in any way that
//! still matters is dropped, and so is one that cannot end below the threshold whatever follows. In [`Mode::Exact`]
//! nothing else is dropped, so the cheapest route found is the cheapest there is, which is what makes a lower bound of
//! it. Everything is counted in whole minutes and whole cost numerators.
//!
//! The rules are read a little more generously than the exact timing reads them, never less: see [`Scope`].

use crate::cost::numerator;
use crate::day::{LunchOrder, Rates};
use crate::problem::Problem;
use std::collections::{HashMap, HashSet};

/// Which plans a bound is about: those that use no more buffer and overtime than the best plan known. Buffer that is
/// allowed here is not charged for, so a route may look cheaper than it is but never dearer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Scope {
    pub(crate) buffer: bool,
    pub(crate) overtime: bool,
}

/// What a technician's route may cost and still be worth having.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Worth<'a> {
    /// The visits' prices, as the problem numbers them.
    pub(crate) visits: &'a [i64],
    /// The technician's own price.
    pub(crate) own: i64,
    /// What a minute of overtime costs on top of its pay.
    pub(crate) late: i64,
}

/// The end of a route: its cost less the visits' prices, its paid minutes and its overtime.
#[derive(Debug, Clone, Copy)]
struct End {
    cost: i64,
    paid: i32,
    overtime: i32,
}

/// How carefully labels are dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    /// Fast: ignores which visits a label can no longer make, and may miss routes.
    Quick,
    /// Misses nothing cheaper than what it returns.
    Exact,
    /// Misses no set of visits below the threshold: only the dearer orders of the same visits are dropped.
    Every,
}

/// A route below the threshold.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Priced {
    pub(crate) visits: Vec<usize>,
    /// Its cost less the prices of its visits and the technician's own.
    pub(crate) reduced: i64,
    /// Its overtime minutes with the timing found here.
    pub(crate) overtime: i64,
    /// Its cost with the timing found here, without the price of overtime. A cheaper timing of the same visits may have lost to another route on the
    /// way, so only the cheapest route's cost is sure to be the least.
    pub(crate) cost: i64,
}

const NEVER: i64 = i64::MAX / 8;
/// The most visits a technician may be able to do for the visited sets to fit.
const MOST: usize = 128;
/// Labels made and compared after which pricing gives up. Counted, not timed, so that the same day always gives the same
/// answer.
const WORK: usize = 300_000_000;
/// The work between two looks at the clock.
const GLANCE: usize = 1_000_000;

#[derive(Debug, Clone, Copy)]
struct Shift {
    start: i32,
    end: i32,
}

#[derive(Debug, Clone, Copy)]
struct Meal {
    from: i32,
    last: i32,
    length: i32,
    shift: usize,
    order: LunchOrder,
}

#[derive(Debug, Clone, Copy)]
struct Stop {
    minutes: i32,
    open: i32,
    last: i32,
}

/// The minutes and mileage cost of a road; a missing one takes longer than any day.
#[derive(Debug, Clone, Copy)]
struct Road {
    minutes: i32,
    cost: i64,
}
const MISSING: Road = Road { minutes: 1 << 24, cost: 0 };

/// One technician's day as pricing reads it. Places are numbered by stop, with the start and end point last.
#[derive(Debug, Clone)]
pub(crate) struct Pricer {
    /// The visits this technician could do, as the problem numbers them.
    visits: Vec<usize>,
    stops: Vec<Stop>,
    roads: Vec<Road>,
    /// The least minutes from a place to a stop over any roads: a detour can be shorter than the road there.
    least: Vec<i32>,
    shifts: Vec<Shift>,
    /// The working interval of each minute, or `usize::MAX`.
    at: Vec<usize>,
    meal: Option<Meal>,
    /// The locked visits, as stops.
    first: Vec<usize>,
    minute: i64,
    /// What a minute after the shift's end costs on top, and when that is.
    surcharge: i64,
    shift_end: i32,
    most: i32,
    /// Whether paid minutes count for more than their cost: the paid limit can be reached before the working time is
    /// used up, or there may be overtime.
    tight: bool,
}

/// The cheapest completions from a place, and the cheapest that does not go on to `to` first.
#[derive(Debug, Clone, Copy)]
struct Ahead {
    best: i64,
    second: i64,
    to: i32,
}
const NOTHING: Ahead = Ahead { best: NEVER, second: NEVER, to: -1 };
const HOME: i32 = -2;
const EAT: i32 = -3;

impl Ahead {
    #[inline]
    fn offer(&mut self, value: i64, to: i32) {
        if value < self.best {
            if to != self.to {
                self.second = self.best;
            }
            (self.best, self.to) = (value, to);
        } else if to != self.to && value < self.second {
            self.second = value;
        }
    }
    #[inline]
    fn without(&self, stop: usize) -> i64 {
        if self.to == stop as i32 { self.second } else { self.best }
    }
}

#[derive(Debug, Clone, Copy)]
struct Label {
    /// The visits done, and those done or out of reach.
    seen: u128,
    closed: u128,
    /// Cost so far without this trip's minutes, less the prices.
    cost: i64,
    /// The earliest minute the technician is ready to go on.
    ready: i32,
    /// Minutes since leaving, without waiting.
    busy: i32,
    /// The latest departure that keeps every window.
    leave: i32,
    /// Paid minutes and overtime of earlier trips.
    paid: i32,
    overtime: i32,
    before: u32,
    stop: u8,
    count: u8,
    /// Whether the lunch was taken at a customer in this trip.
    ate: bool,
    dead: bool,
}
const NOBODY: u32 = u32::MAX;

/// Whether the engine can bound this day: every time on a whole minute.
pub(crate) fn whole_minutes(problem: &Problem) -> bool {
    let whole = |time: i64| time.rem_euclid(60) == 0;
    problem.visits.iter().all(|visit| whole(visit.open) && whole(visit.close) && whole(visit.deadline))
        && problem.technicians.iter().all(|technician| {
            whole(technician.shift_end)
                && technician.blocks.iter().all(|block| whole(block.start) && whole(block.end))
                && technician.lunch.is_none_or(|lunch| whole(lunch.earliest) && whole(lunch.latest))
        })
}

/// The least minutes between any two places over the roads between them.
fn shortest(roads: &[Road], places: usize) -> Vec<i32> {
    let mut least: Vec<i32> = roads.iter().map(|road| road.minutes).collect();
    // Coming home in between ends a trip, so only stops are passed through.
    for middle in 0..places - 1 {
        for from in 0..places {
            let first = least[from * places + middle];
            for to in 0..places {
                least[from * places + to] = least[from * places + to].min(first + least[middle * places + to]);
            }
        }
    }
    least
}

impl Pricer {
    /// Reads a technician's day, or `None` when it is too large to price. `locked` are the technician's fixed first
    /// visits, and `taken` says which visits are locked to anyone.
    pub(crate) fn new(
        problem: &Problem,
        technician: usize,
        locked: &[usize],
        taken: &[bool],
        scope: Scope,
    ) -> Option<Self> {
        let who = &problem.technicians[technician];
        let origin = who.blocks.first().map_or(0, |block| block.start);
        let minute = |time: i64| i32::try_from((time - origin).div_euclid(60)).ok();
        let latest = if scope.overtime { i64::MAX } else { who.shift_end };
        let mut shifts = Vec::new();
        for block in who.blocks.iter().filter(|block| block.start < latest) {
            shifts.push(Shift { start: minute(block.start)?, end: minute(block.end.min(latest))? });
        }
        let mine = |visit: &usize| problem.qualified(technician, *visit) && (!taken[*visit] || locked.contains(visit));
        let visits: Vec<usize> = (0..problem.visits.len()).filter(mine).collect();
        if visits.len() > MOST {
            return None;
        }
        let mut stops = Vec::with_capacity(visits.len());
        for &visit in &visits {
            let facts = &problem.visits[visit];
            let close = if scope.buffer { facts.close } else { facts.deadline };
            // A window may lie far from the shift; beyond a week it makes no difference where.
            let near = |time: i64| minute(time.clamp(origin - 604_800, origin + 604_800));
            stops.push(Stop {
                minutes: minute(origin + facts.seconds)?,
                open: near(facts.open)?,
                last: near(close - 60)?,
            });
        }
        let mileage = |meters: u32| numerator(&problem.rates, 0, 0, i64::from(meters));
        let road = |leg: Option<crate::day::Leg>| {
            leg.filter(|leg| leg.minutes < 1 << 20)
                .map_or(MISSING, |leg| Road { minutes: leg.minutes as i32, cost: mileage(leg.meters) })
        };
        let mut roads = Vec::with_capacity((visits.len() + 1) * (visits.len() + 1));
        for &from in &visits {
            roads.extend(visits.iter().map(|&to| road(problem.onward(problem.place(from), to))));
            roads.push(road(problem.homeward(from, technician)));
        }
        roads.extend(visits.iter().map(|&to| road(problem.onward(technician, to))));
        roads.push(MISSING);
        let least = shortest(&roads, visits.len() + 1);
        let span = shifts.last().map_or(0, |shift| shift.end + 1);
        let mut at = vec![usize::MAX; usize::try_from(span).ok()?];
        for (index, shift) in shifts.iter().enumerate() {
            at[shift.start as usize..=shift.end as usize].fill(index);
        }
        let meal = match who.lunch {
            Some(lunch) if lunch.block < shifts.len() => Some(Meal {
                from: minute(lunch.earliest)?,
                last: minute(lunch.latest)?,
                length: i32::try_from(lunch.seconds / 60).ok()?,
                shift: lunch.block,
                order: lunch.order,
            }),
            _ => None,
        };
        let first =
            locked.iter().map(|visit| visits.iter().position(|own| own == visit)).collect::<Option<Vec<_>>>()?;
        let Rates { regular_hourly, overtime_hourly, .. } = problem.rates;
        let hourly =
            if scope.overtime && who.max_overtime > 0 { regular_hourly.min(overtime_hourly) } else { regular_hourly };
        let rate = if scope.overtime { overtime_hourly - hourly } else { 0 };
        let working: i32 = shifts.iter().map(|shift| shift.end - shift.start).sum();
        let most = i32::try_from(who.max_paid).ok()?;
        Some(Self {
            minute: numerator(&Rates { regular_hourly: hourly, ..problem.rates }, 1, 0, 0),
            tight: most < working || scope.overtime,
            surcharge: numerator(&Rates { regular_hourly: rate.max(0), ..problem.rates }, 1, 0, 0),
            shift_end: minute(who.shift_end)?,
            visits,
            stops,
            roads,
            least,
            shifts,
            at,
            meal,
            first,
            most,
        })
    }

    #[inline]
    fn road(&self, from: usize, to: usize) -> Road {
        self.roads[from * (self.stops.len() + 1) + to]
    }

    fn home(&self) -> usize {
        self.stops.len()
    }

    /// The lunch rule while in this working interval.
    #[inline]
    fn eats(&self, shift: usize) -> Option<Meal> {
        self.meal.filter(|meal| meal.shift == shift)
    }

    /// The arrival at a stop reached at this minute, eating first when `meal` says so, and whether it is in time.
    #[inline]
    fn reach(&self, stop: usize, mut now: i32, meal: Option<Meal>) -> Option<i32> {
        if let Some(meal) = meal {
            now = now.max(meal.from);
            if now > meal.last {
                return None;
            }
            now += meal.length;
        }
        let arrival = now.max(self.stops[stop].open);
        (arrival <= self.stops[stop].last).then_some(arrival)
    }

    /// Every route whose reduced cost is below `below`, at most `most` of them and the cheapest first, or `None` when
    /// `over` said to stop or pricing grew too large.
    pub(crate) fn price(
        &self,
        worth: &Worth,
        below: i64,
        mode: Mode,
        most: usize,
        over: &(dyn Fn() -> bool + Sync),
    ) -> Option<Vec<Priced>> {
        if self.stops.is_empty() || self.shifts.is_empty() {
            return Some(Vec::new());
        }
        let Worth { own, late, .. } = *worth;
        let prices: Vec<i64> = self.visits.iter().map(|&visit| worth.visits[visit]).collect();
        let ahead = Completions::new(self, &prices, over)?;
        let mut search = Growth {
            pricer: self,
            prices: &prices,
            ahead: &ahead,
            limit: below + own,
            late,
            mode,
            labels: Vec::new(),
            ready: vec![Vec::new(); self.at.len()],
            groups: vec![Vec::new(); 2 * self.stops.len() * self.shifts.len()],
            sets: HashMap::new(),
            work: 0,
        };
        search.leave(None);
        let mut looked = 0;
        for minute in 0..self.at.len() {
            if over() {
                return None;
            }
            // Every job takes time, so nothing grown from here is ready in the same minute.
            for index in std::mem::take(&mut search.ready[minute]) {
                if !search.labels[index as usize].dead {
                    search.grow(index);
                }
                if search.work > looked + GLANCE {
                    looked = search.work;
                    if looked > WORK || over() {
                        return None;
                    }
                }
            }
        }
        let mut found: Vec<(i64, u32)> = (0..search.labels.len() as u32)
            .filter(|&index| !search.labels[index as usize].dead)
            .filter_map(|index| Some((self.finish(&search.labels[index as usize], late)?.cost - own, index)))
            .filter(|&(reduced, _)| reduced < below)
            .collect();
        found.sort_unstable();
        let (mut routes, mut seen): (Vec<Priced>, HashSet<Vec<usize>>) = (Vec::new(), HashSet::new());
        for (reduced, index) in found {
            if routes.len() == most {
                break;
            }
            let (visits, worth) = search.trace(index);
            // With a lunch, one order can end several labels.
            if seen.insert(visits.clone()) {
                let overtime =
                    self.finish(&search.labels[index as usize], late).map_or(0, |end| i64::from(end.overtime));
                routes.push(Priced { visits, reduced, overtime, cost: reduced + own + worth - late * overtime });
            }
        }
        Some(routes)
    }

    /// The route when this label goes home now, or `None` when it cannot.
    #[inline]
    fn finish(&self, label: &Label, late: i64) -> Option<End> {
        if usize::from(label.count) < self.first.len() {
            return None;
        }
        let back = self.road(usize::from(label.stop), self.home());
        let shift = self.at[label.ready as usize];
        let returned = label.ready + back.minutes;
        if returned > self.shifts[shift].end {
            return None;
        }
        if let Some(meal) = self.eats(shift).filter(|_| !label.ate) {
            // Off the clock, before leaving, if the trip still ends in time, or after returning.
            let rested = self.shifts[shift].start.max(meal.from) + meal.length;
            let latest = label.leave.min(self.shifts[shift].end - label.busy - back.minutes);
            if latest < rested && returned > meal.last {
                return None;
            }
        }
        // The lunch at a customer is among the busy minutes, and its pay was taken off when it was eaten.
        let clock = (label.busy + back.minutes).max(returned - label.leave);
        let unpaid = if label.ate { self.meal.map_or(0, |meal| meal.length) } else { 0 };
        let paid = label.paid + clock - unpaid;
        // Going home at the earliest minute and paying for the fewest go together, so this is the least overtime too.
        let overtime = (returned - self.shift_end).clamp(0, clock);
        let cost =
            label.cost + back.cost + self.minute * i64::from(clock) + (self.surcharge + late) * i64::from(overtime);
        (paid <= self.most).then_some(End { cost, paid, overtime: label.overtime + overtime })
    }
}

/// For each stop and minute, the least that can still be added to a label: a bound that lets a visit repeat, though not
/// at once.
struct Completions {
    /// Counting every minute of waiting from here on, and counting none.
    waiting: Vec<Ahead>,
    moving: Vec<Ahead>,
    span: usize,
    layer: usize,
    /// The least a trip in any later working interval can add; at most 0.
    later: Vec<i64>,
}

impl Completions {
    #[inline]
    fn slot(&self, stop: usize, minute: i32, ate: bool) -> usize {
        usize::from(ate) * self.layer + stop * self.span + minute as usize
    }

    fn new(pricer: &Pricer, prices: &[i64], over: &(dyn Fn() -> bool + Sync)) -> Option<Self> {
        let (count, span) = (pricer.stops.len(), pricer.at.len());
        let layer = count * span;
        let size = if pricer.meal.is_some() { 2 * layer } else { layer };
        let mut this = Self {
            waiting: vec![NOTHING; size],
            moving: vec![NOTHING; size],
            span,
            layer,
            later: vec![0; pricer.shifts.len()],
        };
        for shift in (0..pricer.shifts.len()).rev() {
            if over() {
                return None;
            }
            let Shift { start, end } = pricer.shifts[shift];
            let meal = pricer.eats(shift);
            // A visit is over at a minute its window allows, or a lunch later. Nothing is worked out for other minutes.
            let within = |stop: &Stop, now: i32, ate: bool| {
                let last = stop.last + stop.minutes;
                let last = match meal {
                    Some(meal) if ate && meal.order == LunchOrder::LunchThenDrive => last.max(meal.from) + meal.length,
                    _ => last,
                };
                now >= stop.open + stop.minutes && now <= last
            };
            for now in (start..=end).rev() {
                for ate in [true, false] {
                    if ate && meal.is_none() {
                        continue;
                    }
                    for stop in (0..count).filter(|&stop| within(&pricer.stops[stop], now, ate)) {
                        let (waiting, moving) = this.ahead(pricer, prices, shift, stop, now, ate);
                        // A visit may come up often here, and the sums must not leave the range.
                        if waiting.best.min(moving.best) < -NEVER / 2 {
                            return None;
                        }
                        let slot = this.slot(stop, now, ate);
                        (this.waiting[slot], this.moving[slot]) = (waiting, moving);
                    }
                }
            }
            if shift > 0 {
                let mut trip = NOTHING;
                this.onward(pricer, prices, shift, pricer.home(), start, false, |_, moving, to| trip.offer(moving, to));
                this.later[shift - 1] = this.later[shift].min(trip.best);
            }
        }
        Some(this)
    }

    /// Offers every next stop with the cost of going on through it, with and without the waiting.
    #[inline]
    #[allow(clippy::too_many_arguments, reason = "one state of the recursion")]
    fn onward(
        &self,
        pricer: &Pricer,
        prices: &[i64],
        shift: usize,
        from: usize,
        now: i32,
        ate: bool,
        mut offer: impl FnMut(i64, i64, i32),
    ) {
        let end = pricer.shifts[shift].end;
        let before = pricer.eats(shift).filter(|meal| !ate && meal.order == LunchOrder::DriveThenLunch);
        for (to, stop) in pricer.stops.iter().enumerate() {
            let road = pricer.road(from, to);
            if to == from || now + road.minutes > end.min(stop.last) {
                continue;
            }
            for meal in std::iter::once(None).chain(before.map(Some)) {
                let Some(arrival) = pricer.reach(to, now + road.minutes, meal) else { continue };
                let ready = arrival + stop.minutes;
                if ready > end {
                    continue;
                }
                let slot = self.slot(to, ready, ate || meal.is_some());
                let unpaid = meal.map_or(0, |meal| meal.length);
                let leg = road.cost - prices[to];
                let waiting = leg + pricer.minute * i64::from(ready - now - unpaid) + self.waiting[slot].without(from);
                let moving =
                    leg + pricer.minute * i64::from(road.minutes + stop.minutes) + self.moving[slot].without(from);
                offer(waiting, moving, to as i32);
            }
        }
    }

    fn ahead(&self, pricer: &Pricer, prices: &[i64], shift: usize, stop: usize, now: i32, ate: bool) -> (Ahead, Ahead) {
        let (mut waiting, mut moving) = (NOTHING, NOTHING);
        let end = pricer.shifts[shift].end;
        let back = pricer.road(stop, pricer.home());
        if now + back.minutes <= end {
            let value = back.cost + pricer.minute * i64::from(back.minutes) + self.later[shift];
            waiting.offer(value, HOME);
            moving.offer(value, HOME);
        }
        self.onward(pricer, prices, shift, stop, now, ate, |with, without, to| {
            waiting.offer(with, to);
            moving.offer(without, to);
        });
        if let Some(meal) = pricer.eats(shift).filter(|meal| !ate && meal.order == LunchOrder::LunchThenDrive)
            && now <= meal.last
        {
            let from = now.max(meal.from);
            if from + meal.length <= end {
                let slot = self.slot(stop, from + meal.length, true);
                let idle = pricer.minute * i64::from(from - now);
                // The next stop after the lunch is not told apart, so both of its completions are offered.
                waiting.offer(idle + self.waiting[slot].best, self.waiting[slot].to);
                waiting.offer(idle + self.waiting[slot].second, EAT);
                moving.offer(self.moving[slot].best, self.moving[slot].to);
                moving.offer(self.moving[slot].second, EAT);
            }
        }
        (waiting, moving)
    }
}

/// The labels grown so far.
struct Growth<'a> {
    pricer: &'a Pricer,
    prices: &'a [i64],
    ahead: &'a Completions,
    /// What a finished label must cost less than, before the technician's own price is taken off.
    limit: i64,
    /// The price of a minute of overtime.
    late: i64,
    mode: Mode,
    labels: Vec<Label>,
    /// The labels by the minute they are ready.
    ready: Vec<Vec<u32>>,
    /// The labels that may drop each other, by working interval, stop and lunch.
    groups: Vec<Vec<u32>>,
    /// In [`Mode::Every`], the groups of their own that the same visits have.
    sets: HashMap<(usize, u128), usize>,
    work: usize,
}

impl Growth<'_> {
    /// Starts a trip in each working interval after the one this label ends its trip in, or in any for a new route.
    fn leave(&mut self, from: Option<u32>) {
        let pricer = self.pricer;
        let (mut start, mut next) = (
            Label {
                seen: 0,
                closed: 0,
                cost: 0,
                ready: 0,
                busy: 0,
                leave: 0,
                paid: 0,
                overtime: 0,
                before: NOBODY,
                stop: 0,
                count: 0,
                ate: false,
                dead: false,
            },
            0,
        );
        if let Some(index) = from {
            let label = self.labels[index as usize];
            let shift = pricer.at[label.ready as usize];
            if shift + 1 == pricer.shifts.len() {
                return;
            }
            // Locked visits may be spread over several trips, so only what follows them needs them all done.
            let done = Label { count: u8::MAX, ..label };
            let Some(End { cost, paid, overtime }) = pricer.finish(&done, self.late) else { return };
            next = shift + 1;
            start = Label { cost, paid, overtime, busy: 0, before: index, ate: false, ..label };
        }
        for shift in next..pricer.shifts.len() {
            let Shift { start: opens, end } = pricer.shifts[shift];
            self.extend(&Label { ready: opens, leave: end, ..start }, pricer.home(), from);
        }
    }

    fn grow(&mut self, index: u32) {
        let label = self.labels[index as usize];
        self.extend(&label, usize::from(label.stop), Some(index));
        self.leave(Some(index));
    }

    /// Goes on to every stop that can follow.
    fn extend(&mut self, label: &Label, from: usize, index: Option<u32>) {
        let pricer = self.pricer;
        let shift = pricer.at[label.ready as usize];
        let end = pricer.shifts[shift].end;
        let meal = pricer.eats(shift).filter(|_| !label.ate);
        let fixed = pricer.first.get(usize::from(label.count)).copied();
        for to in fixed.map_or(0..pricer.stops.len(), |stop| stop..stop + 1) {
            if label.seen >> to & 1 == 1 || (fixed.is_none() && pricer.first.contains(&to)) {
                continue;
            }
            let (road, stop) = (pricer.road(from, to), pricer.stops[to]);
            for before in
                std::iter::once(None).chain(meal.filter(|meal| meal.order == LunchOrder::DriveThenLunch).map(Some))
            {
                let Some(arrival) = pricer.reach(to, label.ready.saturating_add(road.minutes), before) else {
                    continue;
                };
                let ready = arrival + stop.minutes;
                if ready > end {
                    continue;
                }
                let mut next = Label {
                    seen: label.seen | 1 << to,
                    closed: 0,
                    cost: label.cost + road.cost - self.prices[to],
                    ready,
                    busy: label.busy + road.minutes + stop.minutes,
                    leave: label.leave.min(stop.last - label.busy - road.minutes),
                    paid: label.paid,
                    overtime: label.overtime,
                    before: index.unwrap_or(NOBODY),
                    stop: to as u8,
                    count: label.count.saturating_add(1),
                    ate: label.ate,
                    dead: false,
                };
                if let Some(meal) = before {
                    let there = label.busy + road.minutes;
                    next.ate = true;
                    next.busy += meal.length;
                    next.leave = label.leave.min(meal.last - there).min(stop.last - there - meal.length);
                    next.cost -= pricer.minute * i64::from(meal.length);
                }
                self.push(next, from);
                if let Some(meal) = meal.filter(|meal| meal.order == LunchOrder::LunchThenDrive && ready <= meal.last) {
                    let rested = ready.max(meal.from) + meal.length;
                    if rested <= end {
                        self.push(
                            Label {
                                ready: rested,
                                leave: next.leave.min(meal.last - next.busy),
                                busy: next.busy + meal.length,
                                cost: next.cost - pricer.minute * i64::from(meal.length),
                                ate: true,
                                ..next
                            },
                            from,
                        );
                    }
                }
            }
        }
    }

    /// Keeps a label unless it cannot end below the limit or another is as good in every way.
    fn push(&mut self, mut label: Label, from: usize) {
        let pricer = self.pricer;
        let stop = usize::from(label.stop);
        let shift = pricer.at[label.ready as usize];
        let slot = self.ahead.slot(stop, label.ready, label.ate);
        let waited =
            label.cost + pricer.minute * i64::from(label.ready - label.leave) + self.ahead.waiting[slot].without(from);
        let moved = label.cost + pricer.minute * i64::from(label.busy) + self.ahead.moving[slot].without(from);
        if waited.max(moved) >= self.limit {
            return;
        }
        label.closed = label.seen;
        if self.mode == Mode::Exact {
            // Out of reach for good, from here and from the start point in every later working interval.
            let places = pricer.stops.len() + 1;
            let again = pricer.shifts.get(shift + 1).map(|shift| shift.start);
            for (other, next) in pricer.stops.iter().enumerate() {
                let from_home = again.map(|start| start + pricer.least[pricer.home() * places + other]);
                if label.ready + pricer.least[stop * places + other] > next.last
                    && from_home.is_none_or(|at| at > next.last)
                {
                    label.closed |= 1 << other;
                }
            }
        }
        // While the lunch may still be taken before leaving, a label that could must not lose to one that could not.
        let rested = pricer
            .eats(shift)
            .filter(|_| !label.ate)
            .map(|meal| pricer.shifts[shift].start.max(meal.from) + meal.length);
        let locked = !pricer.first.is_empty();
        let beats = |one: &Label, two: &Label| {
            let minute = pricer.minute;
            one.ready <= two.ready
                && one.cost + minute * i64::from(one.busy) <= two.cost + minute * i64::from(two.busy)
                && one.cost - minute * i64::from(one.leave) <= two.cost - minute * i64::from(two.leave)
                && rested.is_none_or(|rested| two.leave < rested || (one.leave >= rested && one.busy <= two.busy))
                && (!pricer.tight || (one.paid <= two.paid && one.busy <= two.busy && one.leave >= two.leave))
                && (!locked || one.count.min(pricer.first.len() as u8) == two.count.min(pricer.first.len() as u8))
                && match self.mode {
                    Mode::Exact => one.seen & !two.closed == 0,
                    // In `Every`, a group holds labels of the same visits only.
                    Mode::Quick | Mode::Every => true,
                }
        };
        let mut group = (shift * pricer.stops.len() + stop) * 2 + usize::from(label.ate);
        if self.mode == Mode::Every {
            let next = self.groups.len();
            group = *self.sets.entry((group, label.seen)).or_insert(next);
            if group == next {
                self.groups.push(Vec::new());
            }
        }
        self.work += 1 + self.groups[group].len();
        if self.groups[group].iter().any(|&other| beats(&self.labels[other as usize], &label)) {
            return;
        }
        let labels = &mut self.labels;
        self.groups[group].retain(|&other| {
            let beaten = beats(&label, &labels[other as usize]);
            // It is ready no earlier than this one, so it has not been grown yet.
            labels[other as usize].dead |= beaten;
            !beaten
        });
        let index = labels.len() as u32;
        self.groups[group].push(index);
        self.ready[label.ready as usize].push(index);
        labels.push(label);
    }

    /// The visits of a label in order, and what they are worth.
    fn trace(&self, mut index: u32) -> (Vec<usize>, i64) {
        let (mut visits, mut worth) = (Vec::new(), 0);
        while index != NOBODY {
            let label = &self.labels[index as usize];
            visits.push(self.pricer.visits[usize::from(label.stop)]);
            worth += self.prices[usize::from(label.stop)];
            index = label.before;
        }
        visits.reverse();
        (visits, worth)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{RATES, Random, small_day, technician, town_day, visit};
    use crate::day::{Day, Leg, Span, Technician, VERSION};
    use crate::generate::TOP;
    use crate::timing::solve;
    use std::collections::BTreeMap;

    /// Every order of every subset of the visits that starts with the locked ones.
    fn orders(count: usize, locked: usize) -> Vec<Vec<usize>> {
        let mut all: Vec<Vec<usize>> = vec![(0..locked).collect()];
        let mut next = 0;
        while next < all.len() {
            for visit in (0..count).filter(|visit| !all[next].contains(visit)).collect::<Vec<_>>() {
                let mut longer = all[next].clone();
                longer.push(visit);
                all.push(longer);
            }
            next += 1;
        }
        all.retain(|order| !order.is_empty());
        all
    }

    /// Prices small days in this scope and compares the cheapest route with that of every order timed exactly. Returns
    /// how many days had a route worth its price.
    fn compare(seeds: std::ops::Range<u64>, scope: Scope) -> usize {
        let never = || false;
        let mut days = 0;
        for seed in seeds {
            let day = small_day(seed, 1);
            let problem = Problem::new(&day).expect("a valid day");
            let random = &mut Random::new(seed);
            let locked: Vec<usize> = (0..day.technicians[0].locked).collect();
            let taken: Vec<bool> = (0..problem.visits.len()).map(|visit| locked.contains(&visit)).collect();
            let prices: Vec<i64> = (0..problem.visits.len()).map(|_| random.below(5_000) * 1_000_000_000).collect();
            let own = -random.below(1_000) * 1_000_000_000;
            let late = if scope.overtime { random.below(100) * 1_000_000_000 } else { 0 };
            let inside = |order: &Vec<usize>| {
                let timing = solve(&problem, 0, order)?;
                let allowed = (scope.buffer || timing.buffer == 0) && (scope.overtime || timing.overtime == 0);
                allowed.then(|| {
                    let paid = order.iter().map(|&visit| prices[visit]).sum::<i64>() + own;
                    timing.cost + late * timing.overtime - paid
                })
            };
            let best = orders(problem.visits.len(), locked.len()).iter().filter_map(inside).min();
            let pricer = Pricer::new(&problem, 0, &locked, &taken, scope).expect("a small day");
            let worth = Worth { visits: &prices, own, late };
            let found = pricer.price(&worth, 0, Mode::Exact, 5, &never).expect("a small day");
            let cheapest = found.first().map(|route| route.reduced);
            if scope == (Scope { buffer: false, overtime: false }) {
                assert_eq!(cheapest, best.filter(|&best| best < 0), "{}", day.name);
            } else if let Some(best) = best.filter(|&best| best < 0) {
                assert!(cheapest.is_some_and(|cheapest| cheapest <= best), "{}: {cheapest:?} above {best}", day.name);
            }
            for route in found.iter().chain(&pricer.price(&worth, 0, Mode::Quick, 5, &never).expect("a small day")) {
                let sum: i64 = route.visits.iter().map(|&visit| prices[visit]).sum();
                assert_eq!(route.reduced, route.cost + late * route.overtime - sum - own);
                assert!(route.visits.starts_with(&locked), "{}", day.name);
                if scope == (Scope { buffer: false, overtime: false }) {
                    let timing = solve(&problem, 0, &route.visits).expect("a priced route holds");
                    assert_eq!((timing.buffer, timing.overtime), (0, 0), "{}", day.name);
                    assert!(timing.cost <= route.cost, "{}", day.name);
                }
            }
            days += usize::from(cheapest.is_some());
        }
        days
    }

    #[test]
    fn finds_the_cheapest_route_of_all() {
        let strict = Scope { buffer: false, overtime: false };
        assert!(compare(0..6_000, strict) > 2_000);
    }

    /// Three jobs of a minute, next door to each other, can follow one another thousands of times in the completions.
    #[test]
    fn gives_up_before_its_sums_leave_the_range() {
        let days = Span { start: 0, end: 172_800 };
        let next_door = Some(Leg { minutes: 0, meters: 0 });
        let day = Day {
            version: VERSION,
            name: "next door".into(),
            rates: RATES,
            arrival_buffer: None,
            technicians: vec![Technician { max_paid_minutes: 1_440, ..technician(0, days) }],
            visits: (0..3).map(|id| visit(id, 1, 0, 2_880)).collect(),
            onward: vec![vec![next_door; 3]; 4],
            homeward: vec![vec![next_door]; 3],
        };
        let problem = Problem::new(&day).expect("a valid day");
        let strict = Scope { buffer: false, overtime: false };
        let pricer = Pricer::new(&problem, 0, &[], &[false; 3], strict).expect("a small day");
        let priced = |price: i64| {
            let worth = Worth { visits: &[price; 3], own: 0, late: 0 };
            pricer.price(&worth, 0, Mode::Exact, 5, &|| false)
        };
        assert_eq!(priced(TOP), None);
        assert_eq!(priced(TOP >> 12).expect("prices within the range")[0].visits.len(), 3);
    }

    /// The proof of a plan rests on this: every set of visits below the threshold is there, at its least cost.
    #[test]
    fn finds_every_set_of_visits_worth_having() {
        let (never, strict) = (|| false, Scope { buffer: false, overtime: false });
        let mut sets = 0;
        for seed in 0..1_500 {
            let day = small_day(seed, 1);
            let problem = Problem::new(&day).expect("a valid day");
            let random = &mut Random::new(seed);
            let locked: Vec<usize> = (0..day.technicians[0].locked).collect();
            let taken: Vec<bool> = (0..problem.visits.len()).map(|visit| locked.contains(&visit)).collect();
            let prices: Vec<i64> = (0..problem.visits.len()).map(|_| random.below(5_000) * 1_000_000_000).collect();
            let below = random.below(4_000) * 1_000_000_000;
            let mask = |visits: &[usize]| visits.iter().map(|visit| 1_u32 << visit).sum::<u32>();
            let (mut least, mut found) = (BTreeMap::new(), BTreeMap::new());
            for order in orders(problem.visits.len(), locked.len()) {
                let Some(timing) = solve(&problem, 0, &order) else { continue };
                let reduced = timing.cost - order.iter().map(|&visit| prices[visit]).sum::<i64>();
                if timing.buffer == 0 && timing.overtime == 0 && reduced < below {
                    let known = least.entry(mask(&order)).or_insert(reduced);
                    *known = reduced.min(*known);
                }
            }
            let pricer = Pricer::new(&problem, 0, &locked, &taken, strict).expect("a small day");
            let worth = Worth { visits: &prices, own: 0, late: 0 };
            for route in pricer.price(&worth, below, Mode::Every, usize::MAX, &never).expect("a small day") {
                // The cheapest of a set comes first.
                found.entry(mask(&route.visits)).or_insert(route.reduced);
            }
            assert_eq!(found, least, "{}", day.name);
            sets += found.len();
        }
        assert!(sets > 5_000, "{sets}");
    }

    #[test]
    fn never_claims_too_much_when_buffer_or_overtime_is_allowed() {
        for (buffer, overtime) in [(true, false), (false, true), (true, true)] {
            assert!(compare(0..1_500, Scope { buffer, overtime }) > 500);
        }
    }

    /// Thirty short jobs at any time of the day make more routes than there is time for.
    #[test]
    fn gives_up_on_a_day_that_is_too_large() {
        let mut day = town_day(1);
        day.technicians[0] = technician(0, Span { start: 480 * 60, end: 1_020 * 60 });
        for visit in &mut day.visits {
            (visit.minutes, visit.window) = (10, Span { start: 480 * 60, end: 1_020 * 60 });
        }
        let problem = Problem::new(&day).expect("a valid day");
        let strict = Scope { buffer: false, overtime: false };
        let pricer = Pricer::new(&problem, 0, &[], &vec![false; problem.visits.len()], strict).expect("a valid day");
        let prices = vec![10_000 * 1_000_000_000; problem.visits.len()];
        let worth = Worth { visits: &prices, own: 0, late: 0 };
        assert_eq!(pricer.price(&worth, 0, Mode::Exact, 5, &|| false), None);
    }
}
