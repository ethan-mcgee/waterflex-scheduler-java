//! The daily search: its plans keep every rule, reach the proven best on small days, repeat exactly and respect what is
//! fixed.

mod common;

use common::town_day;
use engine::checker::check;
use engine::day::{Day, Rates, Span};
use engine::problem::Problem;
use engine::search::{Found, Limits, Tuning, search};
use engine::timing::solve;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

fn count(iterations: u64, threads: usize, seed: u64) -> Limits {
    Limits { time: None, iterations: Some(iterations), threads, seed }
}

/// Searches and requires a plan that the checker accepts.
fn plan(day: &Day, limits: Limits) -> Found {
    let problem = Problem::new(day).expect("a valid day");
    let found = search(day, &problem, limits, Tuning::default(), &AtomicBool::new(false)).expect("a plan");
    let plan = found.plan(&problem).expect("a timing for every route");
    assert_eq!(check(day, &plan), Ok(()), "{}", day.name);
    // The value the search kept up to date move by move is what the plan is worth when it is timed afresh.
    let timed =
        found.routes.iter().enumerate().map(|(index, route)| solve(&problem, index, route).expect("a timing").value);
    let left_out = problem.weights.unassigned * found.unassigned.len() as i128;
    assert_eq!(found.value, timed.sum::<i128>() + left_out, "{}", day.name);
    found
}

fn yardstick(name: &str) -> Day {
    let path = format!("{}/../../yardstick/days/{name}.json", env!("CARGO_MANIFEST_DIR"));
    Day::from_json(&std::fs::read_to_string(path).expect("a yardstick day")).expect("a valid day")
}

fn cents(day: &Day, found: &Found) -> i64 {
    found.plan(&Problem::new(day).expect("a valid day")).expect("a timing for every route").cost_cents
}

/// Whichever plan a small day starts from, the search ends at its proven best.
fn reaches_the_best(names: &str) {
    let text = include_str!("../../../yardstick/best.json");
    let known: serde_json::Map<String, serde_json::Value> = serde_json::from_str(text).expect("the best known plans");
    let mut days = 0;
    for (name, best) in known.iter().filter(|(name, _)| name.starts_with(names)) {
        let booked = yardstick(name);
        let mut cold = booked.clone();
        cold.technicians.iter_mut().for_each(|technician| technician.route.clear());
        for day in [booked, cold] {
            let found = plan(&day, count(20_000, 1, 1));
            assert_eq!((Some(cents(&day, &found)), found.unassigned.len()), (best["bestCents"].as_i64(), 0), "{name}");
        }
        days += 1;
    }
    assert!(days >= 4);
}

#[test]
fn reaches_the_proven_best_of_tiny_days() {
    reaches_the_best("tiny");
}
#[test]
fn reaches_the_proven_best_of_days_with_three_technicians() {
    reaches_the_best("t3");
}
#[test]
fn reaches_the_proven_best_of_days_with_lunch_and_buffer() {
    reaches_the_best("rules-t3");
}

#[test]
fn keeps_every_rule_on_mixed_days() {
    let (mut left_out, mut split, mut late) = (0, 0, 0);
    for seed in 0..40 {
        let day = town_day(seed);
        let found = plan(&day, count(2_000, 1, seed));
        let plan = found.plan(&Problem::new(&day).expect("a valid day")).expect("a timing for every route");
        left_out += usize::from(!found.unassigned.is_empty());
        split += plan.routes.iter().filter(|route| route.trips.len() > 1).count();
        late += usize::from(plan.overtime_minutes > 0 || plan.buffer_seconds > 0);
    }
    // Days with too much work, days split by time off and days that need overtime or buffer all have to occur.
    assert!(left_out > 0 && split > 0 && late > 0, "{left_out} left out, {split} split, {late} late");
}

#[test]
fn the_same_seed_and_threads_give_the_same_plan() {
    let day = yardstick("rules-t10-w4h-2");
    let mut plans = Vec::new();
    for threads in [1, 3] {
        let (one, two) = (plan(&day, count(6_000, threads, 7)), plan(&day, count(6_000, threads, 7)));
        assert_eq!((&one.routes, one.value, one.iterations), (&two.routes, two.value, two.iterations));
        assert_eq!(one.iterations, 6_000 * threads as u64);
        plans.push(one.value);
    }
    // The first thread of three searches as the only one does until they first exchange plans.
    assert!(plans[1] <= plans[0], "three threads found a worse plan than one");
}

#[test]
fn a_plan_is_never_worse_than_the_one_it_starts_from() {
    let mut day = yardstick("t10-w2h-3");
    let best = plan(&day, count(30_000, 2, 3));
    for (technician, route) in day.technicians.iter_mut().zip(&best.routes) {
        technician.route.clone_from(route);
    }
    for seed in 0..5 {
        assert!(plan(&day, count(200, 1, seed)).value <= best.value);
    }
}

#[test]
fn wandering_never_loses_the_best_plan() {
    // At these rates a whole day costs less than a cent, so the search accepts every plan it comes across.
    let mut day = yardstick("t5-w4h-2");
    day.rates = Rates { regular_hourly: 1, overtime_hourly: 1, mileage_per_mile: 1 };
    for seed in 0..5 {
        let found = plan(&day, count(3_000, 1, seed));
        for (technician, route) in day.technicians.iter_mut().zip(&found.routes) {
            technician.route.clone_from(route);
        }
        assert!(plan(&day, count(50, 1, seed)).value <= found.value);
    }
}

#[test]
fn locked_visits_stay_first_and_in_order() {
    let mut day = yardstick("rules-t5-w4h-1");
    for technician in &mut day.technicians {
        technician.locked = technician.route.len().min(2);
    }
    let free = plan(&yardstick("rules-t5-w4h-1"), count(20_000, 1, 1));
    let found = plan(&day, count(20_000, 1, 1));
    for (technician, route) in day.technicians.iter().zip(&found.routes) {
        assert!(route.starts_with(&technician.route[..technician.locked]), "{}", technician.id);
    }
    assert!(free.value < found.value, "the locked visits should cost something here");
}

#[test]
fn a_route_that_no_longer_holds_is_planned_again() {
    let mut day = yardstick("t10-w4h-2");
    let index = (0..10).max_by_key(|&index| day.technicians[index].route.len()).expect("a technician");
    let shift = day.technicians[index].shift;
    day.technicians[index].absences.push(shift);
    let found = plan(&day, count(20_000, 1, 1));
    assert!(found.routes[index].is_empty() && found.unassigned.is_empty());

    // Its first visit is locked, so nothing can be done about it.
    day.technicians[index].locked = 1;
    let problem = Problem::new(&day).expect("a valid day");
    let refused = search(&day, &problem, count(10, 1, 1), Tuning::default(), &AtomicBool::new(false));
    assert!(refused.is_err_and(|refused| refused.0.contains(&day.technicians[index].id)));
}

#[test]
fn a_visit_moves_to_someone_who_may_do_it() {
    let mut day = yardstick("t10-w4h-1");
    let best = plan(&day, count(5_000, 1, 1));
    for (technician, route) in day.technicians.iter_mut().zip(&best.routes) {
        technician.route.clone_from(route);
    }
    // The start would cost less than any plan that is allowed, so it must not count as one.
    let index = best.routes.iter().position(|route| !route.is_empty()).expect("a route");
    let service = day.visits[best.routes[index][0]].service.clone();
    day.technicians[index].services.retain(|own| *own != service);
    assert!(plan(&day, count(100, 1, 1)).unassigned.is_empty());
}

#[test]
fn work_nobody_can_do_is_left_out() {
    let mut day = yardstick("t3-w4h-1");
    day.visits[4].service = "unknown".into();
    day.visits[7].window = Span { start: 0, end: 60 };
    let found = plan(&day, count(5_000, 1, 1));
    let mut unassigned = found.unassigned;
    unassigned.sort_unstable();
    assert_eq!(unassigned, [4, 7]);
}

#[test]
fn a_day_without_work_is_planned() {
    let mut day = yardstick("t3-w4h-1");
    day.visits.clear();
    day.onward = vec![Vec::new(); 3];
    day.homeward.clear();
    day.technicians.iter_mut().for_each(|technician| technician.route.clear());
    assert_eq!(plan(&day, count(100, 2, 1)).value, 0);
}

#[test]
fn stops_when_told_to() {
    let (day, began) = (yardstick("t10-w2h-1"), Instant::now());
    let problem = Problem::new(&day).expect("a valid day");
    let long = Limits { time: Some(Duration::from_secs(60)), iterations: None, threads: 3, seed: 1 };
    let cancel = AtomicBool::new(false);
    let found = std::thread::scope(|scope| {
        let running = scope.spawn(|| search(&day, &problem, long, Tuning::default(), &cancel));
        std::thread::sleep(Duration::from_millis(50));
        cancel.store(true, std::sync::atomic::Ordering::Relaxed);
        running.join().expect("the search ends")
    });
    assert!(found.is_ok_and(|found| found.iterations > 0) && began.elapsed() < Duration::from_secs(5));

    let began = Instant::now();
    plan(&day, Limits { time: Some(Duration::from_millis(100)), ..long });
    assert!(began.elapsed() < Duration::from_secs(2));

    let endless = Limits { time: None, iterations: None, threads: 1, seed: 1 };
    assert!(search(&day, &problem, endless, Tuning::default(), &AtomicBool::new(false)).is_err());
}
