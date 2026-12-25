//! The timing against brute force: every departure minute, every lunch minute and every place to eat, on short days. The
//! oracle reads the day as it was given and ranks by the policy's words (overtime, then buffer, then cost), so it also
//! shows that one weighted number ranks the same way.

mod common;

use common::{Random, evening_day, grid_day};
use engine::cost::cents;
use engine::day::{Day, LunchOrder, Span, Visit};
use engine::evaluate::{Unheld, kept, timed};
use engine::problem::Problem;
use engine::timing::{arrivals, solve};

/// Overtime, buffer, paid minutes and meters.
type Used = (i64, i64, i64, i64);

fn deadline(day: &Day, visit: &Visit) -> i64 {
    let window = (visit.window.end - visit.window.start) / 60;
    let held = day.arrival_buffer.map_or(0, |rule| {
        let share = window * rule.percent / 100;
        share.max(rule.min_minutes).min(rule.max_minutes).min(window / 2)
    });
    visit.window.end / 60 - held
}

/// One trip with these choices, in whole minutes, or `None` when it breaks a rule. `eat` is a start and a place: -1 before
/// leaving, 1000 after returning, otherwise the visit eaten at.
fn walk(
    day: &Day,
    visits: std::ops::Range<usize>,
    block: (i64, i64),
    leave: i64,
    eat: Option<(i64, i64)>,
) -> Option<Used> {
    let who = &day.technicians[0];
    let rule = who.lunch.filter(|_| eat.is_some());
    let (start, place) = eat.unwrap_or((0, -2));
    let length = rule.map_or(0, |lunch| lunch.minutes);
    let lunch_first = rule.is_some_and(|lunch| lunch.order == LunchOrder::LunchThenDrive);
    if place == -1 && start + length > leave {
        return None;
    }
    let (mut clock, mut buffer, mut meters, mut row) = (leave, 0, 0, 0);
    for number in visits {
        let (visit, road) = (&day.visits[number], day.onward[row][number]?);
        clock += i64::from(road.minutes);
        let here = place == number as i64;
        if here && !lunch_first {
            clock = (start >= clock).then_some(start + length)?;
        }
        clock = clock.max(visit.window.start / 60);
        if clock >= visit.window.end / 60 {
            return None;
        }
        let late = clock - deadline(day, visit);
        buffer += if late >= 0 { late * 60 + 1 } else { 0 };
        clock += visit.minutes;
        if here && lunch_first {
            clock = (start >= clock).then_some(start + length)?;
        }
        meters += i64::from(road.meters);
        row = 1 + number;
    }
    let home = day.homeward[row - 1][0]?;
    clock += i64::from(home.minutes);
    if clock > block.1 || (place == 1000 && start < clock) {
        return None;
    }
    let inside = if (0..1000).contains(&place) { length } else { 0 };
    let overtime = (clock - leave.max(who.shift.end / 60)).max(0);
    Some((overtime, buffer, clock - leave - inside, meters + i64::from(home.meters)))
}

/// Everything the visits from `first` on can use, in the working intervals from `index` on.
fn every(day: &Day, blocks: &[(i64, i64)], index: usize, first: usize) -> Vec<Used> {
    if first == day.visits.len() {
        return vec![(0, 0, 0, 0)];
    }
    let mut all = Vec::new();
    for later in index..blocks.len() {
        let block = blocks[later];
        for end in first + 1..=day.visits.len() {
            let tails = every(day, blocks, later + 1, end);
            if tails.is_empty() {
                continue;
            }
            let window =
                day.technicians[0].lunch.map(|lunch| (lunch.window.start / 60, lunch.window.end / 60, lunch.minutes));
            let choices: Vec<Option<(i64, i64)>> = match window {
                Some((from, to, minutes)) if block.0 <= from && to <= block.1 => (from..=to - minutes)
                    .flat_map(|start| {
                        (first as i64..end as i64).chain([-1, 1000]).map(move |place| Some((start, place)))
                    })
                    .collect(),
                _ => vec![None],
            };
            let mut trips = Vec::new();
            for leave in block.0..block.1 {
                trips.extend(choices.iter().filter_map(|&eat| walk(day, first..end, block, leave, eat)));
            }
            trips.sort_unstable();
            trips.dedup();
            for trip in trips {
                all.extend(
                    tails.iter().map(|tail| (trip.0 + tail.0, trip.1 + tail.1, trip.2 + tail.2, trip.3 + tail.3)),
                );
            }
        }
    }
    all
}

/// Cost in units of 1e-4 dollars times 60 times 1,609,344.
fn price(day: &Day, used: &Used) -> i128 {
    let (overtime, _, paid, meters) = *used;
    let labor = (paid - overtime) * day.rates.regular_hourly + overtime * day.rates.overtime_hourly;
    i128::from(labor) * 1_609_344 + i128::from(meters * day.rates.mileage_per_mile) * 60_000
}

/// Whole cents of a [`price`].
fn rounded(price: i128) -> i128 {
    let below = 60 * 1_609_344 * 100;
    (2 * price + below) / (2 * below)
}

fn within(day: &Day, used: &Used) -> bool {
    let who = &day.technicians[0];
    used.0 <= who.max_overtime_minutes && used.2 <= who.max_paid_minutes
}

/// The best of every timing within the limits.
fn ranked(day: &Day) -> Option<(i64, i64, i128)> {
    let who = &day.technicians[0];
    let end = who.shift.end / 60 + who.max_overtime_minutes;
    let blocks = if who.absences.is_empty() { vec![(0, end)] } else { vec![(0, 60), (90, end)] };
    let all = every(day, &blocks, 0, 0).into_iter().filter(|used| within(day, used));
    all.map(|used| (used.0, used.1, price(day, &used))).min()
}

/// What the policy plans for a day without time off. The technician leaves as late as uses no more buffer than any
/// departure must, and only when that is over the paid limit may they leave later. For a trip that begins in the shift
/// this is the best of every timing. One that begins after it could save overtime by leaving into the buffer, and does
/// so only when it has to leave later anyway.
fn planned(day: &Day) -> Option<(i64, i64, i128)> {
    let who = &day.technicians[0];
    let (last, end) = (day.visits.len(), who.shift.end / 60 + who.max_overtime_minutes);
    let eating: Vec<Vec<Option<(i64, i64)>>> = match who.lunch {
        None => vec![vec![None]],
        Some(lunch) => {
            let starts = lunch.window.start / 60..=lunch.window.end / 60 - lunch.minutes;
            let places = (0..last as i64).chain([-1, 1000]);
            places.map(|place| starts.clone().map(|start| Some((start, place))).collect()).collect()
        }
    };
    let of_one_place = |choices: Vec<Option<(i64, i64)>>| {
        let leaving = (0..end).flat_map(|leave| choices.iter().map(move |&eat| (leave, eat)));
        let all: Vec<Used> = leaving.filter_map(|(leave, eat)| walk(day, 0..last, (0, end), leave, eat)).collect();
        let usual = all.iter().min_by_key(|used| (used.1, used.2))?;
        let rank = |used: &Used| (used.0, used.1, price(day, used));
        if within(day, usual) { Some(rank(usual)) } else { all.iter().filter(|used| within(day, used)).map(rank).min() }
    };
    eating.into_iter().filter_map(of_one_place).min()
}

/// The day with a paid limit up to a dozen minutes below what its route takes, so that the route only holds when the
/// technician leaves into the buffer.
fn squeezed(mut day: Day, seed: u64) -> Day {
    day.technicians[0].max_paid_minutes = 24 * 60;
    let problem = Problem::new(&day).expect("a valid day");
    if let Some(timing) = solve(&problem, 0, &day.technicians[0].route) {
        day.technicians[0].max_paid_minutes = (timing.paid - 1 - (seed % 12) as i64).max(1);
    }
    day
}

fn compare(days: impl Iterator<Item = Day>, best: fn(&Day) -> Option<(i64, i64, i128)>) {
    let (mut fits, mut buffered, mut late) = (0, 0, 0);
    for day in days {
        let who = &day.technicians[0];
        let best = best(&day);
        let problem = Problem::new(&day).expect("a valid day");
        let found = timed(&day, &problem, 0, &who.route).expect("times that keep the rules");
        assert_eq!(best.is_some(), found.is_some(), "whether {} has a timing", day.name);
        if let (Some((overtime, buffer, price)), Some(found)) = (best, found) {
            let timing = found.timing;
            assert_eq!((overtime, buffer), (timing.overtime, timing.buffer), "overtime and buffer of {}", day.name);
            assert_eq!(rounded(price), i128::from(cents(timing.cost)), "cents of {}", day.name);
            fits += 1;
            buffered += i32::from(buffer > 0);
            late += i32::from(timing.trips.iter().any(|trip| trip.departure > who.shift.end && buffer > 0));
        }
    }
    println!("{fits} routes have a timing, {buffered} of them use buffer, {late} of those begin after the shift");
    assert!(fits > 40 && buffered > 4, "too few of the days say anything: {fits} and {buffered}");
}

/// Starts for the visits of a day, in whole minutes: those of its best timing without a lunch, some of them moved.
fn starts(day: &Day, random: &mut Random) -> Vec<i64> {
    let mut day = day.clone();
    day.technicians[0].lunch = None;
    let (problem, route) = (Problem::new(&day).expect("a valid day"), &day.technicians[0].route);
    let mut starts = match solve(&problem, 0, route) {
        Some(timing) => arrivals(&problem, 0, route, &timing),
        None => day.visits.iter().map(|visit| visit.window.start + 60 * random.below(15)).collect(),
    };
    let mut later = 0;
    for start in &mut starts {
        later += if random.one_in(3) { 60 * random.below(25) } else { 0 };
        *start += later - if random.one_in(12) { 60 * random.below(12) } else { 0 };
    }
    starts
}

/// The best of every timing with these starts: windows of a minute leave the brute force nothing else.
fn ranked_at(day: &Day, starts: &[i64]) -> Option<(i64, i64, i128)> {
    let mut narrow = Day { arrival_buffer: None, ..day.clone() };
    for (visit, &start) in narrow.visits.iter_mut().zip(starts) {
        if !(visit.window.start..visit.window.end).contains(&start) {
            return None;
        }
        visit.window = Span { start, end: start + 60 };
    }
    ranked(&narrow)
}

fn keep(days: impl Iterator<Item = Day>, random: &mut Random) {
    let (mut held, mut lunches, mut lost) = (0, 0, 0);
    for day in days {
        let starts = starts(&day, random);
        let (problem, route) = (Problem::new(&day).expect("a valid day"), &day.technicians[0].route);
        let best = ranked_at(&day, &starts);
        match kept(&day, &problem, 0, route, &starts).expect("times that keep the rules") {
            Ok(found) => {
                let at: Vec<i64> = found.route.trips.iter().flat_map(|trip| trip.arrivals.iter().copied()).collect();
                assert_eq!(at, starts, "the starts of {}", day.name);
                let uses = best.map(|(overtime, _, price)| (overtime, rounded(price)));
                let cents = i128::from(cents(found.timing.cost));
                assert_eq!(uses, Some((found.timing.overtime, cents)), "{} at {starts:?}", day.name);
                held += 1;
            }
            Err(why) => {
                assert_eq!(best, None, "{} at {starts:?}", day.name);
                let mut lunchless = day.clone();
                lunchless.technicians[0].lunch = None;
                let lunch = ranked_at(&lunchless, &starts).is_some();
                let expected = if lunch { Unheld::NoRoomForLunch } else { Unheld::StartsNotKept };
                assert_eq!(why, expected, "{} at {starts:?}", day.name);
                *if lunch { &mut lunches } else { &mut lost } += 1;
            }
        }
    }
    println!("{held} days keep their starts, {lunches} have no room for the lunch, {lost} cannot keep them");
    assert!(held > 1_000 && lunches > 90 && lost > 1_000, "{held}, {lunches} and {lost} say too little");
}

// Four tests over different days, so that they run side by side.
#[test]
fn finds_the_best_of_every_timing_1() {
    compare((0..5_000).map(grid_day), ranked);
}
#[test]
fn finds_the_best_of_every_timing_2() {
    compare((5_000..10_000).map(grid_day), ranked);
}
#[test]
fn finds_the_best_of_every_timing_3() {
    compare((10_000..15_000).map(grid_day), ranked);
}
#[test]
fn finds_the_best_of_every_timing_4() {
    compare((15_000..20_000).map(grid_day), ranked);
}
#[test]
fn leaves_into_the_buffer_when_the_paid_limit_asks_for_it() {
    compare((0..5_000).map(|seed| squeezed(grid_day(seed), seed)), ranked);
}
#[test]
fn keeps_the_starts_a_route_has() {
    let random = &mut Random::new(7);
    keep((0..5_000).map(grid_day), random);
    keep((0..5_000).map(evening_day), random);
}

/// A best timing kept at its own starts is the same timing.
#[test]
fn keeps_a_timing_at_its_own_starts() {
    let mut buffered = 0;
    let grid = (0..20_000).map(grid_day).chain((0..20_000).map(|seed| squeezed(grid_day(seed), seed)));
    for day in grid.chain((0..20_000).map(evening_day)) {
        let (problem, route) = (Problem::new(&day).expect("a valid day"), &day.technicians[0].route);
        let Some(best) = timed(&day, &problem, 0, route).expect("times that keep the rules") else { continue };
        let starts = arrivals(&problem, 0, route, &best.timing);
        let again = kept(&day, &problem, 0, route, &starts).expect("times that keep the rules");
        let again = again.unwrap_or_else(|why| panic!("{} does not keep its own starts: {why:?}", day.name));
        assert_eq!((again.timing.value, again.route), (best.timing.value, best.route), "{}", day.name);
        buffered += usize::from(best.timing.buffer > 0);
    }
    assert!(buffered > 100, "only {buffered} days use the buffer");
}
#[test]
fn times_a_trip_that_begins_after_the_shift() {
    compare((0..5_000).map(evening_day), planned);
    compare((5_000..15_000).map(|seed| squeezed(evening_day(seed), seed)), planned);
}
