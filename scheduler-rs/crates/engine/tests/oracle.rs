//! The timing against brute force: every departure minute, every lunch minute and every place to eat, on short days. The
//! oracle reads the day as it was given and ranks by the policy's words (overtime, then buffer, then cost), so it also
//! shows that one weighted number ranks the same way.

mod common;

use common::grid_day;
use engine::checker::{Plan, PlannedRoute, check};
use engine::cost::cents;
use engine::day::{Day, LunchOrder, Visit};
use engine::problem::Problem;
use engine::timing::solve;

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

fn compare(seeds: std::ops::Range<u64>) {
    let (mut fits, mut buffered) = (0, 0);
    for seed in seeds {
        let day = grid_day(seed);
        let who = &day.technicians[0];
        let end = 180 + who.max_overtime_minutes;
        let blocks = if who.absences.is_empty() { vec![(0, end)] } else { vec![(0, 60), (90, end)] };
        let best = every(&day, &blocks, 0, 0)
            .into_iter()
            .filter(|used| used.0 <= who.max_overtime_minutes && used.2 <= who.max_paid_minutes)
            .map(|used| (used.0, used.1, price(&day, &used)))
            .min();
        let problem = Problem::new(&day).expect("a valid day");
        let found = solve(&problem, 0, &who.route);
        assert_eq!(best.is_some(), found.is_some(), "whether {} has a timing", day.name);
        if let (Some((overtime, buffer, price)), Some(timing)) = (best, found) {
            assert_eq!((overtime, buffer), (timing.overtime, timing.buffer), "overtime and buffer of {}", day.name);
            let below = 60 * 1_609_344 * 100;
            assert_eq!((2 * price + below) / (2 * below), i128::from(cents(timing.cost)), "cents of {}", day.name);
            let plan = Plan {
                routes: vec![PlannedRoute::new(&problem, 0, &who.route, &timing)],
                unassigned: Vec::new(),
                cost_cents: cents(timing.cost),
                overtime_minutes: timing.overtime,
                buffer_seconds: timing.buffer,
            };
            assert_eq!(check(&day, &plan), Ok(()), "the checker on {}", day.name);
            fits += 1;
            buffered += i32::from(buffer > 0);
        }
    }
    println!("{fits} routes have a timing, {buffered} of them use buffer");
    assert!(fits > 40 && buffered > 4, "too few of the days say anything: {fits} and {buffered}");
}

// Four tests over different days, so that they run side by side.
#[test]
fn finds_the_best_of_every_timing_1() {
    compare(0..5_000);
}
#[test]
fn finds_the_best_of_every_timing_2() {
    compare(5_000..10_000);
}
#[test]
fn finds_the_best_of_every_timing_3() {
    compare(10_000..15_000);
}
#[test]
fn finds_the_best_of_every_timing_4() {
    compare(15_000..20_000);
}
