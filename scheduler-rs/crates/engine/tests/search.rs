//! The daily search: its plans keep every rule, reach the proven best on small days, repeat exactly and respect what is
//! fixed.

mod common;

use common::{small_day, town_day};
use engine::checker::check;
use engine::day::{Day, Rates, Span};
use engine::problem::Problem;
use engine::replan::with_absence;
use engine::search::{Found, Limits, Tuning, search};
use engine::timing::solve;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

fn count(iterations: u64, threads: usize, seed: u64) -> Limits {
    Limits { iterations: Some(iterations), threads, seed, ..Limits::default() }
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
            // Other code proved these days, and it rounded its bounds down.
            assert!(found.bound >= best["boundCents"].as_i64() && found.bound <= best["bestCents"].as_i64(), "{name}");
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
    let run = |seeds: std::ops::Range<u64>| {
        let mut seen = [0; 4];
        for seed in seeds {
            let day = town_day(seed);
            let limits = Limits { time: Some(Duration::from_secs(1)), ..count(2_000, 1, seed) };
            let began = Instant::now();
            let found = plan(&day, limits);
            assert!(began.elapsed() < Duration::from_secs(5), "{}: {:?}", day.name, began.elapsed());
            let plan = found.plan(&Problem::new(&day).expect("a valid day")).expect("a timing for every route");
            assert!(found.bound.is_none_or(|bound| bound <= plan.cost_cents), "{}: a bound above a plan", day.name);
            seen[0] += usize::from(!found.unassigned.is_empty());
            seen[1] += plan.routes.iter().filter(|route| route.trips.len() > 1).count();
            seen[2] += usize::from(plan.overtime_minutes > 0 || plan.buffer_seconds > 0);
            seen[3] += usize::from(found.bound.is_some());
        }
        seen
    };
    let parts = std::thread::scope(|scope| {
        let parts: Vec<_> = (0..4).map(|part| scope.spawn(move || run(part * 10..part * 10 + 10))).collect();
        parts.into_iter().map(|part| part.join().expect("every day is planned")).collect::<Vec<_>>()
    });
    let [left_out, split, late, bounded] = [0, 1, 2, 3].map(|kind| parts.iter().map(|part| part[kind]).sum::<usize>());
    // Days with too much work, days split by time off and days that need overtime or buffer all have to occur.
    assert!(left_out > 0 && split > 0 && late > 0, "{left_out} left out, {split} split, {late} late");
    assert!(bounded > 0);
}

#[test]
fn the_same_seed_and_threads_give_the_same_plan() {
    let day = yardstick("rules-t10-w4h-2");
    let mut plans = Vec::new();
    for threads in [1, 3] {
        let (one, two) = (plan(&day, count(6_000, threads, 7)), plan(&day, count(6_000, threads, 7)));
        let result = |found: &Found| (found.routes.clone(), found.value, found.bound, found.iterations);
        assert_eq!(result(&one), result(&two));
        plans.push(one.value);
    }
    // The first thread of three searches as the only one does until they first exchange plans.
    assert!(plans[1] <= plans[0], "three threads found a worse plan than one");
}

/// A search without a proof goes on to its last iteration, and repeats exactly as well.
#[test]
fn every_iteration_is_done_without_a_proof() {
    let day = yardstick("t10-w4h-1");
    let problem = Problem::new(&day).expect("a valid day");
    let tuning = Tuning { proof: 0.0, ..Tuning::default() };
    let run = || search(&day, &problem, count(5_000, 2, 9), tuning, &AtomicBool::new(false)).expect("a plan");
    let (one, two) = (run(), run());
    assert_eq!((&one.routes, one.value, one.iterations, one.bound), (&two.routes, two.value, 10_000, None));
}

/// On a small day the proof that comes after a moment of searching settles it.
#[test]
fn a_search_ends_when_its_plan_is_proven() {
    let day = yardstick("t5-w4h-2");
    let found = plan(&day, count(1_000_000, 1, 1));
    assert_eq!(found.bound, Some(cents(&day, &found)));
    assert!(found.iterations < 20_000, "{} iterations", found.iterations);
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
fn a_visit_gets_its_place_when_others_have_to_move_first() {
    // One technician goes home at noon. Every visit can still be served, but only with a plan that uses late-arrival
    // buffer, and the plans that leave out a visit use none.
    let mut day = small_day(235, 3);
    for (who, route) in [vec![1, 0], vec![4], vec![5, 3, 2]].into_iter().enumerate() {
        day.technicians[who].route = route;
    }
    let day = with_absence(&day, 2, Span { start: 41_760, end: 60_720 }).expect("a valid day");
    let problem = Problem::new(&day).expect("a valid day");
    // The search finds one because it notes how often each visit was left out: without that, half of these seeds do not.
    // Route generation finds one at once.
    for (proof, iterations) in [(0.0, 20_000), (0.5, 100)] {
        let tuning = Tuning { proof, ..Tuning::default() };
        for seed in 0..20 {
            let found = search(&day, &problem, count(iterations, 1, seed), tuning, &AtomicBool::new(false));
            let left_out = found.expect("a plan").unassigned;
            assert!(left_out.is_empty(), "{left_out:?} left out by seed {seed} with {proof} of the time for proofs");
        }
    }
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
    // The bound is about the plans that leave out two visits at most, and this is the cheapest of them. That settles the
    // day, so the search ends.
    assert_eq!(found.bound, Some(cents(&day, &plan(&day, count(5_000, 1, 1)))));
    assert!(found.fewest == 2 && found.iterations < 5_000, "{} after {}", found.fewest, found.iterations);
}

#[test]
fn a_day_with_part_minutes_has_no_bound() {
    let mut day = yardstick("t3-w4h-1");
    day.visits[0].window.start += 30;
    assert_eq!(plan(&day, count(1_000, 1, 1)).bound, None);
}

#[test]
fn a_question_without_an_answer_claims_nothing() {
    // Every visit can be served. Nothing is planned and nothing searched, so the proof starts with every visit left out,
    // and its time is up before it is known how many must be.
    let mut day = yardstick("t20-w2h-1");
    day.technicians.iter_mut().for_each(|technician| technician.route.clear());
    for time in [1, 5, 20, 60] {
        let limits = Limits { time: Some(Duration::from_millis(time)), ..count(0, 1, 1) };
        let found = plan(&day, limits);
        assert_eq!(found.fewest, 0, "{} visits left out in {time} ms", found.unassigned.len());
    }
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
    let long = Limits { time: Some(Duration::from_secs(60)), threads: 3, seed: 1, ..Limits::default() };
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

    let endless = Limits::default();
    assert!(search(&day, &problem, endless, Tuning::default(), &AtomicBool::new(false)).is_err());
}

/// A yardstick day whose own routes are the best known plan, and what that costs.
fn best_known(name: &str) -> (Day, i64) {
    let mut day = yardstick(name);
    let known: serde_json::Value =
        serde_json::from_str(include_str!("../../../yardstick/best.json")).expect("the plans");
    let known = &known[name];
    for (technician, route) in day.technicians.iter_mut().zip(known["routes"].as_array().expect("routes")) {
        technician.route = serde_json::from_value(route.clone()).expect("a route");
    }
    (day, known["bestCents"].as_i64().expect("a cost"))
}

#[test]
fn a_search_that_finds_nothing_better_ends_early() {
    let quiet = Duration::from_millis(400);
    let limits = Limits { time: Some(Duration::from_secs(60)), unimproved: Some(quiet), ..Limits::default() };
    for (day, settled) in [(best_known("t20-w2h-1").0, true), (yardstick("t20-w2h-1"), false)] {
        let began = Instant::now();
        let found = plan(&day, limits);
        let waited = began.elapsed().saturating_sub(found.after);
        assert_eq!(found.after == Duration::ZERO, settled, "{}: {:?}", day.name, found.after);
        assert!(waited >= quiet.mul_f64(0.9), "{}: gave up after {waited:?}", day.name);
        assert!(began.elapsed() < Duration::from_secs(20), "{}: {:?}", day.name, began.elapsed());
    }
}

#[test]
fn a_cancelled_proof_ends_at_once_and_claims_nothing_wrong() {
    // This day's proof takes far longer than the test waits, and with no time limit only the flag can end it. From the
    // best known plan it comes to its long integer program soon.
    let (day, best) = best_known("t20-w2h-1");
    let problem = Problem::new(&day).expect("a valid day");
    std::thread::scope(|scope| {
        for wait in [500, 1_500, 2_500, 4_000] {
            let (day, problem) = (&day, &problem);
            scope.spawn(move || {
                let cancel = AtomicBool::new(false);
                std::thread::scope(|scope| {
                    let running = scope.spawn(|| search(day, problem, count(200, 1, 1), Tuning::default(), &cancel));
                    std::thread::sleep(Duration::from_millis(wait));
                    let told = Instant::now();
                    cancel.store(true, std::sync::atomic::Ordering::Relaxed);
                    let found = running.join().expect("the search ends").expect("a plan");
                    assert!(told.elapsed() < Duration::from_secs(1), "{wait}: {:?}", told.elapsed());
                    assert!(found.bound.is_none_or(|bound| bound < best), "{wait}: {best} is not proven yet");
                });
            });
        }
    });
}
