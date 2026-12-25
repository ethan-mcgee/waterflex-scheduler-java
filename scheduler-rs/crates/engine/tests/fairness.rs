//! The fairness phase against the fairest plan of all, which is found by trying everything on small days.

mod common;

use common::brute::{Whole, every_plan};
use common::{RATES, small_day, technician, visit};
use engine::checker::check;
use engine::cost::cents;
use engine::day::{Day, Leg, Span, VERSION};
use engine::fairness::{Share, busiest, fair};
use engine::problem::Problem;
use engine::search::{Limits, Tuning, search};
use engine::timing::solve;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

fn count(iterations: u64, seed: u64) -> Limits {
    Limits { iterations: Some(iterations), seed, ..Limits::default() }
}

/// The least busy that the busiest technician can be over all plans the phase may return, and the least such a plan
/// costs.
fn fairest(plans: &[Whole], ceiling: i64, buffer: i64) -> Option<(Share, i64)> {
    let allowed =
        plans.iter().filter(|plan| plan.overtime == 0 && plan.buffer <= buffer && cents(plan.cost) <= ceiling);
    allowed.filter_map(|plan| Some((plan.busiest?, plan.cost))).min()
}

/// How the phase did over some days.
#[derive(Debug, Default)]
struct Tally {
    runs: usize,
    /// With a reference that uses the late-arrival buffer.
    buffered: usize,
    /// As fair as can be, proven to be, and at the least cost for that.
    fairest: usize,
    proven: usize,
    cheapest: usize,
    /// Fairer than the reference.
    fairer: usize,
    skipped: usize,
}

fn compare(seeds: impl Iterator<Item = u64>) -> Tally {
    let mut tally = Tally::default();
    let never = AtomicBool::new(false);
    for seed in seeds {
        let day = small_day(seed, 2 + seed as usize % 2);
        let problem = Problem::new(&day).expect("a valid day");
        let Ok(reference) = search(&day, &problem, count(400, seed), Tuning::default(), &never) else { continue };
        let before = reference.plan(&problem).expect("a timing for every route");
        let run = |ceiling, iterations, tuning| {
            fair(&day, &problem, &reference, ceiling, count(iterations, seed), tuning, &never).expect("a plan")
        };
        let weak = Tuning { proof: 0.0, ..Tuning::default() };
        let roomy = before.cost_cents * [102, 110, 140][seed as usize / 2 % 3] / 100;
        let start = busiest(&problem, &reference.routes).expect("someone counts");
        if before.overtime_minutes > 0 || !before.unassigned.is_empty() {
            assert!(run(roomy, 100, weak).is_none(), "{}: not skipped", day.name);
            tally.skipped += 1;
            continue;
        }
        let plans = every_plan(&day, &problem);
        let (_, edge) = fairest(&plans, roomy, before.buffer_seconds).expect("the reference at least");
        // Room to spare, as dear as the fairest plan, and a cent less than that.
        for ceiling in [roomy, cents(edge), cents(edge) - 1] {
            let name = format!("{} at {ceiling}", day.name);
            // A search too short to find much claims no more than it knows.
            let hasty = run(ceiling, 60, weak);
            let Some((least, cost)) = fairest(&plans, ceiling, before.buffer_seconds) else {
                assert!(hasty.is_none(), "{name}: no plan costs so little");
                continue;
            };
            assert!(hasty.is_none_or(|fair| fair.least <= least), "{name}: a hasty claim");
            let Some(fair) = run(ceiling, 3_000, Tuning::default()) else {
                assert!(before.cost_cents > ceiling, "{name}: skipped");
                continue;
            };
            let after = fair.found.plan(&problem).expect("a timing for every route");
            assert_eq!(check(&day, &after), Ok(()), "{name}");
            assert!(after.cost_cents <= ceiling && after.overtime_minutes == 0, "{name}: {}", after.cost_cents);
            assert!(after.buffer_seconds <= before.buffer_seconds && after.unassigned.is_empty(), "{name}");
            assert_eq!(busiest(&problem, &fair.found.routes), Some(fair.busiest), "{name}");
            assert!(fair.busiest <= start && fair.busiest >= least, "{name}: {:?} and {least:?}", fair.busiest);
            assert!(fair.least <= least, "{name}: {:?} is above {least:?}", fair.least);
            assert!(fair.busiest == start || fair.found.after > Duration::ZERO, "{name}: found, but not when");
            let values = fair.found.routes.iter().enumerate();
            let values = values.map(|(who, route)| solve(&problem, who, route).expect("a route that holds").value);
            assert_eq!(fair.found.value, values.sum::<i128>(), "{name}");
            // The plan's own bound is about the plans that are as fair.
            let as_fair = plans.iter().filter(|plan| plan.busiest <= Some(fair.busiest) && plan.overtime == 0);
            let cheapest =
                as_fair.filter(|plan| plan.buffer <= after.buffer_seconds).map(|plan| cents(plan.cost)).min();
            assert!(fair.found.bound <= cheapest, "{name}: {:?} is above {cheapest:?}", fair.found.bound);
            tally.runs += 1;
            tally.buffered += usize::from(before.buffer_seconds > 0);
            tally.fairest += usize::from(fair.busiest == least);
            tally.proven += usize::from(fair.least == fair.busiest);
            tally.cheapest += usize::from(fair.busiest == least && after.cost_cents == cents(cost));
            tally.fairer += usize::from(fair.busiest < start);
        }
    }
    tally
}

#[test]
fn finds_the_fairest_plan_within_the_ceiling() {
    // On these days a lower paid limit makes a route leave later, which uses more buffer and costs less.
    let later = [14_772, 37_473, 62_258, 75_589, 86_692];
    let tallies: Vec<Tally> = std::thread::scope(|scope| {
        let days = |part: u64| (0..400).chain(later).filter(move |seed| seed % 4 == part);
        let parts: Vec<_> = (0..4).map(|part| scope.spawn(move || compare(days(part)))).collect();
        parts.into_iter().map(|part| part.join().expect("no failure")).collect()
    });
    let sum = |field: fn(&Tally) -> usize| tallies.iter().map(field).sum::<usize>();
    let (runs, buffered) = (sum(|tally| tally.runs), sum(|tally| tally.buffered));
    let (fairest, proven) = (sum(|tally| tally.fairest), sum(|tally| tally.proven));
    let (cheapest, fairer, skipped) =
        (sum(|tally| tally.cheapest), sum(|tally| tally.fairer), sum(|tally| tally.skipped));
    let found = format!(
        "{runs} runs, {buffered} with buffer, {fairest} fairest, {proven} proven, {cheapest} cheapest, {fairer} fairer, {skipped} skipped"
    );
    eprintln!("{found}");
    assert!(fairest * 100 >= runs * 98 && cheapest * 100 >= runs * 95 && proven * 100 >= runs * 80, "{found}");
    assert!(fairer * 4 > runs && buffered > 20 && skipped > 20, "{found}");
}

#[test]
fn a_locked_visit_can_prove_the_plan_fairest() {
    let shift = Span { start: 480 * 60, end: 960 * 60 };
    let mut technicians = vec![technician(0, shift), technician(1, shift)];
    (technicians[0].route, technicians[0].locked) = (vec![0], 1);
    let road = Some(Leg { minutes: 10, meters: 5_000 });
    let day = Day {
        version: VERSION,
        name: "locked".into(),
        rates: RATES,
        arrival_buffer: None,
        technicians,
        visits: vec![visit(0, 240, 500, 560), visit(1, 60, 500, 800)],
        onward: vec![vec![road; 2]; 4],
        homeward: vec![vec![road; 2]; 2],
    };
    let problem = Problem::new(&day).expect("a valid day");
    let never = AtomicBool::new(false);
    let reference = search(&day, &problem, count(100, 1), Tuning::default(), &never).expect("a plan");
    let fair = fair(&day, &problem, &reference, 1_000_000, count(100, 1), Tuning::default(), &never);
    let fair = fair.expect("a plan").expect("something to do");
    // The locked job keeps the first technician busy for 260 minutes, whatever the other one does.
    assert_eq!((fair.busiest.paid, fair.busiest.capacity), (260, 480));
    assert_eq!((fair.least, fair.found.routes), (fair.busiest, vec![vec![0], vec![1]]));
}

#[test]
fn the_same_seed_gives_the_same_plan() {
    for seed in [3, 8, 21] {
        let day = small_day(seed, 3);
        let problem = Problem::new(&day).expect("a valid day");
        let never = AtomicBool::new(false);
        let limits = Limits { threads: 2, ..count(2_000, seed) };
        let run = || {
            let reference = search(&day, &problem, limits, Tuning::default(), &never).expect("a plan");
            let ceiling = reference.plan(&problem).expect("a timing for every route").cost_cents * 11 / 10;
            let fair = fair(&day, &problem, &reference, ceiling, limits, Tuning::default(), &never).expect("a plan");
            fair.map(|fair| (fair.found.routes, fair.found.bound, fair.busiest, fair.least))
        };
        assert_eq!(run(), run(), "{}", day.name);
    }
}

#[test]
fn a_cancelled_phase_keeps_the_plan_it_was_given() {
    let day = small_day(3, 3);
    let problem = Problem::new(&day).expect("a valid day");
    let reference =
        search(&day, &problem, count(1_000, 1), Tuning::default(), &AtomicBool::new(false)).expect("a plan");
    let ceiling = reference.plan(&problem).expect("a timing for every route").cost_cents * 2;
    let limits = Limits { time: Some(Duration::from_secs(60)), ..count(1_000_000_000, 1) };
    let began = Instant::now();
    let fair = fair(&day, &problem, &reference, ceiling, limits, Tuning::default(), &AtomicBool::new(true));
    let fair = fair.expect("a plan").expect("something to do");
    assert!(began.elapsed().as_secs() < 5);
    assert_eq!((fair.found.routes, fair.found.unassigned), (reference.routes, reference.unassigned));
}

#[test]
fn starts_from_the_days_own_routes_when_they_are_fairer() {
    let never = AtomicBool::new(false);
    let mut fairer = 0;
    for seed in 0..40 {
        let mut day = small_day(seed, 3);
        let problem = Problem::new(&day).expect("a valid day");
        let Ok(reference) = search(&day, &problem, count(2_000, 1), Tuning::default(), &never) else { continue };
        let run = |day: &Day, ceiling, limits, tuning| {
            fair(day, &problem, &reference, ceiling, limits, tuning, &never).expect("a plan")
        };
        let ceiling = reference.plan(&problem).expect("a timing for every route").cost_cents * 11 / 10;
        let Some(fair) = run(&day, ceiling, count(2_000, 1), Tuning::default()) else { continue };
        let before = busiest(&problem, &reference.routes).expect("someone counts");
        let cost = fair.found.plan(&problem).expect("a timing for every route").cost_cents;
        day.technicians.iter_mut().zip(&fair.found.routes).for_each(|(who, route)| who.route.clone_from(route));
        // A phase that looks for nothing returns what it starts from.
        let idle = |ceiling| run(&day, ceiling, count(0, 1), Tuning { proof: 0.0, ..Tuning::default() });
        assert_eq!(idle(ceiling).expect("something to do").busiest, fair.busiest, "{}", day.name);
        if fair.busiest < before {
            fairer += 1;
            // The day's own routes cost too much for this ceiling.
            let strict = idle(cost - 1).map(|fair| fair.busiest);
            assert!(strict.is_none_or(|busiest| busiest == before), "{}", day.name);
        }
    }
    assert!(fairer > 5, "{fairer} days");
}

#[test]
fn a_phase_that_finds_nothing_better_ends_early() {
    let text = include_str!("../../../yardstick/days/t20-w2h-1.json");
    let day = Day::from_json(text).expect("a yardstick day");
    let problem = Problem::new(&day).expect("a valid day");
    let never = AtomicBool::new(false);
    let reference = search(&day, &problem, count(2_000, 1), Tuning::default(), &never).expect("a plan");
    let ceiling = reference.plan(&problem).expect("a timing for every route").cost_cents * 102 / 100;
    let quiet = Duration::from_millis(400);
    let limits = Limits { time: Some(Duration::from_secs(60)), unimproved: Some(quiet), ..Limits::default() };
    let began = Instant::now();
    let fair = fair(&day, &problem, &reference, ceiling, limits, Tuning::default(), &never);
    let after = fair.expect("a plan").expect("something to do").found.after;
    assert!(began.elapsed().saturating_sub(after) >= quiet.mul_f64(0.9), "gave up too soon after {after:?}");
    assert!(after > Duration::ZERO && began.elapsed() < Duration::from_secs(20), "{:?}", began.elapsed());
}

#[test]
fn a_phase_without_an_end_is_refused_and_any_ceiling_is_not() {
    let day = small_day(3, 3);
    let problem = Problem::new(&day).expect("a valid day");
    let never = AtomicBool::new(false);
    let reference = search(&day, &problem, count(1_000, 1), Tuning::default(), &never).expect("a plan");
    let run = |ceiling, limits| fair(&day, &problem, &reference, ceiling, limits, Tuning::default(), &never);
    assert!(run(1_000_000, Limits { iterations: None, ..count(0, 1) }).is_err());
    let busiest = |ceiling| run(ceiling, count(1_000, 1)).expect("a plan").expect("something to do").busiest;
    assert_eq!(busiest(1_000_000), busiest(i64::MAX));
}
